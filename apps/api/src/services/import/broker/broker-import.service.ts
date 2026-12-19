import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { publishPortfolioChangeAfterCommit } from '@ghostfolio/api/events/publish-portfolio-change-after-commit';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { DATA_GATHERING_QUEUE_PRIORITY_HIGH } from '@ghostfolio/common/config';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import {
  BrokerDiagnostic,
  BrokerResolutionStatus,
  BrokerDiagnosticCode,
  BrokerImportInput,
  BrokerImportPreview,
  BrokerSourceRow
} from '@ghostfolio/common/interfaces/broker-import.interface';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, SymbolProfile } from '@prisma/client';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import { BrokerAdapter } from './broker-adapter';
import { BrokerInstrumentResolver } from './broker-instrument-resolver.service';
import { automaticallyMatchesCost, compatibleCost } from './cost-association';
import { DirectaAdapter } from './directa.adapter';
import { IbkrFlexPreviewService } from './ibkr-flex-preview.service';

export const brokerHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function brokerOutputFingerprint(
  order:
    | {
        date: Date;
        type: string;
        quantity: number;
        unitPrice: number;
        fee: number;
        tax: number;
        currency: string | null;
        SymbolProfile: { symbol: string; dataSource: string };
      }
    | null
    | undefined,
  event: {
    date: Date;
    value: { toString(): string };
    fee: { toString(): string };
    orderId?: string | null;
    economicClassification?: string | null;
  }
) {
  return brokerHash({
    order: order
      ? {
          date: order.date.toISOString(),
          type: order.type,
          quantity: order.quantity,
          unitPrice: order.unitPrice,
          fee: order.fee,
          tax: order.tax ?? 0,
          currency: order.currency,
          symbol: order.SymbolProfile.symbol,
          dataSource: order.SymbolProfile.dataSource
        }
      : null,
    event: {
      date: event.date.toISOString(),
      amount: event.value.toString(),
      fee: event.fee.toString(),
      linked: !!event.orderId,
      classification: event.economicClassification ?? null
    }
  });
}
type Profile = Pick<
  SymbolProfile,
  'id' | 'symbol' | 'dataSource' | 'currency' | 'isin' | 'name'
> &
  Partial<Pick<SymbolProfile, 'assetClass' | 'assetSubClass'>>;
interface Operation {
  primary: BrokerSourceRow;
  rows: BrokerSourceRow[];
  fee: Big;
  tax: Big;
  net: Big;
  profile?: Profile;
  orderId?: string;
  reference: string;
}
@Injectable()
export class BrokerImportService {
  private readonly adapters: BrokerAdapter[] = [new DirectaAdapter()];
  constructor(
    private readonly prisma: PrismaService,
    private readonly cash: CashManagementService,
    private readonly instruments: BrokerInstrumentResolver,
    private readonly emitter: EventEmitter2,
    @Optional() private readonly gathering?: DataGatheringService,
    @Optional() private readonly ibkrPreview?: IbkrFlexPreviewService,
    @Optional() private readonly marketData?: MarketDataService
  ) {}
  async run(
    input: BrokerImportInput,
    userId: string,
    preview: boolean
  ): Promise<BrokerImportPreview> {
    if (input.format === 'IBKR_ACTIVITY_FLEX') {
      if (!preview) throw new BadRequestException('IBKR is preview-only.');
      if (!this.ibkrPreview)
        throw new BadRequestException('IBKR preview unavailable.');
      return this.ibkrPreview.preview(input, userId);
    }
    if (input.format !== 'DIRECTA')
      throw new BadRequestException('Unsupported broker format.');
    const adapter = this.adapters.find((a) => a.format === input.format);
    if (!adapter) throw new BadRequestException('Unsupported broker format.');
    const parsed = adapter.parse(input.csv);
    for (const choices of [input.links, input.symbols])
      if (
        choices &&
        (Object.keys(choices).length > 5000 ||
          Object.entries(choices).some(
            ([k, v]) =>
              k.length > 128 || typeof v !== 'string' || v.length > 128
          ))
      )
        throw new BadRequestException('Invalid broker choices.');
    if (
      input.excluded &&
      (!Array.isArray(input.excluded) ||
        input.excluded.length > 5000 ||
        input.excluded.some(
          (value) => typeof value !== 'string' || value.length > 128
        ))
    )
      throw new BadRequestException('Invalid exclusions.');
    const sourceKey = (row: BrokerSourceRow) =>
      brokerHash([input.format, parsed.sourceAccount, row.protocol]);
    const previousRecords = await this.prisma.brokerImportRecord.findMany({
      where: { accountId: input.accountId, userId }
    });
    const primaryRows = parsed.rows.filter(
      (row) =>
        ['BUY', 'SELL', 'DIVIDEND'].includes(row.kind) &&
        !previousRecords.some((record) => record.key === sourceKey(row)) &&
        !input.excluded?.includes(row.protocol)
    );
    if (
      Object.keys(input.symbols ?? {}).some(
        (isin) => !parsed.rows.some((row) => row.isin === isin)
      )
    )
      throw new BadRequestException('Unknown ISIN choice.');
    const resolutions = await this.instruments.resolve(
      primaryRows,
      userId,
      input.symbols ?? {}
    );
    const coordinated = this.marketData?.isSplitCoordinationEnabled === true;
    // Capture the resolved targets once, outside the retry loop. A retry must
    // never adopt a replacement profile or a newer generation.
    const bases = coordinated
      ? await this.marketData.captureImportProfileBases(
          resolutions.flatMap((item) => {
            const selected = item.candidates.find(
              (candidate) => candidate.key === item.selected
            );
            return selected
              ? [{ dataSource: selected.dataSource, symbol: selected.symbol }]
              : [];
          })
        )
      : [];
    const importBases = new Map(
      bases.map((basis) => [getAssetProfileIdentifier(basis), basis])
    );
    const { plan: result, committedProfileIds } = await this.cash.runInAccounts(
      { accountIds: [input.accountId], userId },
      async (tx, accounts) => {
        const account = accounts[0];
        const scope = { accountId: input.accountId, userId };
        const state = await tx.accountCashState.findUnique({
          where: { accountId_userId: scope },
          include: { events: { orderBy: { id: 'asc' } } }
        });
        const records = await tx.brokerImportRecord.findMany({
          where: scope,
          orderBy: { key: 'asc' }
        });
        const orders = await tx.order.findMany({
          where: scope,
          include: { SymbolProfile: true },
          orderBy: { id: 'asc' }
        });
        const profiles = await tx.symbolProfile.findMany({
          where: {
            AND: [
              {
                OR: [
                  {
                    isin: {
                      in: [
                        ...new Set(
                          parsed.rows.map((row) => row.isin).filter(Boolean)
                        )
                      ]
                    }
                  },
                  {
                    id: {
                      in: resolutions.flatMap((item) =>
                        item.candidates.flatMap((candidate) =>
                          candidate.id ? [candidate.id] : []
                        )
                      )
                    }
                  }
                ]
              }
            ],
            OR: [{ userId: null }, { userId }]
          },
          orderBy: { id: 'asc' }
        });
        const plan: BrokerImportPreview = {
          format: 'DIRECTA',
          digest: '',
          rowsRead: parsed.rows.length,
          counts: Object.fromEntries(
            [...new Set(parsed.rows.map((row) => row.kind))].map((kind) => [
              kind,
              parsed.rows.filter((row) => row.kind === kind).length
            ])
          ),
          duplicates: 0,
          operations: [],
          rows: [],
          instruments: resolutions,
          costAssociations: [],
          diagnostics: [],
          reconciliation: [],
          errors: [],
          warnings: []
        };
        if (state && state.currency !== account.currency)
          plan.errors.push(
            'The cash ledger currency differs from its account.'
          );
        if (!state)
          plan.errors.push(
            'Enable Cash Management for the destination account first. Its opening balance and preferences are never changed by this importer.'
          );
        if (!input.useOperationDate)
          plan.errors.push(
            'Explicitly accept booking cash on the operation date. Settlement dates are retained as source metadata.'
          );
        if (parsed.rows.some((row) => row.operationDate !== row.valueDate))
          plan.warnings.push(
            'Operation and settlement dates differ. Cash is booked on the operation date, not the settlement date; both dates remain in the import provenance.'
          );
        const key = (row: BrokerSourceRow) =>
          brokerHash([input.format, parsed.sourceAccount, row.protocol]);
        const fingerprint = (row: BrokerSourceRow) => {
          return brokerHash(
            Object.fromEntries(
              Object.entries(row).filter(([name]) => name !== 'line')
            )
          );
        };
        const seen = new Map<string, string>();
        const newRows: BrokerSourceRow[] = [];
        for (const row of parsed.rows) {
          const rowKey = key(row),
            sum = fingerprint(row),
            previous = records.find((r) => r.key === rowKey),
            inside = seen.get(rowKey);
          const alias = row.orderIdentity
            ? records.find(
                (record) =>
                  record.key !== rowKey &&
                  (record.details as { orderIdentity?: string })
                    .orderIdentity === row.orderIdentity &&
                  (row.identitySource === 'ORDER_REFERENCE' ||
                    (record.details as { identitySource?: string })
                      .identitySource === 'ORDER_REFERENCE')
              )
            : undefined;
          let message = alias
            ? 'This order was imported with a different identity format. Reconcile it manually instead of importing it twice.'
            : '';
          let duplicate = false;
          if (
            (inside && inside !== sum) ||
            (previous && previous.fingerprint !== sum)
          )
            message =
              'The broker protocol is already present with different content. No overwrite is allowed.';
          else if (inside) duplicate = true;
          else if (previous) {
            const event = state?.events.find(
              (e) => e.importReference === previous.cashReference
            );
            const order = previous.orderId
              ? orders.find((o) => o.id === previous.orderId)
              : undefined;
            if (
              !event ||
              (previous.orderId &&
                (order?.id !== previous.orderId ||
                  event.orderId !== previous.orderId)) ||
              (event &&
                (previous.details as { outputFingerprint?: string })
                  .outputFingerprint !== brokerOutputFingerprint(order, event))
            )
              message =
                'An imported activity or cash movement was deleted or changed. Reconcile it before importing again.';
            else duplicate = true;
          }
          if (message) plan.errors.push(`Row ${row.line}: ${message}`);
          seen.set(rowKey, sum);
          plan.rows.push({
            ...row,
            status: message ? 'ERROR' : duplicate ? 'DUPLICATE' : 'NEW',
            ...(message ? { message } : {})
          });
          if (duplicate) plan.duplicates++;
          else if (!message) newRows.push(row);
        }
        const operations: Operation[] = [];
        const handled = new Set<BrokerSourceRow>();
        const fail = (row: BrokerSourceRow, message: string) => {
          plan.errors.push(`Row ${row.line}: ${message}`);
          const item = plan.rows.find((r) => r.line === row.line)!;
          item.status = 'ERROR';
          item.message = message;
        };
        for (const row of newRows) {
          if (
            row.currency !== 'EUR' ||
            account.currency !== row.currency ||
            !new Big(row.originalAmount).eq(0)
          )
            fail(
              row,
              'Only EUR cash statements without foreign-currency legs are currently supported. No FX rate is inferred.'
            );
          if (row.operationDate > new Date().toISOString().slice(0, 10))
            fail(row, 'Future operations are not supported.');
          if (!new Big(row.amount).eq(new Big(row.amount).round(2)))
            fail(row, 'EUR amounts must be expressed in cents.');
          if (
            [
              'BUY',
              'SELL',
              'DIVIDEND',
              'DEPOSIT',
              'WITHDRAWAL',
              'EXPENSE'
            ].includes(row.kind) ||
            (row.kind === 'TAX' && row.attachment === 'NONE')
          ) {
            const negative = ['BUY', 'WITHDRAWAL', 'EXPENSE', 'TAX'].includes(
              row.kind
            );
            if (
              negative ? !new Big(row.amount).lt(0) : !new Big(row.amount).gt(0)
            )
              fail(
                row,
                'Unexpected sign or correction; automatic import is blocked.'
              );
            if (
              ['BUY', 'SELL'].includes(row.kind) &&
              !new Big(row.quantity).gt(0)
            )
              fail(row, 'A trade requires a positive quantity.');
            const operation = {
              primary: row,
              rows: [row],
              fee: new Big(0),
              tax: new Big(0),
              net: new Big(row.amount),
              reference: `broker:${key(row)}`
            };
            operations.push(operation);
            handled.add(row);
          }
        }
        for (const row of newRows.filter((r) => !handled.has(r))) {
          if (!['FEE', 'TAX'].includes(row.kind)) {
            fail(row, 'Unsupported Directa operation.');
            continue;
          }
          if (!new Big(row.amount).lt(0)) {
            fail(
              row,
              'A cost correction or refund needs manual reconciliation.'
            );
            continue;
          }
          const candidates = operations.filter((op) =>
            compatibleCost(row, op.primary, adapter)
          );
          const automatic = candidates.filter((op) =>
            automaticallyMatchesCost(row, op.primary, adapter)
          );
          const explicit = input.links?.[row.protocol];
          const matches = explicit
            ? candidates.filter((op) => op.primary.protocol === explicit)
            : automatic;
          const association = {
            sourceId: row.protocol,
            line: row.line,
            kind: row.kind as 'FEE' | 'TAX',
            status: 'UNRESOLVED' as BrokerResolutionStatus,
            targetId: undefined as string | undefined,
            candidates: candidates.map((op) => ({
              id: op.primary.protocol,
              line: op.primary.line,
              isin: op.primary.isin,
              kind: op.primary.kind,
              date: op.primary.operationDate,
              gross: op.primary.amount
            }))
          };
          plan.costAssociations!.push(association);
          if (matches.length !== 1) {
            association.status = candidates.length
              ? 'CONFIRMATION_REQUIRED'
              : 'UNRESOLVED';
            if (
              row.attachment === 'DIVIDEND' &&
              orders.some(
                (order) =>
                  order.type === 'DIVIDEND' &&
                  order.SymbolProfile.isin === row.isin &&
                  order.date.toISOString().slice(0, 10) === row.operationDate
              )
            ) {
              fail(
                row,
                'A previously imported dividend needs reconciliation before adding withholding. Existing financial data are not overwritten.'
              );
              continue;
            }
            fail(
              row,
              'Select one compatible activity for this cost. Matching dates alone are insufficient; costs for a previously imported activity cannot be added automatically.'
            );
            continue;
          }
          const op = matches[0];
          association.status = explicit ? 'CONFIRMED' : 'AUTOMATIC';
          association.targetId = op.primary.protocol;
          op.rows.push(row);
          op[row.kind === 'FEE' ? 'fee' : 'tax'] = op[
            row.kind === 'FEE' ? 'fee' : 'tax'
          ].minus(row.amount);
          op.net = op.net.plus(row.amount);
          handled.add(row);
        }
        for (const op of operations.filter(
          (op) => op.primary.kind === 'DIVIDEND'
        ))
          if (op.tax.gt(op.primary.amount))
            for (const row of op.rows.filter((row) => row.kind === 'TAX'))
              fail(
                row,
                'The combined withholding exceeds the gross dividend. Review the source correction.'
              );
        for (const [protocol] of Object.entries(input.links ?? {}))
          if (!newRows.some((row) => row.protocol === protocol)) {
            if (!parsed.rows.some((row) => row.protocol === protocol))
              plan.errors.push('Unknown cost association.');
          }
        const excluded = new Set(input.excluded ?? []);
        if (
          [...excluded].some(
            (id) => !operations.some((op) => op.primary.protocol === id)
          )
        )
          plan.errors.push('Unknown excluded operation.');
        for (const op of operations.filter((op) =>
          ['BUY', 'SELL', 'DIVIDEND'].includes(op.primary.kind)
        )) {
          if (excluded.has(op.primary.protocol)) continue;
          const resolution = resolutions.find(
            (item) => item.isin === op.primary.isin
          );
          const chosen = resolution?.candidates.find(
            (candidate) => candidate.key === resolution.selected
          );
          if (
            !chosen ||
            !resolution ||
            !['AUTOMATIC', 'CONFIRMED'].includes(resolution.status)
          )
            continue;
          const current = profiles.find(
            (profile) =>
              profile.dataSource === chosen.dataSource &&
              profile.symbol === chosen.symbol
          );
          const basis = importBases.get(getAssetProfileIdentifier(chosen));
          if (
            coordinated &&
            (!basis ||
              basis.pending ||
              basis.profileId !== (chosen.id ?? null) ||
              (basis.profileId !== null &&
                (basis.profileCurrency !== chosen.currency ||
                  (basis.profileIsin && basis.profileIsin !== chosen.isin) ||
                  (basis.profileUserId !== null &&
                    basis.profileUserId !== userId))))
          ) {
            fail(
              op.primary,
              'The stored instrument conflicts with its verified listing. Preview again.'
            );
            continue;
          }
          if (
            chosen.id &&
            (current?.id !== chosen.id ||
              (current.isin && current.isin !== chosen.isin) ||
              current.currency !== chosen.currency)
          ) {
            fail(
              op.primary,
              'The stored instrument conflicts with its verified listing.'
            );
            continue;
          }
          op.profile = {
            id: chosen.id ?? '',
            symbol: chosen.symbol,
            dataSource: chosen.dataSource,
            currency: chosen.currency,
            isin: chosen.isin,
            name: chosen.name,
            assetClass: chosen.assetClass,
            assetSubClass: chosen.assetSubClass
          };
          const quantity =
              op.primary.kind === 'DIVIDEND'
                ? new Big(1)
                : new Big(op.primary.quantity),
            price = new Big(op.primary.amount).abs().div(quantity).toNumber();
          if (
            !Number.isFinite(price) ||
            !new Big(price)
              .mul(quantity.toNumber())
              .round(2)
              .eq(new Big(op.primary.amount).abs())
          )
            fail(
              op.primary,
              'The trade cannot be represented at cent precision by the activity model.'
            );
          if (
            current &&
            orders.some(
              (order) =>
                !records.some((record) => record.orderId === order.id) &&
                order.symbolProfileId === current.id &&
                order.type === op.primary.kind &&
                order.date.toISOString().slice(0, 10) ===
                  op.primary.operationDate &&
                order.quantity === quantity.toNumber() &&
                new Big(order.unitPrice)
                  .mul(order.quantity)
                  .minus(new Big(op.primary.amount).abs())
                  .abs()
                  .lt('0.005')
            )
          )
            fail(
              op.primary,
              'A similar activity already exists without this broker protocol. Review it manually; it will not be duplicated or silently adopted.'
            );
        }
        for (const resolution of resolutions)
          if (!resolution.selected)
            plan.errors.push(
              `Instrument ${resolution.isin}: ${resolution.reason}`
            );
        for (const op of operations.filter(
          (item) => !['BUY', 'SELL', 'DIVIDEND'].includes(item.primary.kind)
        )) {
          if (
            state?.events.some(
              (event) =>
                !event.orderId &&
                !event.importReference?.startsWith('broker:') &&
                event.type === 'MOVEMENT' &&
                event.date.toISOString().slice(0, 10) ===
                  op.primary.operationDate &&
                new Big(event.value.toString())
                  .minus(event.fee.toString())
                  .eq(op.net)
            )
          )
            fail(
              op.primary,
              'A similar manual cash movement already exists without broker identity. Reconcile it manually before importing.'
            );
        }
        if (operations.some((o) => o.primary.kind === 'DIVIDEND'))
          plan.warnings.push(
            'Directa does not report dividend share quantities. Each dividend is represented as one income unit at its gross amount.'
          );
        operations.sort(
          (a, b) =>
            a.primary.operationDate.localeCompare(b.primary.operationDate) ||
            (parsed.ordering === 'DESCENDING'
              ? b.primary.line - a.primary.line
              : a.primary.line - b.primary.line)
        );
        const unresolvedTargets = new Set(
          plan
            .costAssociations!.filter((item) => !item.targetId)
            .flatMap((item) => item.candidates.map((candidate) => candidate.id))
        );
        const status = (
          op: Operation
        ): 'IMPORTABLE' | 'BLOCKED' | 'EXCLUDED' =>
          excluded.has(op.primary.protocol)
            ? 'EXCLUDED'
            : unresolvedTargets.has(op.primary.protocol) ||
                op.rows.some(
                  (row) =>
                    plan.rows.find((item) => item.line === row.line)?.status ===
                    'ERROR'
                ) ||
                (['BUY', 'SELL', 'DIVIDEND'].includes(op.primary.kind) &&
                  !op.profile)
              ? 'BLOCKED'
              : 'IMPORTABLE';
        for (const op of operations.filter((op) => status(op) === 'EXCLUDED'))
          for (const row of op.rows) {
            const item = plan.rows.find((item) => item.line === row.line)!;
            item.status = 'EXCLUDED';
            delete item.message;
          }
        for (const op of operations.filter((op) => status(op) === 'BLOCKED'))
          for (const row of op.rows) {
            const item = plan.rows.find((item) => item.line === row.line)!;
            if (item.status === 'NEW') {
              item.status = 'ERROR';
              const resolution = resolutions.find(
                (candidate) => candidate.isin === op.primary.isin
              );
              item.diagnosticCode =
                !op.profile &&
                ['BUY', 'SELL', 'DIVIDEND'].includes(op.primary.kind)
                  ? resolution?.status === 'CONFIRMATION_REQUIRED'
                    ? 'INSTRUMENT_CHOICE'
                    : resolution?.reason === 'PROVIDER_UNAVAILABLE'
                      ? 'PROVIDER_UNAVAILABLE'
                      : 'INSTRUMENT_UNRESOLVED'
                  : 'COST_ASSOCIATION';
            }
          }
        plan.errors = plan.errors.filter((message) => {
          const line = /^Row (\d+):/.exec(message);
          return (
            !line ||
            plan.rows.find((row) => row.line === Number(line[1]))?.status !==
              'EXCLUDED'
          );
        });
        plan.operations = operations.map((op) => ({
          id: op.primary.protocol,
          lines: op.rows.map((row) => row.line),
          date: op.primary.operationDate,
          valueDates: op.rows.map((row) => row.valueDate),
          kind: op.primary.kind,
          status: status(op),
          isin: op.primary.isin,
          symbol: op.profile?.symbol,
          quantity: op.primary.kind === 'DIVIDEND' ? '1' : op.primary.quantity,
          gross: op.primary.amount,
          fee: op.fee.toFixed(),
          tax: (op.primary.kind === 'TAX'
            ? op.tax.plus(new Big(op.primary.amount).abs())
            : op.tax
          ).toFixed(),
          net: op.net.toFixed()
        }));
        for (const currency of [
          ...new Set(parsed.rows.map((row) => row.currency))
        ]) {
          const source = parsed.rows
            .filter((row) => row.currency === currency)
            .reduce((sum, row) => sum.plus(row.amount), new Big(0));
          const imported = operations
            .filter(
              (op) =>
                op.primary.currency === currency && status(op) === 'IMPORTABLE'
            )
            .reduce((sum, op) => sum.plus(op.net), new Big(0));
          const duplicate = plan.rows
            .filter(
              (row) => row.currency === currency && row.status === 'DUPLICATE'
            )
            .reduce((sum, row) => sum.plus(row.amount), new Big(0));
          const excludedAmount = operations
            .filter(
              (op) =>
                op.primary.currency === currency && status(op) === 'EXCLUDED'
            )
            .reduce((sum, op) => sum.plus(op.net), new Big(0));
          const unresolved = source
            .minus(imported)
            .minus(duplicate)
            .minus(excludedAmount);
          plan.reconciliation.push({
            currency,
            source: source.toFixed(),
            imported: imported.toFixed(),
            duplicates: duplicate.toFixed(),
            excluded: excludedAmount.toFixed(),
            unresolved: unresolved.toFixed()
          });
          if (!unresolved.eq(0))
            plan.errors.push(
              'Source cash does not reconcile with imported and duplicate rows.'
            );
        }
        const importable = operations.filter(
          (op) => status(op) === 'IMPORTABLE'
        );
        const entries = () =>
          importable.map((o) => ({
            reference: o.reference,
            orderId: o.orderId,
            event: {
              type: 'MOVEMENT' as const,
              date: o.primary.operationDate,
              amount: o.net.toFixed(),
              fee: '0',
              comment: `${input.format}: ${o.primary.sourceType}`,
              economicClassification: ['DEPOSIT', 'WITHDRAWAL'].includes(
                o.primary.kind
              )
                ? ('EXTERNAL_CAPITAL' as const)
                : ['EXPENSE', 'TAX'].includes(o.primary.kind)
                  ? ('EXPENSE' as const)
                  : undefined
            }
          }));
        if (state && !plan.errors.length) {
          try {
            Object.assign(
              plan,
              await this.cash.importBrokerBatch(tx, scope, entries(), true)
            );
          } catch {
            plan.errors.push(
              'The imported cash falls outside the managed interval or conflicts with existing cash history.'
            );
          }
        }
        plan.digest = brokerHash({
          input: { ...input, digest: undefined },
          account,
          state,
          records,
          orders,
          profiles,
          ...(coordinated
            ? {
                importBases: [...bases].sort((a, b) =>
                  getAssetProfileIdentifier(a).localeCompare(
                    getAssetProfileIdentifier(b)
                  )
                )
              }
            : {}),
          resolutions: resolutions.map((item) => ({
            isin: item.isin,
            status: item.status,
            selected: item.selected,
            candidates: item.candidates.map((candidate) => ({
              key: candidate.key,
              currency: candidate.currency,
              exchange: candidate.exchange,
              isin: candidate.isin
            }))
          })),
          operations: plan.operations
        });
        const category = (message: string): BrokerDiagnosticCode =>
          message.includes('Enable Cash Management')
            ? 'CASH_REQUIRED'
            : message.includes('Explicitly accept')
              ? 'DATE_POLICY'
              : /currency|foreign-currency/i.test(message)
                ? 'CURRENCY'
                : /compatible activity|withholding|cost on/i.test(message)
                  ? 'COST_ASSOCIATION'
                  : /deleted or changed|different content|different identity format/i.test(
                        message
                      )
                    ? 'CHANGED_IMPORT'
                    : /similar|previously imported/i.test(message)
                      ? 'EXISTING_RECORD'
                      : /cash falls outside|cash history/i.test(message)
                        ? 'HISTORY_CONFLICT'
                        : /does not reconcile/i.test(message)
                          ? 'RECONCILIATION'
                          : /stored instrument/i.test(message)
                            ? 'PROFILE_CONFLICT'
                            : 'INVALID_SOURCE';
        const groups = new Map<string, BrokerDiagnostic>();
        const add = (
          code: BrokerDiagnosticCode,
          severity: 'ERROR' | 'WARNING',
          line?: number,
          isin?: string
        ) => {
          const key = code + ':' + (isin ?? '');
          const entry = groups.get(key) ?? {
            code,
            severity,
            lines: [],
            ...(isin ? { isin } : {})
          };
          if (line && !entry.lines!.includes(line)) entry.lines!.push(line);
          groups.set(key, entry);
        };
        for (const row of plan.rows.filter((row) => row.status === 'ERROR')) {
          row.diagnosticCode ??= category(row.message ?? '');
          add(
            row.diagnosticCode,
            'ERROR',
            row.line,
            [
              'INSTRUMENT_UNRESOLVED',
              'INSTRUMENT_CHOICE',
              'PROVIDER_UNAVAILABLE',
              'PROFILE_CONFLICT'
            ].includes(row.diagnosticCode)
              ? row.isin
              : undefined
          );
        }
        for (const error of plan.errors.filter(
          (message) => !/^Row |^Instrument /.test(message)
        ))
          add(category(error), 'ERROR');
        for (const resolution of resolutions)
          if (!resolution.selected)
            add(
              resolution.status === 'CONFIRMATION_REQUIRED'
                ? 'INSTRUMENT_CHOICE'
                : resolution.reason === 'PROVIDER_UNAVAILABLE'
                  ? 'PROVIDER_UNAVAILABLE'
                  : resolution.reason === 'PROFILE_CONFLICT'
                    ? 'PROFILE_CONFLICT'
                    : 'INSTRUMENT_UNRESOLVED',
              'ERROR',
              undefined,
              resolution.isin
            );
        if (parsed.rows.some((row) => row.operationDate !== row.valueDate))
          add('SOURCE_DATES', 'WARNING');
        if (parsed.ordering === 'DESCENDING') add('SOURCE_ORDER', 'WARNING');
        if (operations.some((op) => op.primary.kind === 'DIVIDEND'))
          add('DIVIDEND_QUANTITY', 'WARNING');
        if (
          importable.some(
            (op) => op.profile && op.profile.currency !== account.currency
          )
        )
          add('VALUATION_CURRENCY', 'WARNING');
        if (excluded.size) add('EXCLUSIONS', 'WARNING');
        plan.diagnostics = [...groups.values()];
        plan.summary = {
          recognized: plan.rows.filter((row) => row.kind !== 'UNSUPPORTED')
            .length,
          importable: importable.length,
          blocked:
            operations.filter((op) => status(op) === 'BLOCKED').length +
            plan.rows.filter(
              (row) =>
                row.status === 'ERROR' &&
                !operations.some((op) =>
                  op.rows.some((source) => source.line === row.line)
                )
            ).length,
          excluded: excluded.size,
          automatic: resolutions.filter((item) => item.status === 'AUTOMATIC')
            .length,
          confirmed: resolutions.filter((item) => item.status === 'CONFIRMED')
            .length,
          needsConfirmation: resolutions.filter(
            (item) => item.status === 'CONFIRMATION_REQUIRED'
          ).length,
          unresolvable: resolutions.filter(
            (item) => item.status === 'UNRESOLVED'
          ).length
        };
        // This map is local to each transaction attempt and is only returned
        // to the caller if the financial transaction commits.
        const committedProfileIds = new Map<string, string>();
        if (preview) return { plan, committedProfileIds };
        if (input.digest !== plan.digest)
          throw new ConflictException(
            'The source, destination or choices changed. Preview again.'
          );
        if (plan.errors.length)
          throw new BadRequestException(
            'The broker preview contains unresolved errors.'
          );
        const plannedProfiles = new Map<string, Profile>();
        if (coordinated) {
          for (const op of importable) {
            if (!op.profile) continue;
            const key = getAssetProfileIdentifier(op.profile);
            const previous = plannedProfiles.get(key);
            if (
              previous &&
              (previous.id !== op.profile.id ||
                previous.currency !== op.profile.currency ||
                previous.isin !== op.profile.isin)
            ) {
              throw new ConflictException(
                'Conflicting imported instrument identities. Preview again.'
              );
            }
            plannedProfiles.set(key, op.profile);
          }
        }
        const lockedProfiles = coordinated
          ? await this.marketData.lockImportedProfiles(
              tx,
              [...plannedProfiles.keys()].map((key) => {
                const basis = importBases.get(key);
                if (!basis)
                  throw new ConflictException(
                    'Missing broker instrument basis. Preview again.'
                  );
                return basis;
              }),
              userId
            )
          : undefined;
        for (const op of importable)
          if (op.profile) {
            const profileKey = getAssetProfileIdentifier(op.profile);
            let profileId = op.profile.id;
            if (lockedProfiles) {
              const committedId = committedProfileIds.get(profileKey);
              if (committedId) {
                profileId = committedId;
              } else {
                const current = lockedProfiles.get(profileKey);
                if (
                  current === undefined ||
                  (current?.id ?? '') !== op.profile.id ||
                  (current &&
                    (current.currency !== op.profile.currency ||
                      (current.isin && current.isin !== op.profile.isin) ||
                      (current.userId !== null && current.userId !== userId)))
                ) {
                  throw new ConflictException(
                    'The instrument identity changed. Preview again.'
                  );
                }
                const profile =
                  current ??
                  (await tx.symbolProfile.create({
                    data: {
                      dataSource: op.profile.dataSource,
                      symbol: op.profile.symbol,
                      isin: op.profile.isin,
                      currency: op.profile.currency,
                      name: op.profile.name,
                      assetClass: op.profile.assetClass,
                      assetSubClass: op.profile.assetSubClass
                    }
                  }));
                if (current && !current.isin) {
                  await tx.symbolProfile.update({
                    where: { id: current.id },
                    data: { isin: op.profile.isin }
                  });
                }
                profileId = profile.id;
                committedProfileIds.set(profileKey, profileId);
              }
            } else {
              if (
                profileId &&
                !profiles.find((profile) => profile.id === profileId)?.isin
              )
                await tx.symbolProfile.update({
                  where: { id: profileId },
                  data: { isin: op.profile.isin }
                });
              if (!profileId) {
                const p = await tx.symbolProfile.upsert({
                  where: {
                    dataSource_symbol: {
                      dataSource: op.profile.dataSource,
                      symbol: op.profile.symbol
                    }
                  },
                  create: {
                    dataSource: op.profile.dataSource,
                    symbol: op.profile.symbol,
                    isin: op.profile.isin,
                    currency: op.profile.currency,
                    name: op.profile.name,
                    assetClass: op.profile.assetClass,
                    assetSubClass: op.profile.assetSubClass
                  },
                  update: {}
                });
                if (!p.isin && p.currency === op.profile.currency)
                  await tx.symbolProfile.update({
                    where: { id: p.id },
                    data: { isin: op.profile.isin }
                  });
                if (
                  (p.isin && p.isin !== op.profile.isin) ||
                  p.currency !== op.profile.currency
                )
                  throw new ConflictException(
                    'The instrument identity changed.'
                  );
                profileId = p.id;
              }
            }
            const quantity =
              op.primary.kind === 'DIVIDEND'
                ? new Big(1)
                : new Big(op.primary.quantity);
            const order = await tx.order.create({
              data: {
                ...scope,
                accountUserId: userId,
                symbolProfileId: profileId,
                currency: account.currency,
                date: new Date(`${op.primary.operationDate}T00:00:00Z`),
                type: op.primary.kind as 'BUY' | 'SELL' | 'DIVIDEND',
                quantity: quantity.toNumber(),
                unitPrice: new Big(op.primary.amount)
                  .abs()
                  .div(quantity)
                  .toNumber(),
                fee: op.fee.toNumber(),
                tax: op.tax.toNumber(),
                comment: 'Directa CSV'
              }
            });
            op.orderId = order.id;
          }
        Object.assign(
          plan,
          await this.cash.importBrokerBatch(
            tx,
            scope,
            entries(),
            false,
            input.confirmNegativeBalance
          )
        );
        for (const op of importable) {
          const order = op.orderId
            ? await tx.order.findUnique({
                where: { id: op.orderId },
                include: { SymbolProfile: true }
              })
            : undefined;
          const event = await tx.cashEvent.findFirst({
            where: { ...scope, importReference: op.reference }
          });
          if (!event)
            throw new ConflictException('The imported cash event is missing.');
          const outputFingerprint = brokerOutputFingerprint(order, event);
          for (const row of op.rows)
            await tx.brokerImportRecord.create({
              data: {
                ...scope,
                key: key(row),
                fingerprint: fingerprint(row),
                orderId: op.orderId,
                cashReference: op.reference,
                details: {
                  operationDate: row.operationDate,
                  valueDate: row.valueDate,
                  currency: row.currency,
                  sourceType: row.sourceType,
                  amount: row.amount,
                  originalAmount: row.originalAmount,
                  identitySource: row.identitySource,
                  orderIdentity: row.orderIdentity,
                  outputFingerprint
                }
              }
            });
        }
        return { plan: { ...plan, restored: true }, committedProfileIds };
      },
      Prisma.TransactionIsolationLevel.Serializable
    );
    if (!preview && result.operations.length) {
      await publishPortfolioChangeAfterCommit(this.emitter, userId);
    }
    if (!preview && this.gathering) {
      const items = result.operations
        .filter((op) =>
          resolutions.some(
            (item) =>
              item.isin === op.isin &&
              item.candidates.some(
                (candidate) => candidate.key === item.selected && !candidate.id
              )
          )
        )
        .flatMap((op) => {
          const identifier = {
            dataSource: 'YAHOO' as const,
            symbol: op.symbol!
          };
          const expectedProfileId = committedProfileIds.get(
            getAssetProfileIdentifier(identifier)
          );
          if (coordinated && !expectedProfileId) return [];
          return [
            { ...identifier, ...(coordinated ? { expectedProfileId } : {}) }
          ];
        });
      if (items.length)
        void this.gathering
          .gatherSymbols({
            priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
            dataGatheringItems: items
          })
          .catch(() => undefined);
    }
    return result;
  }
}

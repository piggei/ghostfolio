import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { IsinResolverService } from '@ghostfolio/api/services/data-provider/isin-resolver/isin-resolver.service';
import { JustEtfProvider } from '@ghostfolio/api/services/data-provider/isin-resolver/providers/justetf/justetf.provider';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { DATA_GATHERING_QUEUE_PRIORITY_HIGH } from '@ghostfolio/common/config';
import {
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
import { DirectaAdapter } from './directa.adapter';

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
        currency: string;
        SymbolProfile: { symbol: string; dataSource: string };
      }
    | undefined,
  event: {
    date: Date;
    value: { toString(): string };
    fee: { toString(): string };
    orderId?: string;
    economicClassification?: string;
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
>;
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
  private readonly resolver = new IsinResolverService();
  constructor(
    private readonly prisma: PrismaService,
    private readonly cash: CashManagementService,
    private readonly providers: DataProviderService,
    private readonly emitter: EventEmitter2,
    @Optional() private readonly gathering?: DataGatheringService
  ) {}
  async run(
    input: BrokerImportInput,
    userId: string,
    preview: boolean
  ): Promise<BrokerImportPreview> {
    if (input.format !== 'DIRECTA')
      throw new BadRequestException('Unsupported broker format.');
    const adapter = this.adapters.find((a) => a.format === input.format);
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
    // Network verification runs before taking financial locks. No SymbolProfile is created in preview.
    const verified = new Map<string, Profile>();
    for (const [isin, symbol] of Object.entries(input.symbols ?? {})) {
      if (!parsed.rows.some((row) => row.isin === isin))
        throw new BadRequestException('Unknown ISIN choice.');
      const existing = await this.prisma.symbolProfile.findFirst({
        where: { isin, symbol, OR: [{ userId: null }, { userId }] }
      });
      if (existing) continue;
      if (!this.resolver.resolveExisting({ dataSource: 'YAHOO', symbol, isin }))
        continue;
      const check = await new JustEtfProvider().verifyListing({
        candidate: { isin },
        request: { dataSource: 'YAHOO', symbol }
      });
      if (
        check.status !== 'VERIFIED' ||
        !this.resolver.resolveVerifiedListings({
          symbol,
          listings: [check.listing]
        })
      )
        continue;
      try {
        const profiles = await this.providers.getAssetProfiles([
          { dataSource: 'YAHOO', symbol }
        ]);
        const quote = Object.values(profiles)[0];
        if (quote?.currency)
          verified.set(isin, {
            id: '',
            symbol,
            dataSource: 'YAHOO',
            isin,
            currency: quote.currency,
            name: quote.name ?? symbol
          });
      } catch {
        /* A provider failure remains unresolved and blocks import. */
      }
    }
    const result = await this.cash.runInAccounts(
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
            isin: {
              in: [
                ...new Set(parsed.rows.map((row) => row.isin).filter(Boolean))
              ]
            },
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
          instruments: [],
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
          const item = plan.rows.find((r) => r.line === row.line);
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
              'A cost must be a debit. Corrections require manual review.'
            );
            continue;
          }
          const explicit = input.links?.[row.protocol];
          const matches = operations.filter(
            (o) =>
              ['BUY', 'SELL', 'DIVIDEND'].includes(o.primary.kind) &&
              (explicit
                ? o.primary.protocol === explicit
                : row.orderReference &&
                  o.primary.orderReference === row.orderReference) &&
              (!row.isin || o.primary.isin === row.isin) &&
              o.primary.currency === row.currency &&
              (row.kind !== 'FEE' || o.primary.kind !== 'DIVIDEND') &&
              (row.attachment !== 'DIVIDEND' ||
                o.primary.kind === 'DIVIDEND') &&
              (row.attachment !== 'SALE' || o.primary.kind === 'SELL')
          );
          if (matches.length !== 1) {
            fail(
              row,
              'Select one compatible activity for this cost. Matching dates alone are insufficient; costs for a previously imported activity cannot be added automatically.'
            );
            continue;
          }
          const op = matches[0];
          if (row.operationDate !== op.primary.operationDate) {
            fail(
              row,
              'A cost on a different operation date cannot be attached without changing cash history.'
            );
            continue;
          }
          op.rows.push(row);
          op[row.kind === 'FEE' ? 'fee' : 'tax'] = op[
            row.kind === 'FEE' ? 'fee' : 'tax'
          ].minus(row.amount);
          op.net = op.net.plus(row.amount);
          handled.add(row);
        }
        for (const [protocol] of Object.entries(input.links ?? {}))
          if (!newRows.some((row) => row.protocol === protocol)) {
            if (!parsed.rows.some((row) => row.protocol === protocol))
              plan.errors.push('Unknown cost association.');
          }
        for (const isin of [
          ...new Set(
            operations
              .filter((o) =>
                ['BUY', 'SELL', 'DIVIDEND'].includes(o.primary.kind)
              )
              .map((o) => o.primary.isin)
          )
        ]) {
          const candidates = profiles.filter(
            (p) => p.isin === isin && p.dataSource !== 'MANUAL'
          );
          plan.instruments.push({
            isin,
            candidates: candidates.map((p) => ({
              symbol: p.symbol,
              name: p.name ?? p.symbol
            }))
          });
          const selected = input.symbols?.[isin];
          const possible = selected
            ? candidates.filter((p) => p.symbol === selected)
            : candidates;
          const chosen =
            possible.length === 1 ? possible[0] : verified.get(isin);
          if (
            !isin ||
            !this.resolver.resolveExisting({
              dataSource: 'YAHOO',
              symbol: chosen?.symbol ?? '',
              isin
            }) ||
            !chosen
          )
            plan.errors.push(
              'Choose a verified listing for each ISIN. New ETF listings require an exact listing verification; unsupported or ambiguous instruments remain blocked.'
            );
          for (const op of operations.filter(
            (o) =>
              o.primary.isin === isin &&
              ['BUY', 'SELL', 'DIVIDEND'].includes(o.primary.kind)
          )) {
            op.profile = chosen;
            if (chosen && chosen.currency !== account.currency)
              fail(
                op.primary,
                'The instrument currency differs from the cash currency. No exchange rate is invented.'
              );
            if (chosen) {
              const quantity =
                op.primary.kind === 'DIVIDEND'
                  ? new Big(1)
                  : new Big(op.primary.quantity);
              const price = new Big(op.primary.amount)
                .abs()
                .div(quantity)
                .toNumber();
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
              const legacy = orders.filter(
                (o) =>
                  !records.some((record) => record.orderId === o.id) &&
                  o.symbolProfileId === chosen.id &&
                  o.type === op.primary.kind &&
                  o.date.toISOString().slice(0, 10) ===
                    op.primary.operationDate &&
                  o.quantity === quantity.toNumber() &&
                  new Big(o.unitPrice)
                    .mul(o.quantity)
                    .minus(new Big(op.primary.amount).abs())
                    .abs()
                    .lt('0.005')
              );
              if (legacy.length)
                fail(
                  op.primary,
                  'A similar activity already exists without this broker protocol. Review it manually; it will not be duplicated or silently adopted.'
                );
            }
          }
        }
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
            a.primary.line - b.primary.line
        );
        plan.operations = operations.map((o) => ({
          id: o.primary.protocol,
          lines: o.rows.map((r) => r.line),
          date: o.primary.operationDate,
          valueDates: o.rows.map((r) => r.valueDate),
          kind: o.primary.kind,
          isin: o.primary.isin,
          symbol: o.profile?.symbol,
          quantity: o.primary.kind === 'DIVIDEND' ? '1' : o.primary.quantity,
          gross: o.primary.amount,
          fee: o.fee.toFixed(),
          tax: (o.primary.kind === 'TAX'
            ? o.tax.plus(new Big(o.primary.amount).abs())
            : o.tax
          ).toFixed(),
          net: o.net.toFixed()
        }));
        for (const currency of [
          ...new Set(parsed.rows.map((row) => row.currency))
        ]) {
          const sum = (rows: BrokerSourceRow[]) =>
            rows
              .filter((row) => row.currency === currency)
              .reduce((n, row) => n.plus(row.amount), new Big(0));
          const source = sum(parsed.rows),
            imported = operations
              .filter((o) => o.primary.currency === currency)
              .reduce((n, o) => n.plus(o.net), new Big(0)),
            duplicates = sum(
              plan.rows.filter((row) => row.status === 'DUPLICATE')
            );
          const unresolved = source.minus(imported).minus(duplicates);
          plan.reconciliation.push({
            currency,
            source: source.toFixed(),
            imported: imported.toFixed(),
            duplicates: duplicates.toFixed(),
            unresolved: unresolved.toFixed()
          });
          if (!unresolved.eq(0))
            plan.errors.push(
              'Source cash does not reconcile with imported and duplicate rows.'
            );
        }
        const entries = () =>
          operations.map((o) => ({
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
          verified: [...verified],
          operations: plan.operations
        });
        if (preview) return plan;
        if (input.digest !== plan.digest)
          throw new ConflictException(
            'The source, destination or choices changed. Preview again.'
          );
        if (plan.errors.length)
          throw new BadRequestException(
            'The broker preview contains unresolved errors.'
          );
        for (const op of operations)
          if (op.profile) {
            let profileId = op.profile.id;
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
                  name: op.profile.name
                },
                update: {}
              });
              if (
                p.isin !== op.profile.isin ||
                p.currency !== op.profile.currency
              )
                throw new ConflictException('The instrument identity changed.');
              profileId = p.id;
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
        for (const op of operations) {
          const order = op.orderId
            ? await tx.order.findUnique({
                where: { id: op.orderId },
                include: { SymbolProfile: true }
              })
            : undefined;
          const event = await tx.cashEvent.findFirst({
            where: { ...scope, importReference: op.reference }
          });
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
        return { ...plan, restored: true };
      },
      Prisma.TransactionIsolationLevel.Serializable
    );
    if (!preview && result.operations.length)
      this.emitter.emit(
        PortfolioChangedEvent.getName(),
        new PortfolioChangedEvent({ userId })
      );
    if (!preview && this.gathering) {
      const items = result.operations
        .filter((op) => verified.has(op.isin))
        .map((op) => ({ dataSource: 'YAHOO' as const, symbol: op.symbol }));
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

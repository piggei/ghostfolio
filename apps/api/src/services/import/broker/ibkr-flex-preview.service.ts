import {
  BrokerImportInput,
  BrokerImportPreview
} from '@ghostfolio/common/interfaces/broker-import.interface';
import { BrokerReportDiagnosticCode } from '@ghostfolio/common/interfaces/broker-report.interface';

import { Injectable } from '@nestjs/common';

import { BrokerInstrumentResolver } from './broker-instrument-resolver.service';
import { brokerMarket as market } from './ibkr-flex-fields';
import { IbkrFlexAdapter } from './ibkr-flex.adapter';

/** No Prisma writer, cash service, alias store, gathering queue or account service.
 * The existing resolver only reads profiles and fetches public listing evidence.
 * No resolution is persisted, even when a single verified listing is found. */
@Injectable()
export class IbkrFlexPreviewService {
  constructor(private readonly instruments: BrokerInstrumentResolver) {}

  async preview(
    input: BrokerImportInput,
    userId: string
  ): Promise<BrokerImportPreview> {
    const report = new IbkrFlexAdapter().parse(input.csv);
    const eligible = report.operations.filter(
      (op) => op.status === 'SUPPORTED' && op.isin
    );
    const issue = (code: BrokerReportDiagnosticCode, lines: number[]) => {
      if (!lines.length) return;
      report.diagnostics.push({
        code,
        severity: 'WARNING',
        section: 'TRNT',
        fields: [],
        lines: [...new Set(lines)]
      });
    };
    // Bound identity groups, retaining every operation even when discovery is capped.
    const groups = [
      ...new Map(
        eligible.map((op) => [
          [op.isin, op.exchange, op.symbol, op.tradeCurrency].join('|'),
          op
        ])
      ).values()
    ];
    const limited = groups.slice(0, 25);
    issue(
      'IDENTITY_LIMIT',
      eligible
        .filter(
          (op) =>
            !limited.some(
              (group) =>
                group.isin === op.isin &&
                group.exchange === op.exchange &&
                group.symbol === op.symbol &&
                group.tradeCurrency === op.tradeCurrency
            )
        )
        .map((op) => op.line)
    );
    try {
      const resolutions = new Map<
        string,
        Awaited<ReturnType<BrokerInstrumentResolver['resolve']>>[number]
      >();
      for (const op of limited) {
        const key = [op.isin, op.exchange, op.symbol, op.tradeCurrency].join(
          '|'
        );
        try {
          const row = {
            isin: op.isin,
            ticker: op.symbol ?? '',
            currency: op.tradeCurrency ?? ''
          };
          const local = this.instruments.resolveFlexIdentity
            ? await this.instruments.resolveFlexIdentity(
                {
                  ...row,
                  isin: row.isin ?? '',
                  exchange: op.exchange ?? ''
                },
                userId
              )
            : null;
          const resolution =
            local ??
            (
              await this.instruments.resolve(
                [{ ...row, isin: row.isin ?? '' }],
                userId
              )
            )[0];
          if (resolution) resolutions.set(key, resolution);
        } catch {
          op.diagnosticCodes.push('PROVIDER');
        }
      }
      for (const op of eligible) {
        const resolution = resolutions.get(
          [op.isin, op.exchange, op.symbol, op.tradeCurrency].join('|')
        );
        op.identity.candidates = resolution?.candidates ?? [];
        if (resolution?.reason === 'PROVIDER_UNAVAILABLE') {
          op.diagnosticCodes.push('PROVIDER');
          continue;
        }
        const candidate =
          resolution?.candidates.length === 1
            ? resolution.candidates[0]
            : undefined;
        if (
          candidate &&
          resolution?.status === 'AUTOMATIC' &&
          candidate.isin === op.isin &&
          candidate.currency === op.tradeCurrency &&
          (!op.exchange || market(candidate.exchange) === market(op.exchange))
        ) {
          op.identity.status = 'VERIFIED';
          op.identity.selected = candidate.key;
          op.instrumentCurrency = candidate.currency;
        } else if ((resolution?.candidates.length ?? 0) > 1)
          op.identity.status = 'MULTIPLE';
      }
    } catch {
      for (const op of eligible) op.diagnosticCodes.push('PROVIDER');
    }
    const identity = report.capabilities?.find(
      (item) => item.name === 'INSTRUMENT_IDENTITY'
    );
    if (
      identity &&
      identity.status !== 'INVALID' &&
      eligible.some((op) => op.identity.status !== 'VERIFIED')
    )
      identity.status = 'PARTIAL';
    if (
      report.compatibility === 'COMPATIBLE' &&
      identity?.status !== 'AVAILABLE'
    )
      report.compatibility = 'PARTIAL';
    const unresolved = report.operations.filter(
      (op) => op.kind !== 'UNSUPPORTED' && op.identity.status !== 'VERIFIED'
    );
    for (const op of unresolved)
      if (!op.diagnosticCodes.includes('INSTRUMENT'))
        op.diagnosticCodes.push('INSTRUMENT');
    issue(
      'INSTRUMENT',
      unresolved.map((op) => op.line)
    );
    issue(
      'PROVIDER',
      report.operations
        .filter((op) => op.diagnosticCodes.includes('PROVIDER'))
        .map((op) => op.line)
    );
    return {
      format: 'IBKR_ACTIVITY_FLEX',
      report,
      digest: '',
      rowsRead: report.counts.parsed,
      counts: { ...report.counts },
      duplicates: 0,
      operations: [],
      rows: [],
      instruments: [],
      reconciliation: [],
      errors: [],
      warnings: []
    };
  }
}

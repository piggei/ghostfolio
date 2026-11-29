import {
  BrokerImportInput,
  BrokerImportPreview
} from '@ghostfolio/common/interfaces/broker-import.interface';
import { BrokerReportDiagnosticCode } from '@ghostfolio/common/interfaces/broker-report.interface';

import { Injectable } from '@nestjs/common';

import { BrokerInstrumentResolver } from './broker-instrument-resolver.service';
import { IbkrFlexAdapter } from './ibkr-flex.adapter';

const market = (value: string) => {
  const key = value.toUpperCase();
  return (
    (
      {
        NASDAQ: 'XNAS',
        NMS: 'XNAS',
        NGM: 'XNAS',
        NCM: 'XNAS',
        NYSE: 'XNYS',
        NYQ: 'XNYS',
        ARCA: 'ARCX',
        PCX: 'ARCX',
        MIL: 'XMIL',
        'BORSA ITALIANA': 'XMIL'
      } as Record<string, string>
    )[key] ?? key
  );
};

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
    try {
      const resolutions = eligible.length
        ? await this.instruments.resolve(
            eligible.map((op) => ({
              isin: op.isin,
              ticker: op.symbol || '',
              currency: op.tradeCurrency || ''
            })),
            userId
          )
        : [];
      for (const op of eligible) {
        const resolution = resolutions.find((entry) => entry.isin === op.isin);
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
          resolution.status === 'AUTOMATIC' &&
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

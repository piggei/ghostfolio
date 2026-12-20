import {
  BrokerReportPreview,
  BrokerReportDiagnosticCode,
  BrokerReportCapability,
  BrokerCapabilityStatus
} from '@ghostfolio/common/interfaces/broker-report.interface';

import { Big } from 'big.js';
import { isISIN } from 'class-validator';

import {
  FlexRecord,
  flexField,
  flexDay,
  flexDecimal,
  flexTimestampDay,
  instrumentSchema,
  brokerMarket
} from './ibkr-flex-fields';

/** Qualify evidence and arithmetic only. This module has no financial services. */
export function qualifyFlexReport(
  report: BrokerReportPreview,
  records: FlexRecord[]
): BrokerReportPreview {
  const diagnostic = (
    code: BrokerReportDiagnosticCode,
    lines: number[],
    section: string | null = null,
    fields: string[] = [],
    severity: 'ERROR' | 'WARNING' = 'WARNING'
  ) => {
    let group = report.diagnostics.find(
      (d) =>
        d.code === code &&
        d.section === section &&
        d.severity === severity &&
        JSON.stringify(d.fields) === JSON.stringify(fields)
    );
    if (!group) {
      group = { code, section, severity, fields, lines: [] };
      report.diagnostics.push(group);
    }
    group.lines = [...new Set([...group.lines, ...lines])].sort(
      (a, b) => a - b
    );
  };
  const account = (row: FlexRecord) =>
    row.values.accountid ||
    (report.sourceAccounts.length === 1 ? report.sourceAccounts[0] : null);
  const metadata = records.filter((row) =>
    instrumentSchema(Object.keys(row.values))
  );
  const trades = report.operations.filter((op) => op.section === 'TRNT');
  for (const op of trades) {
    const rows = metadata.filter(
      (row) =>
        (!!op.conid && row.values.conid === op.conid) ||
        (!!op.isin && row.values.isin === op.isin)
    );
    op.instrumentEvidence = [];
    for (const row of rows) {
      const v = row.values;
      const isin = v.isin || (v.securityidtype === 'ISIN' ? v.securityid : '');
      const conflict =
        (!!isin && !isISIN(isin)) ||
        (!!op.isin && !!isin && op.isin !== isin) ||
        (!!op.exchange &&
          !!v.listingexchange &&
          brokerMarket(op.exchange) !== brokerMarket(v.listingexchange)) ||
        (!!op.instrumentType &&
          !!v.assetclass &&
          op.instrumentType !== v.assetclass) ||
        (!!op.figi && !!v.figi && op.figi !== v.figi) ||
        (!!op.cusip && !!v.cusip && op.cusip !== v.cusip);
      if (conflict) {
        op.status = 'INVALID';
        op.diagnosticCodes.push('IDENTIFIER');
        diagnostic('IDENTIFIER', [op.line, row.line], row.section, [], 'ERROR');
        continue;
      }
      if (!Boolean(op.isin)) {
        op.isin = isin || null;
      }
      if (!Boolean(op.figi)) {
        op.figi = v.figi || null;
      }
      if (!Boolean(op.cusip)) {
        op.cusip =
          v.cusip || (v.securityidtype === 'CUSIP' ? v.securityid : null);
      }
      if (!Boolean(op.exchange)) {
        op.exchange = v.listingexchange || null;
      }
      op.instrumentEvidence.push({ section: row.section, line: row.line });
    }
  }
  report.evidence = records
    .filter((row) => row.section !== 'TRNT')
    .map((row) => {
      const v = row.values;
      const evidenceDate = flexDay(v.date || v.tradedate || '');
      return {
        section: row.section,
        line: row.line,
        role:
          row.section === 'STFU' || row.section === 'CRTT'
            ? ('RECONCILIATION_EVIDENCE' as const)
            : row.section === 'CTRN'
              ? ('CASH_EFFECT' as const)
              : ('INFORMATIONAL' as const),
        sourceAccount: account(row),
        transactionId: v.transactionid || null,
        tradeId: v.tradeid || null,
        currency: v.currency || null,
        amount: flexDecimal(v.amount),
        balance: flexDecimal(v.balance),
        date: Boolean(evidenceDate)
          ? evidenceDate!
          : flexTimestampDay(v.datetime || ''),
        settlementDate: flexDay(v.settledate || ''),
        activityCode: v.activitycode || v.type || null,
        relatedOperationLine: null,
        sourceValues: row.raw
      };
    });
  const ledger = report.evidence.filter((row) => row.section === 'STFU');
  const cash = report.evidence.filter((row) => row.section === 'CTRN');
  // Native transaction IDs are local to each section; only explicit Trade ID links
  // executions to ledger/cash evidence. Date/amount coincidences never create links.
  const duplicateLedger = new Set<number>();
  for (const row of ledger) {
    if (!row.transactionId) continue;
    const duplicates = ledger.filter(
      (other) =>
        other.sourceAccount === row.sourceAccount &&
        other.transactionId === row.transactionId
    );
    if (duplicates.length > 1)
      for (const item of duplicates) duplicateLedger.add(item.line);
  }
  if (duplicateLedger.size)
    diagnostic('DUPLICATE_ID', [...duplicateLedger], 'STFU', [], 'ERROR');
  report.cashLinks = trades
    .filter((op) => op.kind !== 'UNSUPPORTED')
    .map((op) => {
      const candidates = ledger.filter(
        (row) =>
          op.tradeId &&
          row.tradeId === op.tradeId &&
          row.sourceAccount === op.sourceAccount
      );
      const linkedTrades = trades.filter(
        (trade) =>
          trade.tradeId &&
          trade.tradeId === op.tradeId &&
          trade.sourceAccount === op.sourceAccount
      );
      const link = {
        operationLine: op.line,
        counterpartLines: candidates.map((row) => row.line),
        status: 'UNKNOWN' as NonNullable<
          BrokerReportPreview['cashLinks']
        >[number]['status'],
        currency: op.tradeCurrency,
        activityNet: op.net.value,
        cashNet: null as string | null,
        difference: null as string | null
      };
      if (!candidates.length) {
        link.status = 'MISSING';
        diagnostic('COUNTERPART_MISSING', [op.line], 'TRNT');
        return link;
      }
      if (
        candidates.length !== 1 ||
        linkedTrades.length !== 1 ||
        candidates.some((row) => duplicateLedger.has(row.line))
      ) {
        link.status = 'AMBIGUOUS';
        diagnostic('COUNTERPART_AMBIGUOUS', [
          op.line,
          ...link.counterpartLines
        ]);
        return link;
      }
      const row = candidates[0];
      if (
        !row.currency ||
        row.currency !== op.tradeCurrency ||
        (op.commission !== null && op.commissionCurrency !== op.tradeCurrency)
      ) {
        link.status = 'CURRENCY_CONFLICT';
        diagnostic('CURRENCY', [op.line, row.line]);
        return link;
      }
      link.cashNet = row.amount;
      if (row.amount === null || op.net.value === null) return link;
      link.difference = new Big(row.amount).minus(op.net.value).toFixed();
      link.status = new Big(link.difference).eq(0)
        ? 'MATCHED'
        : 'AMOUNT_DIFFERENCE';
      if (link.status !== 'MATCHED')
        diagnostic('CASH_DIFFERENCE', [op.line, row.line]);
      if (
        (row.date && row.date !== op.operationDate) ||
        (row.settlementDate && row.settlementDate !== op.operationDate) ||
        (op.settlementDate && op.settlementDate !== op.operationDate)
      )
        diagnostic('CASH_DATES', [op.line, row.line]);
      row.relatedOperationLine = op.line;
      for (const item of cash.filter(
        (item) =>
          item.tradeId === op.tradeId && item.sourceAccount === op.sourceAccount
      ))
        item.relatedOperationLine = op.line;
      return link;
    });
  // CTRN and STFU are parallel representations, never additive cash sources.
  // Only a unique, documented Trade ID link permits a comparison.
  let cashUnlinked = false,
    cashConflict = false;
  for (const item of cash) {
    const candidates = ledger.filter(
      (row) =>
        item.tradeId &&
        row.tradeId === item.tradeId &&
        row.sourceAccount === item.sourceAccount
    );
    const peers = cash.filter(
      (row) =>
        item.tradeId &&
        row.tradeId === item.tradeId &&
        row.sourceAccount === item.sourceAccount
    );
    if (!candidates.length) {
      cashUnlinked = true;
      diagnostic('COUNTERPART_MISSING', [item.line], 'CTRN');
      continue;
    }
    if (candidates.length !== 1 || peers.length !== 1) {
      cashConflict = true;
      diagnostic(
        'COUNTERPART_AMBIGUOUS',
        [item.line, ...candidates.map((row) => row.line)],
        'CTRN'
      );
      continue;
    }
    const other = candidates[0];
    item.relatedEvidenceLine = other.line;
    if (item.currency !== other.currency) {
      cashConflict = true;
      diagnostic('CURRENCY', [item.line, other.line], 'CTRN');
    } else if (
      item.amount !== null &&
      other.amount !== null &&
      !new Big(item.amount).eq(other.amount)
    ) {
      cashConflict = true;
      diagnostic('CASH_DIFFERENCE', [item.line, other.line], 'CTRN');
    }
    if (item.date && other.date && item.date !== other.date)
      diagnostic('CASH_DATES', [item.line, other.line], 'CTRN');
  }
  for (const row of records.filter((item) => item.section === 'CRTT')) {
    const v = row.values;
    for (const field of ['startingcash', 'endingcash'])
      if (v[field] && flexDecimal(v[field]) === null)
        diagnostic('NUMBER', [row.line], 'CRTT', [field], 'ERROR');
    for (const field of ['fromdate', 'todate'])
      if (v[field] && !flexDay(v[field]))
        diagnostic('DATE', [row.line], 'CRTT', [field], 'ERROR');
    if (
      flexDay(v.fromdate || '') &&
      flexDay(v.todate || '') &&
      flexDay(v.fromdate)! > flexDay(v.todate)!
    )
      diagnostic('DATE', [row.line], 'CRTT', ['FromDate', 'ToDate'], 'ERROR');
    if (v.currency && !/^[A-Z]{3}$/.test(v.currency))
      diagnostic('CURRENCY', [row.line], 'CRTT', [], 'ERROR');
  }
  report.cashBalances = records
    .filter((row) => row.section === 'CRTT')
    .map((row) => {
      const v = row.values,
        currency = v.currency || null;
      const result = {
        sourceAccount: account(row),
        currency,
        line: row.line,
        fromDate: flexDay(v.fromdate || ''),
        toDate: flexDay(v.todate || ''),
        startingCash: flexDecimal(v.startingcash),
        endingCash: flexDecimal(v.endingcash),
        ledgerAmount: null as string | null,
        difference: null as string | null,
        status: 'UNKNOWN' as NonNullable<
          BrokerReportPreview['cashBalances']
        >[number]['status']
      };
      const matching = ledger.filter(
        (item) =>
          item.sourceAccount === result.sourceAccount &&
          item.currency === currency
      );
      const otherBalances = records.filter(
        (item) =>
          item.section === 'CRTT' &&
          account(item) === result.sourceAccount &&
          item.values.currency === currency
      );
      if (
        otherBalances.length !== 1 ||
        matching.some((item) => duplicateLedger.has(item.line))
      ) {
        result.status = 'AMBIGUOUS';
        diagnostic('COUNTERPART_AMBIGUOUS', [
          row.line,
          ...matching.map((item) => item.line)
        ]);
        return result;
      }
      const trustworthy =
        currency &&
        /^[A-Z]{3}$/.test(currency) &&
        result.fromDate &&
        result.toDate &&
        result.fromDate <= result.toDate &&
        result.startingCash !== null &&
        result.endingCash !== null &&
        matching.length &&
        matching.every(
          (item) =>
            item.date &&
            item.date >= result.fromDate! &&
            item.date <= result.toDate! &&
            item.amount !== null
        );
      if (!trustworthy) return result;
      result.ledgerAmount = matching
        .reduce((sum, item) => sum.plus(item.amount!), new Big(0))
        .toFixed();
      result.difference = new Big(result.startingCash!)
        .plus(result.ledgerAmount)
        .minus(result.endingCash!)
        .toFixed();
      result.status = new Big(result.difference).eq(0)
        ? 'MATCHED'
        : 'AMOUNT_DIFFERENCE';
      if (result.status !== 'MATCHED')
        diagnostic('CASH_DIFFERENCE', [
          row.line,
          ...matching.map((item) => item.line)
        ]);
      return result;
    });

  const sections = (codes: string[]) =>
    report.sections.filter((s) => codes.includes(s.code)).map((s) => s.code);
  const assess = (
    name: BrokerReportCapability['name'],
    codes: string[],
    fields: string[],
    rows: FlexRecord[],
    status?: BrokerCapabilityStatus
  ): BrokerReportCapability => {
    const found = sections(codes);
    const headers = report.sections
      .filter((s) => codes.includes(s.code))
      .flatMap((s) => s.fields.map(flexField));
    const missing = fields.filter((field) => !headers.includes(field));
    const invalid = report.diagnostics.filter(
      (d) => d.severity === 'ERROR' && d.section && codes.includes(d.section)
    );
    return {
      name,
      status:
        status ??
        (!found.length
          ? 'UNAVAILABLE'
          : invalid.length
            ? 'INVALID'
            : missing.length || !rows.length
              ? 'PARTIAL'
              : 'AVAILABLE'),
      sections: found,
      missingFields: status === 'AVAILABLE' ? [] : missing,
      lines: rows.map((row) => row.line)
    };
  };
  const tradeRows = records.filter((row) => row.section === 'TRNT');
  const ordinary = trades.filter((op) => op.kind !== 'UNSUPPORTED');
  const sourceIdentity = ordinary.filter(
    (op) => op.isin && isISIN(op.isin) && op.exchange
  );
  const metadataCodes = [...new Set(metadata.map((row) => row.section))];
  const identityInvalid = report.diagnostics.some(
    (d) =>
      d.code === 'IDENTIFIER' &&
      d.severity === 'ERROR' &&
      (d.section === 'TRNT' || metadataCodes.includes(d.section ?? ''))
  );

  const ledgerInvalid = ledger.some(
    (row) =>
      row.amount === null ||
      !row.date ||
      !row.currency ||
      !/^[A-Z]{3}$/.test(row.currency)
  );
  for (const row of cash)
    if (!row.activityCode)
      diagnostic('MISSING_FIELDS', [row.line], 'CTRN', ['Type'], 'ERROR');
  for (const row of [...cash, ...ledger]) {
    if (row.amount === null)
      diagnostic('NUMBER', [row.line], row.section, ['Amount'], 'ERROR');
    if (!row.date) diagnostic('DATE', [row.line], row.section, [], 'ERROR');
    if (!row.currency || !/^[A-Z]{3}$/.test(row.currency))
      diagnostic('CURRENCY', [row.line], row.section, [], 'ERROR');
  }
  const cashInvalid =
    records.some((row) => row.section === 'CTRN' && !row.values.type) ||
    cash.some(
      (row) =>
        row.amount === null ||
        !row.date ||
        !row.currency ||
        !/^[A-Z]{3}$/.test(row.currency)
    );
  const balanceCurrencies = new Set(
    report.cashBalances
      .filter((row) => row.status === 'MATCHED')
      .map((row) => row.currency)
  );
  const unexplained =
    cashConflict ||
    report.cashLinks.some((link) =>
      ['AMBIGUOUS', 'CURRENCY_CONFLICT', 'AMOUNT_DIFFERENCE'].includes(
        link.status
      )
    ) ||
    report.cashBalances.some((row) =>
      ['AMOUNT_DIFFERENCE', 'AMBIGUOUS'].includes(row.status)
    ) ||
    duplicateLedger.size > 0;
  const reconciliationStatus: BrokerCapabilityStatus = !ledger.length
    ? 'UNAVAILABLE'
    : report.diagnostics.some(
          (d) => d.section === 'CRTT' && d.severity === 'ERROR'
        ) ||
        ledgerInvalid ||
        unexplained
      ? 'INVALID'
      : cashUnlinked ||
          cashInvalid ||
          !report.cashBalances.length ||
          !ledger.every(
            (row) =>
              row.amount !== null &&
              row.date &&
              row.currency &&
              balanceCurrencies.has(row.currency)
          ) ||
          report.cashLinks.some((link) => link.status !== 'MATCHED')
        ? 'PARTIAL'
        : 'AVAILABLE';
  const corporateRows = records.filter((row) => row.section === 'CORP');
  for (const row of corporateRows) {
    if (!row.values.type || !/^\d+$/.test(row.values.conid || ''))
      diagnostic('IDENTIFIER', [row.line], 'CORP', [], 'ERROR');
    if (!flexTimestampDay(row.values.datetime || ''))
      diagnostic('DATE', [row.line], 'CORP', [], 'ERROR');
    if (flexDecimal(row.values.quantity) === null)
      diagnostic('NUMBER', [row.line], 'CORP', [], 'ERROR');
  }
  report.capabilities = [
    assess(
      'TRADES',
      ['TRNT'],
      [
        'assetclass',
        'symbol',
        'currency',
        'tradedate',
        'quantity',
        'tradeprice',
        'buysell',
        'transactiontype',
        'opencloseindicator',
        'levelofdetail'
      ],
      tradeRows,
      !tradeRows.length
        ? report.sections.some((s) => s.code === 'TRNT')
          ? 'PARTIAL'
          : 'UNAVAILABLE'
        : trades.some((op) => op.status === 'INVALID')
          ? 'INVALID'
          : trades.some((op) => op.status !== 'SUPPORTED')
            ? 'PARTIAL'
            : undefined
    ),
    assess(
      'INSTRUMENT_IDENTITY',
      ['TRNT', ...metadataCodes],
      ['isin', 'listingexchange'],
      [...tradeRows, ...metadata],
      identityInvalid
        ? 'INVALID'
        : !ordinary.length
          ? 'UNAVAILABLE'
          : sourceIdentity.length === ordinary.length
            ? 'AVAILABLE'
            : 'PARTIAL'
    ),
    assess(
      'CASH_TRANSACTIONS',
      ['CTRN'],
      ['currency', 'amount', 'type', 'datetime'],
      records.filter((row) => row.section === 'CTRN'),
      cashInvalid ? 'INVALID' : undefined
    ),
    assess(
      'CASH_RECONCILIATION',
      ['STFU', 'CRTT'],
      [
        'currency',
        'amount',
        'tradeid',
        'startingcash',
        'endingcash',
        'fromdate',
        'todate'
      ],
      records.filter((row) => ['STFU', 'CRTT'].includes(row.section)),
      reconciliationStatus
    ),
    assess(
      'CORPORATE_ACTIONS',
      ['CORP'],
      ['type', 'conid', 'datetime', 'quantity'],
      records.filter((row) => row.section === 'CORP')
    )
  ];
  for (const capability of report.capabilities) {
    if (
      capability.name === 'TRADES' &&
      tradeRows.some(
        (row) =>
          (!row.values.accountid && report.sourceAccounts.length !== 1) ||
          (!row.values.transactionid && !row.values.tradeid)
      )
    ) {
      capability.status = 'INVALID';
      if (
        tradeRows.some(
          (row) => !row.values.accountid && report.sourceAccounts.length !== 1
        )
      )
        capability.missingFields.push('AccountID');
      if (
        tradeRows.some(
          (row) => !row.values.transactionid && !row.values.tradeid
        )
      )
        capability.missingFields.push('TradeID / TransactionID');
    }
  }
  const malformed = report.diagnostics.some(
    (d) =>
      ['STRUCTURE', 'CONFIGURATION'].includes(d.code) && d.severity === 'ERROR'
  );
  const badAccount = report.sourceAccounts.length !== 1;
  report.compatibility =
    malformed || badAccount
      ? 'INCOMPATIBLE'
      : report.operations.some((op) => op.status !== 'SUPPORTED') ||
          report.capabilities.some((cap) => cap.status !== 'AVAILABLE') ||
          report.diagnostics.some((d) => d.severity === 'ERROR')
        ? 'PARTIAL'
        : 'COMPATIBLE';
  report.counts = {
    parsed: report.operations.length,
    supported: report.operations.filter((op) => op.status === 'SUPPORTED')
      .length,
    unsupported: report.operations.filter((op) => op.status === 'UNSUPPORTED')
      .length,
    invalid: report.operations.filter((op) => op.status === 'INVALID').length
  };
  if (malformed)
    for (const capability of report.capabilities) capability.status = 'INVALID';
  return report;
}

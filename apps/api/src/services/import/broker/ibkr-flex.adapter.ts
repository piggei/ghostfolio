import {
  BrokerReportPreview,
  BrokerReportOperation,
  BrokerReportDiagnosticCode,
  BrokerReportAmount
} from '@ghostfolio/common/interfaces/broker-report.interface';

import { Big } from 'big.js';
import { isISIN } from 'class-validator';
import { parse } from 'papaparse';

import { BrokerReportAdapter } from './broker-adapter';
import { qualifyFlexReport } from './ibkr-flex-analysis';
import {
  flexField as canonical,
  flexDay as day,
  flexDecimal as decimal,
  flexTimestampDay,
  instrumentSchema,
  FlexRecord
} from './ibkr-flex-fields';

export const IBKR_TRADE_FIELDS = [
  'AssetClass',
  'Symbol',
  'Currency',
  'TradeDate',
  'TransactionType',
  'Quantity',
  'TradePrice',
  'Buy/Sell',
  'Open/CloseIndicator',
  'LevelOfDetail'
];
export const IBKR_COVERAGE_SECTIONS = ['ACCT', 'STFU', 'CRTT', 'CTRN', 'CORP'];
const knownSections = new Set([
  'ACCT',
  'TRNT',
  'STFU',
  'CRTT',
  'CORP',
  'CTRN',
  'TRFR'
]);
const unknownAmount = (): BrokerReportAmount => ({
  value: null,
  origin: 'UNKNOWN'
});

export class IbkrFlexAdapter implements BrokerReportAdapter<BrokerReportPreview> {
  readonly format = 'IBKR_ACTIVITY_FLEX' as const;
  recognizes(csv: string): boolean {
    const report = this.parse(csv);
    return report.sections.some((section) => section.code === 'TRNT');
  }
  parse(csv: string): BrokerReportPreview {
    const report: BrokerReportPreview = {
      broker: 'IBKR',
      format: this.format,
      profile: 'NG_IBKR_ACTIVITY_FLEX_V1',
      mode: 'PREVIEW_ONLY',
      compatibility: 'COMPATIBLE',
      accountingCoverage: 'UNVERIFIED',
      sourceAccounts: [],
      accountCurrencies: [],
      sections: [],
      missingSections: [],
      operations: [],
      diagnostics: [],
      counts: { parsed: 0, supported: 0, unsupported: 0, invalid: 0 }
    };
    const pending: FlexRecord[] = [];
    const add = (
      code: BrokerReportDiagnosticCode,
      severity: 'ERROR' | 'WARNING',
      line?: number,
      section: string | null = null,
      fields: string[] = []
    ) => {
      const sorted = [...fields].sort();
      let group = report.diagnostics.find(
        (item) =>
          item.code === code &&
          item.severity === severity &&
          item.section === section &&
          JSON.stringify(item.fields) === JSON.stringify(sorted)
      );
      if (!group) {
        group = { code, severity, section, fields: sorted, lines: [] };
        report.diagnostics.push(group);
      }
      if (line && !group.lines.includes(line)) group.lines.push(line);
      if (
        code === 'STRUCTURE' ||
        code === 'CONFIGURATION' ||
        code === 'MISSING_IDENTITY' ||
        code === 'DUPLICATE_ID'
      )
        report.compatibility = 'INCOMPATIBLE';
      else if (report.compatibility === 'COMPATIBLE')
        report.compatibility = 'PARTIAL';
    };
    add('COVERAGE', 'WARNING');
    // COVERAGE is an unconditional notice, not a profile-structure failure.
    report.compatibility = 'COMPATIBLE';
    if (
      typeof csv !== 'string' ||
      !csv.trim() ||
      Buffer.byteLength(csv, 'utf8') > 2_000_000 ||
      csv.includes('\0') ||
      csv.includes('\uFFFD')
    ) {
      add('CONFIGURATION', 'ERROR');
      return qualifyFlexReport(report, pending);
    }
    const text = csv.replace(/^\uFEFF/, '');
    const records: { cells: string[]; line: number }[] = [];
    let line = 1,
      cursor = 0,
      invalidCsv = false;
    parse<string[]>(text, {
      delimiter: ',',
      skipEmptyLines: false,
      dynamicTyping: false,
      step: (result) => {
        const start = line;
        line += (
          text.slice(cursor, result.meta.cursor).match(/\r\n|\r|\n/g) ?? []
        ).length;
        cursor = result.meta.cursor;
        if (result.errors.length) {
          invalidCsv = true;
          add('STRUCTURE', 'ERROR', start);
        }
        if (result.data.some((cell) => cell.trim()))
          records.push({
            cells: result.data.map((cell) => cell.trim()),
            line: start
          });
      }
    });
    if (invalidCsv) return qualifyFlexReport(report, pending);
    if (
      !records.length ||
      records.length > 5100 ||
      records.some(
        (row) =>
          row.cells.length > 256 || row.cells.some((cell) => cell.length > 1000)
      )
    ) {
      add('CONFIGURATION', 'ERROR');
      return qualifyFlexReport(report, pending);
    }
    const schemas = new Map<string, { raw: string[]; keys: string[] }>();
    for (const record of records) {
      const fields = record.cells.slice(2);
      let [descriptor, section] = record.cells;
      if (section === 'HEADER' || section === 'DATA')
        [descriptor, section] = [section, descriptor];
      if (
        !['HEADER', 'DATA'].includes(descriptor) ||
        !/^[A-Z][A-Z0-9]{2,7}$/.test(section ?? '')
      ) {
        add('CONFIGURATION', 'ERROR', record.line);
        continue;
      }
      if (descriptor === 'HEADER') {
        const keys = fields.map(canonical);
        if (
          !fields.length ||
          keys.some((key) => !key) ||
          new Set(keys).size !== keys.length
        ) {
          add('STRUCTURE', 'ERROR', record.line, section);
          continue;
        }
        schemas.set(section, { raw: fields, keys });
        const existing = report.sections.find(
          (entry) => entry.code === section
        );
        if (existing)
          existing.fields = [...new Set([...existing.fields, ...fields])];
        if (!report.sections.some((entry) => entry.code === section))
          report.sections.push({ code: section, fields, rows: 0 });
        if (!knownSections.has(section) && !instrumentSchema(keys))
          add('UNSUPPORTED', 'WARNING', record.line, section);
        continue;
      }
      const schema = schemas.get(section);
      if (schema?.keys.length !== fields.length) {
        add('STRUCTURE', 'ERROR', record.line, section);
        continue;
      }
      report.sections.find((entry) => entry.code === section)!.rows++;
      pending.push({
        section,
        line: record.line,
        values: Object.fromEntries(
          schema.keys.map((key, i) => [key, fields[i]])
        ),
        raw: Object.fromEntries(schema.raw.map((key, i) => [key, fields[i]]))
      });
    }
    const tradeSchema = schemas.get('TRNT');
    if (!tradeSchema) {
      add('MISSING_SECTIONS', 'ERROR', undefined, 'TRNT');
      report.compatibility = 'INCOMPATIBLE';
    } else {
      const missing = IBKR_TRADE_FIELDS.filter(
        (field) => !tradeSchema.keys.includes(canonical(field))
      );
      if (missing.length)
        add('MISSING_FIELDS', 'WARNING', undefined, 'TRNT', missing);
    }
    report.missingSections = ['TRNT', ...IBKR_COVERAGE_SECTIONS].filter(
      (code) => !schemas.has(code)
    );
    if (report.missingSections.length)
      add(
        'MISSING_SECTIONS',
        'WARNING',
        undefined,
        null,
        report.missingSections
      );
    const accounts = pending.filter((row) => row.section === 'ACCT');
    const accountIds = [
      ...new Set(pending.map((row) => row.values.accountid).filter(Boolean))
    ];
    report.sourceAccounts = accountIds;
    report.accountCurrencies = [
      ...new Set(accounts.map((row) => row.values.currency).filter(Boolean))
    ];
    if (accountIds.length !== 1)
      add('MISSING_IDENTITY', 'ERROR', undefined, 'ACCT');
    const accountCurrency =
      report.accountCurrencies.length === 1
        ? report.accountCurrencies[0]
        : null;
    if (!accountCurrency || !/^[A-Z]{3}$/.test(accountCurrency))
      add('CURRENCY', 'WARNING', undefined, 'ACCT');
    const seen = new Map<string, BrokerReportOperation>();
    for (const record of pending) {
      const { values: v, section } = record;
      // Account and cash-balance records are controls, never financial activities.
      if (
        ['ACCT', 'CRTT', 'STFU', 'CTRN'].includes(section) ||
        instrumentSchema(Object.keys(v))
      )
        continue;
      const op: BrokerReportOperation = {
        broker: 'IBKR',
        sourceFormat: this.format,
        section,
        line: record.line,
        sourceAccount:
          v.accountid || (accountIds.length === 1 ? accountIds[0] : null),
        transactionId: v.transactionid || null,
        tradeId: v.tradeid || null,
        figi: v.figi || null,
        executionExchange: v.exchange || null,
        taxCurrency: null,
        orderId: v.iborderid || null,
        instrumentType: v.assetclass || null,
        isin: v.isin || (v.securityidtype === 'ISIN' ? v.securityid : null),
        conid: v.conid || null,
        cusip: v.cusip || null,
        symbol: v.symbol || null,
        description: v.description || null,
        exchange: v.listingexchange || null,
        accountCurrency,
        instrumentCurrency: null,
        tradeCurrency: section === 'TRNT' ? v.currency || null : null,
        commissionCurrency: v.ibcommissioncurrency || null,
        cashCurrency: ['STFU', 'CTRN'].includes(section)
          ? v.currency || null
          : null,
        operationDate: null,
        sourceTimestamp: v.datetime || null,
        settlementDate: null,
        settlementDateType: null,
        quantity: null,
        signedQuantity: null,
        price: null,
        commission: null,
        tax: null,
        gross: unknownAmount(),
        net: unknownAmount(),
        kind: 'UNSUPPORTED',
        status: 'UNSUPPORTED',
        diagnosticCodes: [],
        sourceValues: record.raw,
        identity: { status: 'UNSUPPORTED', candidates: [], selected: null }
      };
      report.operations.push(op);
      let invalidOperation = false;
      const issue = (
        code: BrokerReportDiagnosticCode,
        severity: 'ERROR' | 'WARNING' = 'ERROR',
        fields: string[] = []
      ) => {
        if (!op.diagnosticCodes.includes(code)) op.diagnosticCodes.push(code);
        add(code, severity, record.line, section, fields);
        if (severity === 'ERROR') {
          invalidOperation = true;
          op.status = 'INVALID';
        }
      };
      if (section !== 'TRNT') {
        if (
          (v.date && !day(v.date)) ||
          (v.datetime && !flexTimestampDay(v.datetime))
        )
          issue('DATE', 'WARNING');
        if (
          (v.quantity && decimal(v.quantity) === null) ||
          (v.amount && decimal(v.amount) === null)
        )
          issue('NUMBER', 'WARNING');
        if (v.currency && !/^[A-Z]{3}$/.test(v.currency))
          issue('CURRENCY', 'WARNING');

        const operationDay = day(v.date || '');
        op.operationDate = Boolean(operationDay)
          ? operationDay!
          : flexTimestampDay(v.datetime || '');
        op.signedQuantity = v.quantity ? decimal(v.quantity) : null;
        op.quantity =
          op.signedQuantity === null
            ? null
            : new Big(op.signedQuantity).abs().toFixed();
        if (v.amount && decimal(v.amount) !== null)
          op.gross = { value: decimal(v.amount), origin: 'SOURCE' };
        issue(section === 'CORP' ? 'LIFECYCLE' : 'UNSUPPORTED', 'WARNING');
        continue;
      }
      op.identity.status = 'INSUFFICIENT';
      op.status = 'SUPPORTED';
      if (!op.symbol) issue('MISSING_FIELDS', 'ERROR', ['Symbol']);
      const readNumber = (field: string, required = true) => {
        if (!v[field]) {
          if (required) issue('MISSING_FIELDS', 'ERROR', [field]);
          return null;
        }
        const value = decimal(v[field]);
        if (value === null) issue('NUMBER', 'ERROR', [field]);
        return value;
      };
      const readDate = (field: string, required = false) => {
        if (!v[field]) {
          if (required) issue('DATE', 'ERROR', [field]);
          return null;
        }
        const value = day(v[field]);
        if (!value) issue('DATE', 'ERROR', [field]);
        return value;
      };
      op.operationDate = readDate('tradedate', true);
      op.settlementDate = readDate(
        v.settledate ? 'settledate' : 'settledatetarget'
      );
      op.settlementDateType = op.settlementDate
        ? v.settledate
          ? 'ACTUAL'
          : 'TARGET'
        : null;

      if (v.datetime && flexTimestampDay(v.datetime) !== op.operationDate)
        issue('DATE', 'ERROR', ['DateTime']);
      op.signedQuantity = readNumber('quantity');
      op.quantity =
        op.signedQuantity === null
          ? null
          : new Big(op.signedQuantity).abs().toFixed();
      op.price = readNumber('tradeprice');
      op.commission = readNumber('ibcommission', false);
      op.tax = readNumber('taxes', false);
      op.taxCurrency = op.tax === null ? null : op.tradeCurrency;
      const multiplier = readNumber('multiplier', false);
      const proceeds = readNumber('proceeds', false),
        net = readNumber('netcash', false);
      if (proceeds !== null) op.gross = { value: proceeds, origin: 'SOURCE' };
      else if (
        op.signedQuantity !== null &&
        op.price !== null &&
        (multiplier === null || new Big(multiplier).eq(1))
      )
        op.gross = {
          value: new Big(op.signedQuantity).mul(op.price).neg().toFixed(),
          origin: 'DERIVED'
        };
      if (net !== null) op.net = { value: net, origin: 'SOURCE' };
      if (!op.tradeCurrency || !/^[A-Z]{3}$/.test(op.tradeCurrency))
        issue('CURRENCY');
      if (
        op.commission !== null &&
        (!op.commissionCurrency || !/^[A-Z]{3}$/.test(op.commissionCurrency))
      )
        issue('CURRENCY', 'WARNING');
      if ((!op.transactionId && !op.tradeId) || !op.sourceAccount)
        issue('MISSING_IDENTITY');
      if (
        (op.isin && !isISIN(op.isin)) ||
        (op.conid && !/^[1-9]\d{0,19}$/.test(op.conid))
      )
        issue('IDENTIFIER');
      if ((op.transactionId || op.tradeId) && op.sourceAccount) {
        const key = JSON.stringify([
          op.sourceAccount,
          op.transactionId ? 'TRANSACTION_ID' : 'TRADE_ID',
          Boolean(op.transactionId) ? op.transactionId : op.tradeId
        ]);
        const previous = seen.get(key);
        if (previous) {
          issue('DUPLICATE_ID');
          previous.status = 'INVALID';
          previous.diagnosticCodes.push('DUPLICATE_ID');
          add('DUPLICATE_ID', 'ERROR', previous.line, section);
        } else seen.set(key, op);
      }

      const notes = (v.notescodes || '').split(/[;,\s]+/).filter(Boolean);
      let unsupported: BrokerReportDiagnosticCode | undefined;
      if (
        v.transactiontype === 'BookTrade' ||
        notes.some((code) =>
          ['A', 'Ex', 'Ep', 'AEx', 'MEx', 'GEA', 'Ca', 'Co'].includes(code)
        )
      )
        unsupported = 'LIFECYCLE';
      else if (
        !['STK', 'ETF'].includes(v.assetclass) ||
        v.transactiontype !== 'ExchTrade' ||
        v.levelofdetail !== 'EXECUTION' ||
        (v.subcategory &&
          !['ETF', 'COMMON', 'STOCK', 'COMMONSTOCK'].includes(
            v.subcategory.toUpperCase()
          )) ||
        notes.some((code) => !['P', 'O', 'C', 'FP'].includes(code))
      )
        unsupported = 'UNSUPPORTED';
      else if (!(
        (v.buysell === 'BUY' && v.opencloseindicator === 'O') ||
        (v.buysell === 'SELL' && v.opencloseindicator === 'C')
      ))
        unsupported = 'POSITION';
      if (unsupported) {
        issue(unsupported, 'WARNING');
        if (!invalidOperation) op.status = 'UNSUPPORTED';
        op.identity.status = 'UNSUPPORTED';
        continue;
      }
      op.kind = v.buysell as 'BUY' | 'SELL';
      if (
        op.signedQuantity !== null &&
        (new Big(op.signedQuantity).eq(0) ||
          (op.kind === 'BUY'
            ? new Big(op.signedQuantity).lt(0)
            : new Big(op.signedQuantity).gt(0)))
      )
        issue('NUMBER', 'ERROR', ['Quantity']);
      if (
        (op.price !== null && !new Big(op.price).gt(0)) ||
        (multiplier !== null && !new Big(multiplier).eq(1))
      )
        issue('NUMBER', 'ERROR', ['TradePrice', 'Multiplier']);
      if (
        (op.commission !== null && new Big(op.commission).gt(0)) ||
        (op.tax !== null && new Big(op.tax).gt(0))
      )
        issue('AMOUNTS');
      const sameCurrency =
        !!op.tradeCurrency && op.tradeCurrency === op.commissionCurrency;
      if (op.commissionCurrency && op.tradeCurrency && !sameCurrency)
        issue('CURRENCY', 'WARNING');
      if (
        op.gross.value !== null &&
        op.signedQuantity !== null &&
        op.price !== null &&
        !new Big(op.gross.value).eq(
          new Big(op.signedQuantity).mul(op.price).neg()
        )
      )
        issue('AMOUNTS');
      if (
        sameCurrency &&
        op.gross.value !== null &&
        op.commission !== null &&
        op.tax !== null
      ) {
        const expected = new Big(op.gross.value)
          .plus(op.commission)
          .plus(op.tax)
          .toFixed();
        if (op.net.value === null)
          op.net = { value: expected, origin: 'DERIVED' };
        else if (!new Big(op.net.value).eq(expected)) issue('AMOUNTS');
      }
    }
    if (!report.operations.some((op) => op.section === 'TRNT'))
      add('MISSING_SECTIONS', 'ERROR', undefined, 'TRNT');
    report.counts = {
      parsed: report.operations.length,
      supported: report.operations.filter((op) => op.status === 'SUPPORTED')
        .length,
      unsupported: report.operations.filter((op) => op.status === 'UNSUPPORTED')
        .length,
      invalid: report.operations.filter((op) => op.status === 'INVALID').length
    };
    return qualifyFlexReport(report, pending);
  }
}

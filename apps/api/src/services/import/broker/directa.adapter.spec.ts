import { ghostfolioBackupFormat } from '@ghostfolio/common/interfaces/broker-import.interface';

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DirectaAdapter, italiana } from './directa.adapter';

const csv = readFileSync(join(__dirname, '__fixtures__/directa.csv'), 'utf8');
describe('Directa adapter', () => {
  const adapter = new DirectaAdapter();
  it('reads BOM, metadata, dates, zero dividend quantity, signed cents and order references', () => {
    const result = adapter.parse(csv);
    expect(adapter.recognizes(csv)).toBe(true);
    expect(result.sourceAccount).toBe('SYNTHETIC');
    expect(result.rows).toHaveLength(10);
    expect(result.rows[1]).toMatchObject({
      line: 6,
      kind: 'BUY',
      quantity: '10',
      amount: '-100',
      operationDate: '2026-01-02',
      valueDate: '2026-01-05',
      orderReference: 'O001'
    });
    expect(result.rows[4]).toMatchObject({
      kind: 'TAX',
      amount: '-2.6',
      orderReference: ''
    });
  });
  it.each(['-1.234,56', '0', '12,345'])(
    'parses an Italian number %s',
    (value) => expect(() => italiana(value)).not.toThrow()
  );
  it.each(['1,234.56', '1.23', '1e3', '1 000', 'NaN', '', ',5', '-'])(
    'rejects malformed number %s',
    (value) => expect(() => italiana(value)).toThrow()
  );
  it('rejects missing, extra and duplicate columns, malformed dates, invalid encoding and oversized input', () => {
    for (const data of [
      csv.replace('Protocollo;', ';'),
      csv.replace('Protocollo;', 'Protocollo;Extra;'),
      csv.replace('02-01-2026', '31-02-2026'),
      csv.replace('Conto : SYNTHETIC', 'Account'),
      csv + '\uFFFD',
      'x'.repeat(2_000_001)
    ])
      expect(() => adapter.parse(data)).toThrow();
  });
  it('requires an explicit recognized format and preserves unknown operation types', () => {
    expect(adapter.recognizes('Date,Type,Symbol')).toBe(false);
    expect(
      adapter.parse(
        csv.replace(';Bollo portafoglio titoli*;', ';Unknown event;')
      ).rows[6].kind
    ).toBe('UNSUPPORTED');
  });
  it('recognizes standard, versioned NG and complete legacy NG backups without guessing from tax', () => {
    expect(ghostfolioBackupFormat({ activities: [{ tax: 3 }] })).toBe(
      'GHOSTFOLIO'
    );
    expect(
      ghostfolioBackupFormat({
        activities: [],
        meta: { distribution: 'GHOSTFOLIO_NG', formatVersion: 1 }
      })
    ).toBe('GHOSTFOLIO_NG');
    expect(
      ghostfolioBackupFormat({
        activities: [],
        accounts: [
          {
            cashManagement: {
              version: 2,
              events: [],
              openingBalance: { date: '2026-01-01', balance: '0' }
            }
          }
        ]
      })
    ).toBe('LEGACY_NG');
    expect(
      ghostfolioBackupFormat({
        activities: [],
        meta: { distribution: 'GHOSTFOLIO_NG', formatVersion: 99 }
      })
    ).toBe('UNKNOWN');
  });
  it('localizes both source-menu entries in every supported locale', () => {
    const workspace = resolve(__dirname, '../../../../../..');
    const project = JSON.parse(
      readFileSync(join(workspace, 'apps/client/project.json'), 'utf8')
    ) as { i18n: { locales: Record<string, { translation: string }> } };
    const catalogPaths = Object.values(project.i18n.locales).map(
      ({ translation }) => resolve(workspace, translation)
    );
    const directory = join(workspace, 'apps/client/src/locales');
    const files = readdirSync(directory)
      .filter((name) => /^messages\..+\.xlf$/.test(name))
      .map((name) => join(directory, name));
    expect(files.sort()).toEqual(catalogPaths.sort());
    for (const file of catalogPaths) {
      const text = readFileSync(file, 'utf8');
      for (const id of [
        'brokerImportGhostfolio',
        'brokerImportDirecta',
        'brokerImportSourceMenu'
      ]) {
        const unit = new RegExp(
          `<trans-unit id="${id}"[\\s\\S]*?</trans-unit>`
        ).exec(text)?.[0];
        expect(unit).toBeDefined();
        expect(unit).toMatch(/<target state="translated">[^<]+<\/target>/);
      }
    }
  });

  it('uses the order reference when Directa omits trade protocols and blocks indistinguishable executions', () => {
    const data = csv.replace(';B001;', ';;').replace(';F001;', ';;');
    const rows = adapter.parse(data).rows;
    expect(rows[1].identitySource).toBe('ORDER_REFERENCE');
    expect(rows[1].protocol).toMatch(/^order:/);
    expect(rows[1].protocol).not.toBe(rows[2].protocol);
    expect(
      adapter.parse(data.replace(';-100;', ';-101;')).rows[1].protocol
    ).toBe(rows[1].protocol);
    const trade = data.split('\n').find((line) => line.includes(';Acquisto;'));
    expect(() => adapter.parse(data + '\n' + trade)).toThrow('ambiguous');
  });
});

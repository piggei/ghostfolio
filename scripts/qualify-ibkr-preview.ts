/** Read public samples from an external checkout. No database or writers. */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { IbkrFlexAdapter } from '../apps/api/src/services/import/broker/ibkr-flex.adapter';

if (!process.argv[2])
  throw Error('Pass an external broker-export-formats checkout.');
for (const name of ['flex.csv', 'trades.csv']) {
  const csv = readFileSync(join(process.argv[2], 'samples/ibkr', name), 'utf8');
  const adapter = new IbkrFlexAdapter();
  const report = adapter.parse(csv);
  const pinned = {
    'flex.csv':
      '1256be47aae2a50a1f0767a6d01ee3757ff2ea750874ad111a95ec66ae5c4ebc',
    'trades.csv':
      '8211f3fc3f1acc6b9cc329aff5164eb13bd00048a1ec8943cfe6abcdf9f21283'
  };
  assert.equal(
    createHash('sha256').update(csv).digest('hex'),
    pinned[name],
    'Use the documented pinned public checkout'
  );
  assert.equal(report.compatibility, 'INCOMPATIBLE');
  assert.equal(report.counts.supported, 0);
  assert.equal(adapter.recognizes(csv), name === 'flex.csv');
  if (name === 'flex.csv') {
    assert.equal(
      report.evidence.filter((row) => row.section === 'STFU').length,
      1
    );
    assert.equal(
      report.operations.some((op) => op.section === 'STFU'),
      false
    );
    assert.equal(
      report.capabilities.find((cap) => cap.name === 'CASH_RECONCILIATION')
        .status,
      'PARTIAL'
    );
  }
  console.log(
    JSON.stringify({
      file: name,
      sha256: createHash('sha256').update(csv).digest('hex'),
      recognized: adapter.recognizes(csv),
      compatibility: report.compatibility,
      sections: report.sections.map(({ code, rows }) => ({ code, rows })),
      counts: report.counts,
      capabilities: report.capabilities,
      evidenceRows: report.evidence?.length,
      cashLinks: report.cashLinks,
      missingSections: report.missingSections,
      diagnosticCodes: [...new Set(report.diagnostics.map(({ code }) => code))]
    })
  );
}

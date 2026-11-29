/** Read public samples from an external checkout. No database or writers. */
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
  console.log(
    JSON.stringify({
      file: name,
      sha256: createHash('sha256').update(csv).digest('hex'),
      recognized: adapter.recognizes(csv),
      compatibility: report.compatibility,
      sections: report.sections.map(({ code, rows }) => ({ code, rows })),
      counts: report.counts,
      missingSections: report.missingSections,
      diagnosticCodes: [...new Set(report.diagnostics.map(({ code }) => code))]
    })
  );
}

import { strict as assert } from 'node:assert';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  auditClientAssets,
  packageClientAssets
} from './package-ng-client-assets.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ng-f02-assets-'));
  const write = (name, data) => {
    const path = join(root, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, data);
  };
  for (const name of ['InterVariable.woff2', 'InterVariable-Italic.woff2'])
    write('source/apps/client/src/assets/fonts/' + name, 'wOF2test');
  write(
    'source/apps/client/src/assets/fonts/inter.css',
    '@font-face{src:url("InterVariable.woff2")}'
  );
  write('source/apps/client/src/assets/.well-known/assetlinks.json', '[]');
  for (const name of ['robots.txt', 'favicon.ico'])
    write('source/apps/client/src/assets/' + name, 'test');
  for (const name of ['LICENSE', 'CHANGELOG.md'])
    write('source/' + name, 'test');
  write(
    'source/node_modules/country-flag-emoji-polyfill/dist/TwemojiCountryFlags.woff2',
    'wOF2test'
  );
  return {
    root,
    write,
    source: join(root, 'source'),
    output: join(root, 'output'),
    cleanup: () => rmSync(root, { recursive: true, force: true })
  };
}

test('packages shared assets and fonts while retaining localized output and Storybook', () => {
  const f = fixture();
  try {
    f.write('output/en/main.js', 'qualified bundle');
    f.write('output/ru/main.js', 'qualified Russian bundle');
    f.write('output/development/storybook/index.html', 'qualified storybook');
    assert.deepEqual(packageClientAssets(f.output, f.source).errors, []);
    assert.equal(
      readFileSync(join(f.output, 'en/main.js'), 'utf8'),
      'qualified bundle'
    );
    assert.equal(
      readFileSync(join(f.output, 'ru/main.js'), 'utf8'),
      'qualified Russian bundle'
    );
    assert.equal(
      readFileSync(join(f.output, 'development/storybook/index.html'), 'utf8'),
      'qualified storybook'
    );
  } finally {
    f.cleanup();
  }
});
test('rejects missing font references and invalid WOFF2 data', () => {
  const f = fixture();
  try {
    packageClientAssets(f.output, f.source);
    f.write(
      'output/assets/fonts/inter.css',
      '@font-face{src:url("missing.woff2")}'
    );
    f.write('output/assets/fonts/InterVariable.woff2', 'invalid');
    const errors = auditClientAssets(f.output).errors;
    assert(errors.some((e) => e.includes('Missing CSS resource')));
    assert(errors.some((e) => e.includes('Invalid WOFF2')));
  } finally {
    f.cleanup();
  }
});
test('refuses source replacement and symlink output paths', () => {
  const f = fixture();
  try {
    assert.throws(
      () => packageClientAssets(f.source, f.source),
      /workspace sources/
    );
    symlinkSync(f.source, join(f.root, 'linked'));
    assert.throws(
      () => packageClientAssets(join(f.root, 'linked', 'nested'), f.source),
      /Symlink output/
    );
  } finally {
    f.cleanup();
  }
});

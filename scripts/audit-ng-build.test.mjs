import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { auditBuild, LOCALES } from './audit-ng-build.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ng-build-test-'));

  t.after(() =>
    rmSync(root, {
      recursive: true,
      force: true
    })
  );

  for (const locale of LOCALES) {
    const directory = join(root, locale);

    mkdirSync(directory);

    const files = {
      'index.html': '<html></html>',
      'main-TEST.js': 'console.log("valid");'
    };

    const hashTable = {};

    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(directory, name), content);

      hashTable[`/${locale}/${name}`] = createHash('sha1')
        .update(content)
        .digest('hex');
    }

    writeFileSync(
      join(directory, 'ngsw.json'),
      JSON.stringify({
        index: `/${locale}/index.html`,
        hashTable
      })
    );
  }

  return root;
}

function updateManifest(root, locale, callback) {
  const path = join(root, locale, 'ngsw.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));

  callback(manifest);

  writeFileSync(path, JSON.stringify(manifest));
}

test('accepts a complete valid localized build', (t) => {
  const root = fixture(t);
  const result = auditBuild(root);

  const { i18n } = JSON.parse(
    readFileSync(
      new URL('../apps/client/project.json', import.meta.url),
      'utf8'
    )
  );

  const expectedLocales = [
    i18n.sourceLocale,
    ...Object.keys(i18n.locales)
  ].sort();

  assert.deepEqual(
    result.reports.map(({ locale }) => locale).sort(),
    expectedLocales
  );
  assert.deepEqual(result.errors, []);

  for (const report of result.reports) {
    assert.equal(report.verified, 2);
    assert.equal(report.bundles, 1);
  }
});

test('rejects a modified bundle', (t) => {
  const root = fixture(t);

  writeFileSync(join(root, 'it', 'main-TEST.js'), 'modified');

  assert.ok(
    auditBuild(root).errors.some((error) => error.includes('Hash mismatch'))
  );
});

test('rejects a missing asset', (t) => {
  const root = fixture(t);

  rmSync(join(root, 'fr', 'main-TEST.js'));

  assert.ok(
    auditBuild(root).errors.some((error) => error.includes('Missing asset'))
  );
});

test('rejects a missing manifest', (t) => {
  const root = fixture(t);

  rmSync(join(root, 'de', 'ngsw.json'));

  assert.ok(
    auditBuild(root).errors.some((error) => error.includes('Missing ngsw.json'))
  );
});

test('rejects a missing locale', (t) => {
  const root = fixture(t);

  rmSync(join(root, 'ja'), { recursive: true });

  assert.ok(auditBuild(root).errors.some((error) => error.startsWith('ja:')));
});

test('rejects a missing Russian locale', (t) => {
  const root = fixture(t);

  rmSync(join(root, 'ru'), { recursive: true });

  assert.ok(auditBuild(root).errors.some((error) => error.startsWith('ru:')));
});

test('rejects a Russian manifest pointing to English assets', (t) => {
  const root = fixture(t);

  updateManifest(root, 'ru', (manifest) => {
    manifest.index = '/en/index.html';
  });

  assert.ok(
    auditBuild(root).errors.some(
      (error) =>
        error.startsWith('ru:') && error.includes('Unexpected manifest index')
    )
  );
});

test('rejects an obsolete placeholder', (t) => {
  const root = fixture(t);

  writeFileSync(join(root, 'en', 'main-TEST.js'), '{BUILD_TIMESTAMP}');

  assert.ok(
    auditBuild(root).errors.some((error) =>
      error.includes('Obsolete placeholder')
    )
  );
});

test('rejects an incorrect localized index', (t) => {
  const root = fixture(t);

  updateManifest(root, 'it', (manifest) => {
    manifest.index = '/en/index.html';
  });

  assert.ok(
    auditBuild(root).errors.some((error) =>
      error.includes('Unexpected manifest index')
    )
  );
});

test('rejects an empty hash table', (t) => {
  const root = fixture(t);

  updateManifest(root, 'es', (manifest) => {
    manifest.hashTable = {};
  });

  assert.ok(
    auditBuild(root).errors.some((error) => error.includes('empty hashTable'))
  );
});

test('rejects asset path traversal', (t) => {
  const root = fixture(t);

  updateManifest(root, 'pt', (manifest) => {
    manifest.hashTable['/../outside.js'] = '0'.repeat(40);
  });

  assert.ok(
    auditBuild(root).errors.some((error) => error.includes('Unsafe asset URL'))
  );
});

test('rejects an unhashed main bundle', (t) => {
  const root = fixture(t);

  updateManifest(root, 'ko', (manifest) => {
    delete manifest.hashTable['/ko/main-TEST.js'];
  });

  assert.ok(
    auditBuild(root).errors.some((error) =>
      error.includes('No hashed main bundle')
    )
  );
});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { prepareBackendPackage } = require('./prepare-backend-package.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-package-test-'));

  t.after(() => {
    fs.rmSync(directory, {
      recursive: true,
      force: true
    });
  });

  fs.mkdirSync(path.join(directory, 'vendor'));

  for (const file of ['cron.tgz', 'cheerio.tgz']) {
    fs.writeFileSync(path.join(directory, 'vendor', file), 'fixture');
  }

  return {
    directory,
    original: {
      dependencies: {
        bull: '4.16.5',
        'cron-parser': 'file:vendor/cron.tgz',
        'cheerio-select': 'file:vendor/cheerio.tgz',
        unrelated: '1.0.0'
      }
    },
    generated: {
      name: 'api',
      main: 'main.js',
      dependencies: {
        bull: '4.16.5'
      },
      overrides: {
        'bull@4.16.5': {
          'cron-parser': '$cron-parser'
        }
      }
    }
  };
}

test('restores both local dependencies', (t) => {
  const f = fixture(t);

  const result = prepareBackendPackage(f.original, f.generated, f.directory);

  assert.deepEqual(result.dependencies, {
    bull: '4.16.5',
    'cheerio-select': 'file:vendor/cheerio.tgz',
    'cron-parser': 'file:vendor/cron.tgz'
  });
});

test('preserves generated manifest and overrides', (t) => {
  const f = fixture(t);
  const before = structuredClone(f.generated);

  const result = prepareBackendPackage(f.original, f.generated, f.directory);

  assert.deepEqual(f.generated, before);
  assert.deepEqual(result.overrides, before.overrides);
  assert.equal(result.main, before.main);
  assert.equal(result.name, before.name);
});

test('does not restore unrelated registry packages', (t) => {
  const f = fixture(t);

  const result = prepareBackendPackage(f.original, f.generated, f.directory);

  assert.equal(result.dependencies.unrelated, undefined);
});

test('is idempotent', (t) => {
  const f = fixture(t);

  const first = prepareBackendPackage(f.original, f.generated, f.directory);

  const second = prepareBackendPackage(f.original, first, f.directory);

  assert.deepEqual(first, second);
});

test('rejects conflicting dependency references', (t) => {
  const f = fixture(t);

  f.generated.dependencies['cron-parser'] = '4.9.0';

  assert.throws(
    () => prepareBackendPackage(f.original, f.generated, f.directory),
    /Conflicting dependency/
  );
});

test('rejects missing vendor archives', (t) => {
  const f = fixture(t);

  fs.unlinkSync(path.join(f.directory, 'vendor', 'cron.tgz'));

  assert.throws(
    () => prepareBackendPackage(f.original, f.generated, f.directory),
    /Missing vendor archive/
  );
});

test('rejects path traversal', (t) => {
  const f = fixture(t);

  f.original.dependencies['cron-parser'] = 'file:vendor/../outside.tgz';

  assert.throws(
    () => prepareBackendPackage(f.original, f.generated, f.directory),
    /Invalid vendor reference/
  );
});

test('rejects symlinks escaping vendor', (t) => {
  const f = fixture(t);

  const archive = path.join(f.directory, 'vendor', 'cron.tgz');

  const outside = path.join(f.directory, 'outside.tgz');

  fs.writeFileSync(outside, 'outside');
  fs.unlinkSync(archive);
  fs.symlinkSync(outside, archive);

  assert.throws(
    () => prepareBackendPackage(f.original, f.generated, f.directory),
    /escapes vendor directory/
  );
});

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { test } from 'node:test';

const workflow = readFileSync(
  '.github/workflows/integration-release.yml',
  'utf8'
);

test('a protected authorization tag on the protected integration head triggers promotion', () => {
  assert.match(
    workflow,
    /^on:\n {2}push:\n {4}tags: \['ng-promote-\*-\*-\*'\]/m
  );
  assert.match(workflow, /github\.event\.created && !github\.event\.deleted/);
  assert.match(workflow, /github\.ref_protected/);
  assert.match(workflow, /ghostfolio-ng-qualification.mjs authorize/);
  assert.equal(
    (workflow.match(/ref: \$\{\{ github.sha \}\}/g) ?? []).length,
    3
  );
  assert.doesNotMatch(
    workflow,
    /\n {4}branches:|\n {2}(workflow_dispatch|workflow_run):/
  );
  assert.match(workflow, /candidate_run_id:/);
  assert.match(workflow, /candidate_attempt:/);
  assert.match(workflow, /group: integration-release/);
});

test('authorization tag cannot trigger upstream Docker CD or another push workflow', () => {
  const name = `ng-promote-51896477948-1-${'a'.repeat(40)}`;
  const trigger = /^ {2}push:\n((?: {4}[^\n]*\n)+)/m;
  for (const file of readdirSync('.github/workflows').filter((name) =>
    name.endsWith('.yml')
  )) {
    if (file === 'integration-release.yml') continue;
    const source = readFileSync(`.github/workflows/${file}`, 'utf8');
    if (!/^ {2}push:/m.test(source)) continue;
    const filters = source.match(trigger)?.[1];
    assert.ok(filters, `Unfiltered push trigger: ${file}`);
    if (file === 'docker-image.yml') {
      const pattern = filters.match(/tags:\n\s+- '([^']+)'/)?.[1];
      assert.equal(pattern, '*.*.*');
      assert.ok(!matchesGlob(name, pattern));
    } else {
      assert.match(filters, /^ {4}branches:/m, file);
      assert.doesNotMatch(filters, /^ {4}tags:/m, file);
    }
  }
  assert.ok(matchesGlob(name, 'ng-promote-*-*-*'));
  assert.ok(!matchesGlob('integration-3.109.0-74', 'ng-promote-*-*-*'));
});

test('promotion consumes qualified artifacts without rebuilding or running candidate code', () => {
  assert.match(workflow, /stage:\n {4}needs: prepare/);
  assert.match(workflow, /release:\n {4}needs: \[prepare, stage\]/);
  assert.match(workflow, /sha-\$\{\{ github.sha \}\}/);
  assert.match(workflow, /ng-build-\$\{\{ matrix.arch \}\}/);
  assert.match(workflow, /name: ng-release/);
  assert.doesNotMatch(
    workflow,
    /build-push-action|smoke-test\.sh|cash-postgres\.yml|npm ci/
  );
  assert.doesNotMatch(workflow, /ref:.*(?:inputs|needs)/);
});

test('qualified manifests and release assets are verified before channel update', () => {
  const ordered = [
    'Verify staged manifests against the selected archives',
    'Validate multi-platform manifest before publication',
    'Prepare GitHub Draft Release',
    'Promote and verify immutable GHCR release tags',
    'Publish verified GitHub Release',
    'Recheck ordering before advancing integration',
    'Advance integration channel after successful release'
  ];
  let previous = -1;
  for (const step of ordered) {
    const position = workflow.indexOf(step);
    assert.ok(position > previous, `Missing or out-of-order step: ${step}`);
    previous = position;
  }
  assert.match(
    workflow,
    /sha256sum -- \*\.tar\.gz docker-compose\.yml ghostfolio\.env\.example > SHA256SUMS/
  );
});

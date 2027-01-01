import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(
  '.github/workflows/ghostfolio-ng-candidate-test.yml',
  'utf8'
);

const forbiddenPrivileges =
  /:\s*write\b|(?:^|[^\w-])secrets\s*(?:\.|\[)|^\s*secrets\s*:|\$\{\{[^}]*\bsecrets\b/im;

test('security guard distinguishes GitHub secrets from Docker Secrets scripts', () => {
  for (const value of [
    'contents: write',
    'packages: write',
    '${{ secrets.TOKEN }}',
    "${{ secrets['TOKEN'] }}",
    '${{ toJSON(secrets) }}',
    '${{ SECRETS.TOKEN }}',
    'secrets: inherit',
    'if: secrets.TOKEN'
  ]) {
    assert.match(value, forbiddenPrivileges);
  }

  for (const value of [
    'contents: read',
    'bash scripts/ghostfolio-ng-oci-secrets.sh',
    'path: ${{ runner.temp }}/ng-oci-secrets/',
    'name: Preserve Docker Secrets results'
  ]) {
    assert.doesNotMatch(value, forbiddenPrivileges);
  }
});

test('candidate push qualifies both native architectures with NG enabled', () => {
  assert.match(
    workflow,
    /on:\n {2}push:\n {4}branches:\n(?: {6}- .+\n)* {6}- 'integration\/ghostfolio-\*-candidate'\n/
  );
  assert.match(workflow, /if: github\.repository == 'piggei\/ghostfolio'/);
  assert.match(workflow, /- arch: amd64\n\s+runner: ubuntu-latest/);
  assert.match(workflow, /- arch: arm64\n\s+runner: ubuntu-24\.04-arm/);
  assert.ok(workflow.includes('runs-on: ${{ matrix.runner }}'));
  assert.ok(workflow.includes('platforms: linux/${{ matrix.arch }}'));
  assert.match(workflow, /build-args: \|\n\s+GHOSTFOLIO_NG=true\n/);
  assert.match(workflow, /load: true/);
  assert.match(workflow, /EXPECT_GHOSTFOLIO_NG: 'true'/);
  assert.match(
    workflow,
    /GHOSTFOLIO_NG_BUILD_NUMBER=\$\{\{ env.BUILD_NUMBER \}\}/
  );
  assert.match(workflow, /org\.opencontainers\.image\.revision/);
  assert.match(workflow, /EXPECT_BUILD_NUMBER:/);
  assert.match(workflow, /ng-qualify-\$\{\{ matrix.arch \}\}/);
  assert.ok(
    workflow.includes('bash scripts/ghostfolio-ng-smoke-test.sh "$IMAGE:$TAG"')
  );
  assert.ok(
    workflow.indexOf('Run Ghostfolio-NG runtime smoke test') <
      workflow.indexOf('Preserve qualified Docker image')
  );
});

test('candidate qualification has no image, Git tag, or release publishing steps', () => {
  assert.match(workflow, /^permissions:\n {2}contents: read\n/m);
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.doesNotMatch(workflow, forbiddenPrivileges);
  assert.match(workflow, /push: false/);
  assert.match(workflow, /uses: actions\/upload-artifact@v4/);
  assert.match(workflow, /retention-days: 14/);
  assert.doesNotMatch(
    workflow,
    /docker\s+(?:push|login)|imagetools\s+create|git\s+(?:push|tag)|gh\s+release|publish-release\.sh|promote-release\.sh/
  );
});

test('candidate requires PostgreSQL qualification before Docker builds', () => {
  assert.match(
    workflow,
    / {2}postgres:\n {4}needs: prepare\n {4}uses: \.\/\.github\/workflows\/cash-postgres\.yml\n/
  );

  assert.match(
    workflow,
    / {2}build:\n {4}name: .+\n {4}needs: \[prepare, verify, postgres\]\n/
  );

  const postgres = readFileSync('.github/workflows/cash-postgres.yml', 'utf8');

  assert.match(postgres, /workflow_call:/);
  assert.match(postgres, /^permissions:\n {2}contents: read\n/m);
  assert.match(postgres, /timezone: \[UTC, Europe\/Rome\]/);
  assert.match(postgres, /assertUserSettingsReport/);
  assert.match(postgres, /Qualify mandatory financial suites/);
  assert.doesNotMatch(postgres, forbiddenPrivileges);
  assert.doesNotMatch(
    postgres,
    /docker\s+(?:push|login)|imagetools\s+create|git\s+(?:push|tag)|gh\s+release/
  );
});

test('NG qualification enables dedicated workspace and PostgreSQL environments', () => {
  const postgres = readFileSync('.github/workflows/cash-postgres.yml', 'utf8');

  assert.match(workflow, /name: ng-qualify-workspace/);
  assert.match(workflow, /with:\n\s+ng_qualification: true/);
  assert.match(
    postgres,
    /ng_qualification:[\s\S]*?type: boolean\n\s+default: false/
  );
  assert.ok(postgres.includes('inputs.ng_qualification &&'));
  assert.ok(postgres.includes('ng-qualify-postgres-{0}'));
  assert.ok(postgres.includes("|| ''"));

  const concurrency = readFileSync(
    '.github/workflows/ng-user-settings-concurrency.yml',
    'utf8'
  );

  assert.doesNotMatch(concurrency, /ng_qualification: true/);
});

test('localization qualification gates workspace and native image export', () => {
  const catalogs = workflow.indexOf('name: Qualify localization catalogs');
  const workspace = workflow.indexOf('name: Qualify workspace');
  const image = workflow.indexOf(
    'name: Build Ghostfolio-NG architecture image'
  );
  const artifacts = workflow.indexOf('name: Audit localized Docker artifacts');
  const smoke = workflow.indexOf('name: Run Ghostfolio-NG runtime smoke test');
  const exported = workflow.indexOf('name: Export qualified Docker image');

  assert.ok(catalogs >= 0 && catalogs < workspace);
  assert.ok(
    image >= 0 && image < artifacts && artifacts < smoke && smoke < exported
  );
  const catalogGate = workflow.slice(catalogs, workspace);
  for (const command of [
    'python3 scripts/audit-ng-localization.py',
    "python3 -m unittest discover -s scripts -p 'test_ng_localization.py'",
    'python3 scripts/test-ibkr-preview-i18n.py',
    'scripts/audit-ng-build.test.mjs',
    'scripts/package-ng-client-assets.test.mjs'
  ]) {
    assert.ok(catalogGate.includes(command), command);
  }
  const imageGate = workflow.slice(artifacts, smoke);
  for (const command of [
    'set -euo pipefail',
    'docker create "$IMAGE:$TAG"',
    'docker cp "$container_id:/ghostfolio/apps/client"',
    'docker cp "$container_id:/ghostfolio/apps/api/assets/locales"',
    'node scripts/audit-ng-build.mjs "$audit_dir/client"',
    'node scripts/package-ng-client-assets.mjs "$audit_dir/client" --audit-only',
    'diff -r apps/client/src/locales "$audit_dir/locales"',
    'trap cleanup EXIT'
  ]) {
    assert.ok(imageGate.includes(command), command);
  }
  assert.doesNotMatch(
    catalogGate + imageGate,
    /continue-on-error|if: always\(\)/
  );
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('scripts/ghostfolio-ng-check-integration-order.sh');
const currentTag = 'integration-3.94.0-105';
const sha = 'a'.repeat(40);
const candidate = 'integration/ghostfolio-3.94-candidate';
const authTag = `ng-promote-9001-2-${sha}`;

function runScenario({
  tags = [],
  integrationHead = sha,
  candidateHead = sha,
  authHead = sha,
  authName = authTag,
  runAttempt = '2',
  protectedBranch = 'true',
  comparison = 'ahead',
  apiFailure = '',
  tag = currentTag,
  branch = candidate
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ghostfolio-ng-order-'));
  const mock = join(directory, 'gh');
  const log = join(directory, 'gh.log');

  writeFileSync(
    mock,
    `#!/usr/bin/env bash
set -euo pipefail

printf '%s\\n' "$*" >> "$MOCK_GH_LOG"

case "$*" in
  *"releases?per_page="*)
    if [[ "$MOCK_API_FAILURE" == "releases" ]]; then
      echo "HTTP 500: simulated releases API failure" >&2
      exit 1
    fi
    printf '%s\\n' "$MOCK_RELEASE_TAGS"
    ;;
  *"git/ref/tags/ng-promote-"*)
    jq -n '{object:{type:"commit",sha:env.MOCK_AUTH_HEAD}}'
    ;;
  *"branches/integration%2Fghostfolio-all-pr"*)
    jq -n '{protected:(env.MOCK_PROTECTED_BRANCH|fromjson),commit:{sha:env.MOCK_INTEGRATION_HEAD}}'
    ;;
  *"actions/runs/9001"*)
    jq -n '{run_attempt:(env.MOCK_RUN_ATTEMPT|tonumber),head_sha:env.MOCK_AUTH_HEAD,
      status:"completed",conclusion:"success"}'
    ;;
  *"git/ref/heads/integration/ghostfolio-"*"-candidate"*)
    printf '%s\\n' "$MOCK_CANDIDATE_HEAD"
    ;;
  *"compare/"*)
    printf '%s\\n' "$MOCK_COMPARISON"
    ;;
  *)
    echo "Unexpected GitHub API request: $*" >&2
    exit 99
    ;;
esac
`,
    { mode: 0o755 }
  );

  const result = spawnSync(
    'bash',
    [script, 'piggei/ghostfolio', tag, sha, branch],
    {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        MOCK_GH_LOG: log,
        MOCK_API_FAILURE: apiFailure,
        MOCK_RELEASE_TAGS: tags.join('\n'),
        GITHUB_REF_NAME: authName,
        MOCK_AUTH_HEAD: authHead,
        MOCK_RUN_ATTEMPT: runAttempt,
        MOCK_PROTECTED_BRANCH: protectedBranch,
        MOCK_INTEGRATION_HEAD: integrationHead,
        MOCK_CANDIDATE_HEAD: candidateHead,
        MOCK_COMPARISON: comparison
      }
    }
  );

  let commands = [];

  try {
    commands = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    // Invalid arguments must not invoke GitHub CLI.
  }

  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;

  rmSync(directory, { recursive: true, force: true });

  return {
    status: result.status,
    output,
    commands
  };
}

test('allows the first integration release', () => {
  const result = runScenario();

  assert.equal(result.status, 0);
  assert.match(result.output, /ordering verified/);
  assert.equal(result.commands.length, 5);
});

test('queries all published releases regardless of prerelease status', () => {
  const result = runScenario();

  assert.equal(result.status, 0);

  const releaseQuery = result.commands.find((command) =>
    command.includes('releases?per_page=')
  );

  assert.ok(releaseQuery, 'Expected GitHub releases API request');
  assert.match(releaseQuery, /\.draft == false/);
  assert.doesNotMatch(releaseQuery, /\.prerelease/);
});

test('allows a release newer than all published releases', () => {
  const result = runScenario({
    tags: ['integration-3.93.0-90', 'integration-3.94.0-104']
  });

  assert.equal(result.status, 0);
});

test('allows recovery of the same published release', () => {
  const result = runScenario({
    tags: ['integration-3.94.0-105']
  });

  assert.equal(result.status, 0);
});

test('recognizes legacy attempt-suffixed release tags', () => {
  const result = runScenario({
    tags: ['integration-3.94.0-105.2']
  });

  assert.equal(result.status, 0);
});

test('skips integration update when a newer release exists', () => {
  const result = runScenario({
    tags: ['integration-3.94.0-106']
  });

  assert.equal(result.status, 10);
  assert.match(result.output, /newer integration release/);
});

test('skips update when a newer legacy release exists', () => {
  const result = runScenario({
    tags: ['integration-3.94.0-106.3']
  });

  assert.equal(result.status, 10);
});

test('fails closed when GitHub releases API is unavailable', () => {
  const result = runScenario({
    apiFailure: 'releases'
  });

  assert.equal(result.status, 1);
  assert.match(result.output, /Cannot retrieve published GitHub releases/);
});

test('rejects conflicting tags with the same run number', () => {
  const result = runScenario({
    tags: ['integration-3.95.0-105']
  });

  assert.equal(result.status, 1);
  assert.match(result.output, /Conflicting release tags/);
});

test('rejects an invalid current release tag before API access', () => {
  const result = runScenario({
    tag: 'integration-invalid'
  });

  assert.equal(result.status, 2);
  assert.match(result.output, /Invalid integration release context/);
  assert.equal(result.commands.length, 0);
});

test('blocks a stale integration checkout before reading published releases', () => {
  const result = runScenario({ integrationHead: 'b'.repeat(40) });
  assert.equal(result.status, 10);
  assert.match(result.output, /Protected integration branch no longer points/);
  assert.equal(result.commands.length, 2);
});

test('blocks a replaced candidate', () => {
  const result = runScenario({ candidateHead: 'b'.repeat(40) });
  assert.equal(result.status, 10);
  assert.match(result.output, /candidate no longer points/);
});

test('rejects a candidate that does not descend from the latest release', () => {
  const result = runScenario({
    tags: ['integration-3.94.0-104'],
    comparison: 'diverged'
  });
  assert.equal(result.status, 10);
  assert.match(result.output, /descend from the latest published release/);
});

test('rejects an invalid candidate branch before API access', () => {
  const result = runScenario({ branch: 'feat/some-branch' });
  assert.equal(result.status, 2);
  assert.equal(result.commands.length, 0);
});

test('blocks a moved authorization tag, an unprotected integration branch or a superseded attempt', () => {
  for (const [options, error] of [
    [{ authHead: 'b'.repeat(40) }, /Authorization tag no longer points/],
    [{ protectedBranch: 'false' }, /Protected integration branch/],
    [{ runAttempt: '3' }, /no longer the latest successful attempt/]
  ]) {
    const result = runScenario(options);
    assert.equal(result.status, 10, result.output);
    assert.match(result.output, error);
  }
});

test('ignores authorization refs when comparing legacy and new release build numbers', () => {
  const result = runScenario({
    tag: 'integration-3.109.0-74',
    tags: ['integration-3.109.0-56', `ng-promote-9999999999-10-${sha}`]
  });
  assert.equal(result.status, 0, result.output);
  assert.ok(
    result.commands.some((command) =>
      command.includes('compare/integration-3.109.0-56')
    )
  );
});

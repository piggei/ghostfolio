import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  eventRequest,
  releaseIdentity,
  runIdentity,
  resolveRelease,
  loadContract,
  DEFAULT_BRANCH,
  HA_REVISION,
  NG_WORKFLOW,
  NG_WORKFLOW_NAME,
  REPOSITORY,
  SOURCE_REPOSITORY
} from './ghostfolio-ng-ha-orchestrator.mjs';

const sha = '5389bc2e00e3063e56233c6c5d4d797a5a875362';
const authorizationTag = `ng-promote-52031921463-1-${sha}`;
const integrationTag = 'integration-3.109.0-77';

const context = {
  repository: REPOSITORY,
  ref: `refs/heads/${DEFAULT_BRANCH}`,
  sha: 'a'.repeat(40)
};

function runFixture() {
  return {
    id: 52042952480,
    run_attempt: 1,
    run_number: 57,
    workflow_id: 401082200,
    repository: {
      full_name: REPOSITORY,
      id: 1417521635
    },
    head_repository: {
      full_name: REPOSITORY,
      id: 1417521635
    },
    head_sha: sha,
    head_branch: authorizationTag,
    path: NG_WORKFLOW,
    name: NG_WORKFLOW_NAME,
    status: 'completed',
    conclusion: 'success',
    event: 'push'
  };
}

function eventFixture() {
  return {
    action: 'completed',
    repository: {
      full_name: REPOSITORY,
      default_branch: DEFAULT_BRANCH
    },
    workflow: {
      id: 401082200,
      path: NG_WORKFLOW,
      name: NG_WORKFLOW_NAME
    },
    workflow_run: runFixture()
  };
}

function releaseFixture() {
  return {
    tag_name: integrationTag,
    target_commitish: sha,
    draft: false,
    prerelease: false,
    published_at: '2026-12-27T00:00:00Z',
    body: [
      `- Source commit: [${sha.slice(0, 9)}](https://github.com/${REPOSITORY}/commit/${sha})`,
      `- Docker image: \`ghcr.io/${SOURCE_REPOSITORY}:${integrationTag}\``,
      `- Immutable commit tag: \`ghcr.io/${SOURCE_REPOSITORY}:sha-${sha}\``,
      '- Supported architectures: Linux AMD64 and ARM64'
    ].join('\n')
  };
}

test('accepts completed authorized promotion event', () => {
  const request = eventRequest(eventFixture(), 'workflow_run', context);

  assert.equal(request.id, 52042952480);
  assert.equal(request.number, 57);
  assert.equal(request.authorizationTag, authorizationTag);
  assert.equal(request.recovery, false);
});

test('accepts manual recovery using only promotion run ID', () => {
  const request = eventRequest(
    {
      repository: {
        full_name: REPOSITORY,
        default_branch: DEFAULT_BRANCH
      },
      inputs: {
        ng_run_id: '52042952480'
      }
    },
    'workflow_dispatch',
    context
  );

  assert.deepEqual(request, {
    id: 52042952480,
    recovery: true
  });
});

for (const [label, change] of [
  [
    'foreign promotion SHA',
    {
      head_sha: 'b'.repeat(40)
    }
  ],
  [
    'invalid candidate ID',
    {
      head_branch: `ng-promote-0-1-${sha}`
    }
  ],
  [
    'invalid candidate attempt',
    {
      head_branch: `ng-promote-52031921463-0-${sha}`
    }
  ],
  [
    'unrelated tag',
    {
      head_branch: 'integration-3.109.0-77'
    }
  ],
  [
    'manual promotion event',
    {
      event: 'workflow_dispatch'
    }
  ],
  [
    'failed promotion',
    {
      conclusion: 'failure'
    }
  ],
  [
    'incomplete promotion',
    {
      status: 'in_progress'
    }
  ]
]) {
  test(`rejects ${label}`, () => {
    assert.throws(() =>
      runIdentity({
        ...runFixture(),
        ...change
      })
    );
  });
}

test('validates release 77 independently of promotion run number 57', () => {
  const run = runIdentity(runFixture());

  const result = releaseIdentity('3.109.0', run, releaseFixture(), 77);

  assert.equal(result.integration_tag, integrationTag);
  assert.equal(result.source_commit, sha);
  assert.equal(result.addon_source_revision, HA_REVISION);
});

test('rejects promotion run number as release build number', () => {
  assert.throws(() =>
    releaseIdentity('3.109.0', runIdentity(runFixture()), releaseFixture(), 57)
  );
});

test('rejects a conflicting release target', () => {
  assert.throws(() =>
    releaseIdentity(
      '3.109.0',
      runIdentity(runFixture()),
      {
        ...releaseFixture(),
        target_commitish: 'b'.repeat(40)
      },
      77
    )
  );
});

const directory = process.env.HA_CONTRACT_DIR;
assert.ok(directory);

const { contract } = await loadContract(directory, async () => {
  throw new Error('Network forbidden in tests');
});

function resolverFixture() {
  const run = runFixture();
  const release = releaseFixture();
  const registryState = contract.createRegistry('3.109.0');
  const current = contract.currentManifest(registryState);
  const digest = `sha256:${'c'.repeat(64)}`;
  const calls = [];

  const github = {
    async api(path) {
      calls.push(path);

      if (path === 'actions/workflows/integration-release.yml') {
        return {
          id: run.workflow_id,
          path: NG_WORKFLOW,
          name: NG_WORKFLOW_NAME
        };
      }

      if (path === `actions/runs/${run.id}`) {
        return structuredClone(run);
      }

      if (path === `releases/tags/${integrationTag}`) {
        return structuredClone(release);
      }

      throw new Error(`Unexpected API request: ${path}`);
    },

    async verifyPromotionRun(id, expected) {
      assert.equal(id, run.id);
      assert.equal(expected.commit, sha);
      assert.equal(expected.attempt, 1);

      calls.push('verifyPromotionRun');

      return {
        authorizationTag,
        number: 57,
        buildNumber: 77
      };
    },

    async file(path, revision) {
      assert.equal(path, 'package.json');
      assert.equal(revision, sha);

      return JSON.stringify({ version: '3.109.0' });
    },

    async resolveTag(tag) {
      assert.equal(tag, integrationTag);
      return sha;
    },

    async verifySource(identity) {
      assert.equal(identity.integration_tag, integrationTag);
      assert.equal(identity.source_commit, sha);

      calls.push('verifySource');
    },

    async snapshot() {
      return {
        head: HA_REVISION,
        files: {
          'home-assistant-addon/releases/registry.json':
            JSON.stringify(registryState),
          'home-assistant-addon/release.json': JSON.stringify(current),
          'home-assistant-addon/config.yaml': `version: "${current.addon_version}"\n`
        }
      };
    },

    async verifyAddonRevision(revision, head) {
      assert.equal(revision, HA_REVISION);
      assert.equal(head, HA_REVISION);
    }
  };

  const registry = {
    async manifest(repository, tag) {
      assert.equal(repository, SOURCE_REPOSITORY);
      assert.equal(tag, integrationTag);

      return { digest };
    },

    async source(identity) {
      assert.equal(
        identity.source_image,
        `ghcr.io/${SOURCE_REPOSITORY}@${digest}`
      );
    }
  };

  return {
    github,
    registry,
    contract,
    calls,
    run
  };
}

test('orchestrator resolves build 77 from automatic promotion event', async () => {
  const fixture = resolverFixture();

  const result = await resolveRelease({
    ...fixture,
    event: eventFixture(),
    eventName: 'workflow_run',
    context
  });

  assert.equal(result.integration_tag, integrationTag);
  assert.equal(result.ng_run_id, '52042952480');
  assert.equal(result.should_publish, 'true');
  assert.equal(result.resolution, 'new_release');

  assert.ok(fixture.calls.includes('verifyPromotionRun'));
  assert.ok(fixture.calls.includes('verifySource'));
});

test('orchestrator resolves build 77 through manual recovery', async () => {
  const fixture = resolverFixture();

  const result = await resolveRelease({
    ...fixture,
    event: {
      repository: {
        full_name: REPOSITORY,
        default_branch: DEFAULT_BRANCH
      },
      inputs: {
        ng_run_id: '52042952480'
      }
    },
    eventName: 'workflow_dispatch',
    context
  });

  assert.equal(result.integration_tag, integrationTag);
  assert.equal(result.should_publish, 'true');
});

test('orchestrator rejects inconsistent shared provenance', async () => {
  const fixture = resolverFixture();

  fixture.github.verifyPromotionRun = async () => ({
    authorizationTag: `ng-promote-1-1-${sha}`,
    number: 57,
    buildNumber: 77
  });

  await assert.rejects(() =>
    resolveRelease({
      ...fixture,
      event: eventFixture(),
      eventName: 'workflow_run',
      context
    })
  );
});

test('orchestrator rejects failed shared provenance verification', async () => {
  const fixture = resolverFixture();

  fixture.github.verifyPromotionRun = async () => {
    throw new Error('Invalid candidate qualification');
  };

  await assert.rejects(
    () =>
      resolveRelease({
        ...fixture,
        event: eventFixture(),
        eventName: 'workflow_run',
        context
      }),
    /Invalid candidate qualification/
  );

  assert.ok(!fixture.calls.includes('verifySource'));
});

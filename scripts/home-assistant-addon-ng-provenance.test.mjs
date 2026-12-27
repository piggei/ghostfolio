import assert from 'node:assert/strict';
import test from 'node:test';

import { GitHub } from './home-assistant-addon-github.mjs';

import {
  parsePromotionRef,
  promotionRunIdentity,
  candidateRunIdentity,
  verifyAuthorizationTag,
  integrationTag,
  verifyCandidateJobs,
  verifyPromotionJobs,
  verifyLegacyJobs,
  resolveNgProvenance
} from './home-assistant-addon-ng-provenance.mjs';

const repository = {
  id: 1417521635,
  full_name: 'piggei/ghostfolio'
};

const sha = '5389bc2e00e3063e56233c6c5d4d797a5a875362';
const otherSha = 'a'.repeat(40);

const promotionTag = `ng-promote-52031921463-1-${sha}`;

function promotionRun() {
  return {
    id: 52042952480,
    run_attempt: 1,
    run_number: 57,
    head_sha: sha,
    head_branch: promotionTag,
    repository: { ...repository },
    head_repository: { ...repository },
    workflow_id: 401082200,
    path: '.github/workflows/integration-release.yml',
    name: 'Publish integration Docker release',
    event: 'push',
    status: 'completed',
    conclusion: 'success'
  };
}

function candidateRun() {
  return {
    ...promotionRun(),
    id: 52031921463,
    run_number: 21,
    head_branch: 'integration/ghostfolio-3.109.0.1-candidate',
    workflow_id: 403810389,
    path: '.github/workflows/ghostfolio-ng-candidate-test.yml',
    name: 'Test Ghostfolio-NG Docker candidate'
  };
}

function legacyRun() {
  return {
    ...promotionRun(),
    id: 51897718746,
    run_number: 56,
    head_branch: 'integration/ghostfolio-all-pr',
    head_sha: 'af38acad68378c0d25e206b03064b9fc3b9b2895'
  };
}

function authorization() {
  return {
    ref: `refs/tags/${promotionTag}`,
    object: {
      type: 'commit',
      sha
    }
  };
}

function job(run, name, steps = []) {
  return {
    name,
    run_id: run.id,
    run_attempt: run.run_attempt,
    head_sha: run.head_sha,
    status: 'completed',
    conclusion: 'success',
    steps: steps.map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success'
    }))
  };
}

function candidateJobs() {
  const run = candidateRun();

  return [
    job(run, 'prepare', ['Allocate release identity']),
    job(run, 'verify', ['Qualify workspace']),
    ...['UTC', 'Europe/Rome'].map((zone) =>
      job(run, `postgres / cash-postgres (${zone})`, [
        'Qualify mandatory financial suites',
        'Qualify concurrent user settings requests',
        'Preserve PostgreSQL evidence'
      ])
    ),
    ...['amd64', 'arm64'].map((arch) =>
      job(run, `build (${arch})`, [
        'Build Ghostfolio-NG architecture image',
        'Run Ghostfolio-NG runtime smoke test',
        'Export qualified Docker image',
        'Preserve qualified Docker image'
      ])
    )
  ];
}

function promotionJobs() {
  const run = promotionRun();

  return [
    job(run, 'prepare', [
      'Require an authorized promotion tag on the protected integration head',
      'Verify candidate run, jobs and PostgreSQL evidence',
      'Reject stale release requests'
    ]),
    ...['amd64', 'arm64'].map((arch) =>
      job(run, `Stage qualified image (${arch})`, [
        'Recheck release authorization and ordering',
        'Stage verified archive without running the image'
      ])
    ),
    job(run, 'release', [
      'Recheck release authorization',
      'Verify staged manifests against the selected archives',
      'Validate multi-platform manifest before publication',
      'Verify temporary multi-platform candidate',
      'Promote and verify immutable GHCR release tags',
      'Publish verified GitHub Release',
      'Advance integration channel after successful release'
    ])
  ];
}

function promotionIdentity() {
  return promotionRunIdentity(promotionRun());
}

function candidateIdentity() {
  return candidateRunIdentity(candidateRun(), promotionIdentity());
}

function fixture({ legacy = false } = {}) {
  const run = legacy ? legacyRun() : promotionRun();
  const endpoint = `actions/runs/${run.id}`;
  const attempt = `${endpoint}/attempts/1`;

  const responses = new Map([
    [
      'actions/workflows/integration-release.yml',
      {
        id: 401082200,
        path: '.github/workflows/integration-release.yml',
        name: 'Publish integration Docker release'
      }
    ],
    [endpoint, run],
    [attempt, run],
    [
      `${attempt}/jobs?per_page=100&page=1`,
      {
        jobs: legacy ? [job(run, 'release')] : promotionJobs()
      }
    ]
  ]);

  if (!legacy) {
    responses.set('actions/workflows/ghostfolio-ng-candidate-test.yml', {
      id: 403810389,
      path: '.github/workflows/ghostfolio-ng-candidate-test.yml'
    });

    responses.set(`git/ref/tags/${promotionTag}`, authorization());

    responses.set('actions/runs/52031921463/attempts/1', candidateRun());

    responses.set(
      'actions/runs/52031921463/attempts/1/jobs?per_page=100&page=1',
      { jobs: candidateJobs() }
    );
  }

  const calls = [];

  const github = {
    async api(path) {
      calls.push(path);

      assert.ok(responses.has(path), `Unexpected API request: ${path}`);

      const response = responses.get(path);

      return structuredClone(
        typeof response === 'function' ? response() : response
      );
    },

    async file(path, revision) {
      assert.equal(path, 'package.json');
      assert.equal(revision, run.head_sha);

      return JSON.stringify({ version: '3.109.0' });
    }
  };

  return { github, responses, calls, run };
}

test('parses immutable promotion authorization', () => {
  assert.deepEqual(parsePromotionRef(promotionTag), {
    candidateRunId: 52031921463,
    candidateAttempt: 1,
    commit: sha
  });
});

for (const value of [
  '',
  'integration/ghostfolio-all-pr',
  `ng-promote-0-1-${sha}`,
  `ng-promote-01-1-${sha}`,
  `ng-promote-1-0-${sha}`,
  `ng-promote-9007199254740992-1-${sha}`,
  `${promotionTag}-extra`,
  `${promotionTag}\n`
]) {
  test(`rejects invalid promotion ref ${JSON.stringify(value)}`, () => {
    assert.throws(() => parsePromotionRef(value));
  });
}

test('resolves promotion identity independently of build number', () => {
  const result = promotionIdentity();

  assert.equal(result.mode, 'promotion');
  assert.equal(result.number, 57);
  assert.equal(result.candidateRunId, 52031921463);
  assert.equal(result.candidateAttempt, 1);
});

test('derives build 77 from candidate run 21', () => {
  assert.equal(candidateIdentity().buildNumber, 77);
});

test('preserves legacy build 56', () => {
  const result = promotionRunIdentity(legacyRun());

  assert.equal(result.mode, 'legacy');
  assert.equal(result.buildNumber, 56);
});

test('preserves legacy manual recovery event', () => {
  const run = legacyRun();

  run.event = 'workflow_dispatch';

  assert.equal(promotionRunIdentity(run).mode, 'legacy');
});

test('rejects legacy run beyond numbering boundary', () => {
  const run = legacyRun();

  run.run_number = 57;

  assert.throws(() => promotionRunIdentity(run));
});

for (const [label, change] of [
  ['failed promotion', { conclusion: 'failure' }],
  ['incomplete promotion', { status: 'in_progress' }],
  [
    'foreign repository',
    {
      repository: { ...repository, id: 1 }
    }
  ],
  [
    'foreign head repository',
    {
      head_repository: { ...repository, id: 1 }
    }
  ],
  ['wrong workflow', { workflow_id: 1 }],
  ['wrong workflow path', { path: 'unexpected.yml' }],
  ['wrong workflow name', { name: 'Unexpected' }],
  ['wrong source SHA', { head_sha: otherSha }],
  ['wrong event', { event: 'pull_request' }],
  ['invalid promotion attempt', { run_attempt: 0 }]
]) {
  test(`rejects ${label}`, () => {
    assert.throws(() =>
      promotionRunIdentity({
        ...promotionRun(),
        ...change
      })
    );
  });
}

for (const [label, change] of [
  ['wrong candidate ID', { id: 1 }],
  ['wrong candidate attempt', { run_attempt: 2 }],
  ['wrong candidate SHA', { head_sha: otherSha }],
  ['wrong candidate workflow', { workflow_id: 1 }],
  ['wrong candidate path', { path: 'unexpected.yml' }],
  ['wrong candidate branch', { head_branch: 'main' }],
  ['wrong candidate event', { event: 'workflow_dispatch' }],
  ['failed candidate', { conclusion: 'failure' }],
  ['incomplete candidate', { status: 'in_progress' }],
  [
    'candidate build overflow',
    {
      run_number: Number.MAX_SAFE_INTEGER
    }
  ]
]) {
  test(`rejects ${label}`, () => {
    assert.throws(() =>
      candidateRunIdentity(
        { ...candidateRun(), ...change },
        promotionIdentity()
      )
    );
  });
}

test('accepts exact lightweight authorization tag', () => {
  verifyAuthorizationTag(authorization(), promotionIdentity());
});

test('rejects authorization tag pointing to another SHA', () => {
  const tag = authorization();

  tag.object.sha = otherSha;

  assert.throws(() => verifyAuthorizationTag(tag, promotionIdentity()));
});

test('rejects annotated authorization tag', () => {
  const tag = authorization();

  tag.object.type = 'tag';

  assert.throws(() => verifyAuthorizationTag(tag, promotionIdentity()));
});

test('constructs exact build 77 integration tag', () => {
  assert.equal(integrationTag('3.109.0', 77), 'integration-3.109.0-77');
});

test('rejects invalid release version and build', () => {
  assert.throws(() => integrationTag('3.109', 77));
  assert.throws(() => integrationTag('3.109.0', 0));
  assert.throws(() => integrationTag('3.109.0-beta', 77));
});

test('accepts complete candidate job evidence', () => {
  verifyCandidateJobs(candidateJobs(), candidateIdentity());
});

test('accepts complete promotion job evidence', () => {
  verifyPromotionJobs(promotionJobs(), promotionIdentity());
});

for (const [label, mutate] of [
  ['missing job', (jobs) => jobs.pop()],
  [
    'duplicate job',
    (jobs) => {
      jobs[1] = structuredClone(jobs[0]);
    }
  ],
  [
    'failed job',
    (jobs) => {
      jobs[0].conclusion = 'failure';
    }
  ],
  [
    'wrong attempt',
    (jobs) => {
      jobs[0].run_attempt = 2;
    }
  ],
  [
    'wrong SHA',
    (jobs) => {
      jobs[0].head_sha = otherSha;
    }
  ],
  [
    'wrong run ID',
    (jobs) => {
      jobs[0].run_id = 1;
    }
  ],
  [
    'missing step',
    (jobs) => {
      jobs[0].steps.pop();
    }
  ],
  [
    'duplicate step',
    (jobs) => {
      jobs[0].steps.push(structuredClone(jobs[0].steps[0]));
    }
  ],
  [
    'skipped step',
    (jobs) => {
      jobs[0].steps[0].conclusion = 'skipped';
    }
  ]
]) {
  for (const [kind, createJobs, verify, identity] of [
    ['candidate', candidateJobs, verifyCandidateJobs, candidateIdentity],
    ['promotion', promotionJobs, verifyPromotionJobs, promotionIdentity]
  ]) {
    test(`rejects ${kind} evidence with ${label}`, () => {
      const jobs = createJobs();

      mutate(jobs);

      assert.throws(() => verify(jobs, identity()));
    });
  }
}

test('preserves legacy release job validation', () => {
  const run = legacyRun();

  verifyLegacyJobs([job(run, 'release')], promotionRunIdentity(run));
});

test('rejects ambiguous legacy release jobs', () => {
  const run = legacyRun();

  assert.throws(() =>
    verifyLegacyJobs(
      [job(run, 'release'), job(run, 'release')],
      promotionRunIdentity(run)
    )
  );
});

test('resolves full build 77 provenance', async () => {
  const { github, calls } = fixture();

  const result = await resolveNgProvenance(github, 52042952480, {
    commit: sha,
    attempt: 1,
    integrationTag: 'integration-3.109.0-77'
  });

  assert.equal(result.buildNumber, 77);
  assert.equal(result.candidate.id, 52031921463);

  assert.equal(calls.length, 11);

  assert.ok(
    calls.every(
      (path) => !path.includes('/artifacts') && !path.includes('git/ref/heads/')
    )
  );
});

test('resolves full legacy build 56 provenance', async () => {
  const { github, run } = fixture({ legacy: true });

  const result = await resolveNgProvenance(github, run.id, {
    commit: run.head_sha,
    integrationTag: 'integration-3.109.0-56'
  });

  assert.equal(result.mode, 'legacy');
  assert.equal(result.buildNumber, 56);
  assert.equal(result.candidate, undefined);
});

test('rejects publication run number as build number', async () => {
  const { github } = fixture();

  await assert.rejects(() =>
    resolveNgProvenance(github, 52042952480, {
      integrationTag: 'integration-3.109.0-57'
    })
  );
});

test('rejects changed promotion attempt during resolution', async () => {
  const { github, responses } = fixture();

  let reads = 0;

  responses.set('actions/runs/52042952480', () => ({
    ...promotionRun(),
    run_attempt: ++reads === 1 ? 1 : 2
  }));

  await assert.rejects(() => resolveNgProvenance(github, 52042952480));
});

test('rejects changed authorization during resolution', async () => {
  const { github, responses } = fixture();

  let reads = 0;

  responses.set(`git/ref/tags/${promotionTag}`, () => {
    const tag = authorization();

    if (++reads > 1) {
      tag.object.sha = otherSha;
    }

    return tag;
  });

  await assert.rejects(() => resolveNgProvenance(github, 52042952480));
});

test('rejects changed historical candidate identity', async () => {
  const { github, responses } = fixture();

  let reads = 0;

  responses.set('actions/runs/52031921463/attempts/1', () => ({
    ...candidateRun(),
    run_number: ++reads === 1 ? 21 : 22
  }));

  await assert.rejects(() => resolveNgProvenance(github, 52042952480));
});

const promotedIdentity = {
  integration_tag: 'integration-3.109.0-77',
  source_commit: sha,
  ghostfolio_version: '3.109.0'
};

function clientFixture() {
  const mock = fixture();
  const client = new GitHub({ token: 'local-mock' });

  const releaseBody = 'Verified NG release notes';

  const listing = `actions/workflows/integration-release.yml/runs?head_sha=${sha}&per_page=100&page=1`;

  mock.responses.set(listing, {
    workflow_runs: [promotionRun()]
  });

  mock.responses.set('releases/tags/integration-3.109.0-77', {
    tag_name: promotedIdentity.integration_tag,
    draft: false,
    prerelease: false,
    body: releaseBody
  });

  client.api = async (path, method = 'GET', body) => {
    assert.equal(method, 'GET');
    assert.equal(body, undefined);

    return mock.github.api(path);
  };

  client.file = mock.github.file;

  client.resolveTag = async (tag) => {
    assert.equal(tag, promotedIdentity.integration_tag);
    return sha;
  };

  return {
    ...mock,
    client,
    listing,
    releaseBody
  };
}

test('GitHub client verifies promoted source and preserves release notes', async () => {
  const { client, releaseBody } = clientFixture();

  assert.equal(await client.verifySource(promotedIdentity), releaseBody);
});

test('GitHub client verifies promoted source without requiring release notes', async () => {
  const { client, calls } = clientFixture();

  assert.equal(await client.verifySource(promotedIdentity, false), undefined);

  assert.ok(calls.every((path) => !path.startsWith('releases/tags/')));
});

test('GitHub client rejects missing promotion', async () => {
  const { client, listing, responses } = clientFixture();

  responses.set(listing, { workflow_runs: [] });

  await assert.rejects(
    () => client.verifyPromotedSource(promotedIdentity),
    /missing or ambiguous/
  );
});

test('GitHub client rejects ambiguous promotions', async () => {
  const { client, listing, responses } = clientFixture();

  responses.set(listing, {
    workflow_runs: [promotionRun(), { ...promotionRun(), id: 123 }]
  });

  await assert.rejects(
    () => client.verifyPromotedSource(promotedIdentity),
    /missing or ambiguous/
  );
});

test('GitHub client ignores unrelated workflows and commits', async () => {
  const { client, listing, responses } = clientFixture();

  responses.set(listing, {
    workflow_runs: [
      { ...promotionRun(), workflow_id: 1 },
      { ...promotionRun(), head_sha: otherSha },
      candidateRun(),
      promotionRun()
    ]
  });

  await client.verifyPromotedSource(promotedIdentity);
});

test('GitHub client rejects failed promotion', async () => {
  const { client, listing, responses } = clientFixture();

  responses.set(listing, {
    workflow_runs: [{ ...promotionRun(), conclusion: 'failure' }]
  });

  await assert.rejects(() => client.verifyPromotedSource(promotedIdentity));
});

test('GitHub client rejects incorrect promoted build number', async () => {
  const { client } = clientFixture();

  await assert.rejects(
    () =>
      client.verifyPromotedSource({
        ...promotedIdentity,
        integration_tag: 'integration-3.109.0-57'
      }),
    /NG build identity mismatch/
  );
});

test('GitHub client rejects changed attempt after promotion selection', async () => {
  const { client, responses } = clientFixture();

  responses.set('actions/runs/52042952480', {
    ...promotionRun(),
    run_attempt: 2
  });

  await assert.rejects(() => client.verifyPromotedSource(promotedIdentity));
});

test('GitHub client rejects a conflicting Git release tag', async () => {
  const { client } = clientFixture();

  client.resolveTag = async () => otherSha;

  await assert.rejects(() => client.verifySource(promotedIdentity));
});

test('GitHub client rejects a draft release before provenance resolution', async () => {
  const { client, responses } = clientFixture();

  responses.set('releases/tags/integration-3.109.0-77', {
    tag_name: promotedIdentity.integration_tag,
    draft: true,
    prerelease: false,
    body: 'Draft'
  });

  await assert.rejects(() => client.verifySource(promotedIdentity));
});

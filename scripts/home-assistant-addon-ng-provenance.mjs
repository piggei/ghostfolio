import assert from 'node:assert/strict';

export const NG_REPOSITORY = 'piggei/ghostfolio';
export const NG_REPOSITORY_ID = 1417521635;
export const NG_BRANCH = 'integration/ghostfolio-all-pr';

export const NG_WORKFLOW_ID = 401082200;
export const NG_WORKFLOW_PATH = '.github/workflows/integration-release.yml';
export const NG_WORKFLOW_NAME = 'Publish integration Docker release';

export const CANDIDATE_WORKFLOW_ID = 403810389;
export const CANDIDATE_WORKFLOW_PATH =
  '.github/workflows/ghostfolio-ng-candidate-test.yml';

export const LEGACY_BUILD_LIMIT = 56;

const shaPattern = /^[a-f0-9]{40}$/;
const decimalPattern = /^[1-9]\d*$/;
const candidateBranchPattern =
  /^integration\/ghostfolio-\d+(?:\.\d+)*-candidate$/;
const promotionPattern = /^ng-promote-([1-9]\d*)-([1-9]\d*)-([a-f0-9]{40})$/;

function positive(value) {
  assert.ok(
    Number.isSafeInteger(value) && value > 0,
    'Invalid positive integer'
  );

  return value;
}

function decimal(value) {
  assert.equal(typeof value, 'string');
  assert.match(value, decimalPattern);

  return positive(Number(value));
}

function commit(value) {
  assert.equal(typeof value, 'string');
  assert.match(value, shaPattern);

  return value;
}

export function parsePromotionRef(ref) {
  assert.equal(typeof ref, 'string');

  const match = promotionPattern.exec(ref);

  assert.ok(match, 'Invalid promotion authorization tag');

  return {
    candidateRunId: decimal(match[1]),
    candidateAttempt: decimal(match[2]),
    commit: commit(match[3])
  };
}

function verifyRepositories(run) {
  for (const repository of [run.repository, run.head_repository]) {
    assert.equal(
      repository?.full_name,
      NG_REPOSITORY,
      'Unexpected NG repository'
    );

    assert.equal(
      repository?.id,
      NG_REPOSITORY_ID,
      'Unexpected NG repository ID'
    );
  }
}

function verifyCompletedRun(run) {
  positive(run.id);
  positive(run.run_attempt);
  positive(run.run_number);

  commit(run.head_sha);

  assert.equal(run.status, 'completed', 'Incomplete NG run');
  assert.equal(run.conclusion, 'success', 'Failed NG run');
}

export function promotionRunIdentity(run) {
  verifyRepositories(run);
  verifyCompletedRun(run);

  assert.equal(run.workflow_id, NG_WORKFLOW_ID);
  assert.equal(run.path, NG_WORKFLOW_PATH);
  assert.equal(run.name, NG_WORKFLOW_NAME);

  const common = {
    id: run.id,
    attempt: run.run_attempt,
    number: run.run_number,
    commit: run.head_sha,
    workflowId: run.workflow_id
  };

  if (run.head_branch === NG_BRANCH) {
    assert.ok(
      ['push', 'workflow_dispatch'].includes(run.event),
      'Unexpected legacy NG event'
    );

    assert.ok(
      run.run_number <= LEGACY_BUILD_LIMIT,
      'Legacy run exceeds legacy build boundary'
    );

    return {
      ...common,
      mode: 'legacy',
      buildNumber: run.run_number
    };
  }

  assert.equal(run.event, 'push');

  const authorization = parsePromotionRef(run.head_branch);

  assert.equal(
    authorization.commit,
    run.head_sha,
    'Promotion authorization SHA mismatch'
  );

  return {
    ...common,
    mode: 'promotion',
    authorizationTag: run.head_branch,
    candidateRunId: authorization.candidateRunId,
    candidateAttempt: authorization.candidateAttempt
  };
}

export function candidateRunIdentity(run, promotion) {
  assert.equal(promotion.mode, 'promotion');

  verifyRepositories(run);
  verifyCompletedRun(run);

  assert.equal(run.workflow_id, CANDIDATE_WORKFLOW_ID);
  assert.equal(run.path, CANDIDATE_WORKFLOW_PATH);
  assert.equal(run.event, 'push');

  assert.match(run.head_branch, candidateBranchPattern);

  assert.equal(run.id, promotion.candidateRunId);
  assert.equal(run.run_attempt, promotion.candidateAttempt);
  assert.equal(run.head_sha, promotion.commit);

  const buildNumber = positive(LEGACY_BUILD_LIMIT + run.run_number);

  return {
    id: run.id,
    attempt: run.run_attempt,
    number: run.run_number,
    commit: run.head_sha,
    branch: run.head_branch,
    buildNumber
  };
}

export function verifyAuthorizationTag(tag, promotion) {
  assert.equal(promotion.mode, 'promotion');

  assert.equal(tag.ref, `refs/tags/${promotion.authorizationTag}`);

  assert.equal(
    tag.object?.type,
    'commit',
    'Authorization tag must be lightweight'
  );

  assert.equal(
    tag.object?.sha,
    promotion.commit,
    'Authorization tag target mismatch'
  );
}

export function integrationTag(version, buildNumber) {
  assert.equal(typeof version, 'string');

  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);

  positive(buildNumber);

  return `integration-${version}-${buildNumber}`;
}

const candidateJobs = new Map([
  ['prepare', ['Allocate release identity']],
  ['verify', ['Qualify workspace']],
  ...['UTC', 'Europe/Rome'].map((zone) => [
    `postgres / cash-postgres (${zone})`,
    [
      'Qualify mandatory financial suites',
      'Qualify concurrent user settings requests',
      'Preserve PostgreSQL evidence'
    ]
  ]),
  ...['amd64', 'arm64'].map((arch) => [
    `build (${arch})`,
    [
      'Build Ghostfolio-NG architecture image',
      'Run Ghostfolio-NG runtime smoke test',
      'Export qualified Docker image',
      'Preserve qualified Docker image'
    ]
  ])
]);

const promotionJobs = new Map([
  [
    'prepare',
    [
      'Require an authorized promotion tag on the protected integration head',
      'Verify candidate run, jobs and PostgreSQL evidence',
      'Reject stale release requests'
    ]
  ],
  ...['amd64', 'arm64'].map((arch) => [
    `Stage qualified image (${arch})`,
    [
      'Recheck release authorization and ordering',
      'Stage verified archive without running the image'
    ]
  ]),
  [
    'release',
    [
      'Recheck release authorization',
      'Verify staged manifests against the selected archives',
      'Validate multi-platform manifest before publication',
      'Verify temporary multi-platform candidate',
      'Promote and verify immutable GHCR release tags',
      'Publish verified GitHub Release',
      'Advance integration channel after successful release'
    ]
  ]
]);

function verifyJob(job, identity, strictAttempt) {
  assert.equal(job.run_id, identity.id);
  assert.equal(job.head_sha, identity.commit);
  assert.equal(job.status, 'completed');
  assert.equal(job.conclusion, 'success');

  if (strictAttempt || job.run_attempt !== undefined) {
    assert.equal(
      job.run_attempt,
      identity.attempt,
      'Job belongs to a different attempt'
    );
  }
}

function verifyRequiredJobs(jobs, identity, required) {
  assert.equal(
    jobs.length,
    required.size,
    'Unexpected number of qualification jobs'
  );

  const remaining = new Map(required);

  for (const job of jobs) {
    assert.ok(remaining.has(job.name), 'Unexpected or duplicate job');

    verifyJob(job, identity, true);

    for (const name of remaining.get(job.name)) {
      const steps = job.steps.filter((step) => step.name === name);

      assert.equal(
        steps.length,
        1,
        `Missing or duplicate required step: ${name}`
      );

      assert.equal(steps[0].status, 'completed');
      assert.equal(steps[0].conclusion, 'success');
    }

    remaining.delete(job.name);
  }

  assert.equal(remaining.size, 0);
}

export function verifyCandidateJobs(jobs, candidate) {
  verifyRequiredJobs(jobs, candidate, candidateJobs);
}

export function verifyPromotionJobs(jobs, promotion) {
  verifyRequiredJobs(jobs, promotion, promotionJobs);
}

export function verifyLegacyJobs(jobs, legacy) {
  assert.equal(legacy.mode, 'legacy');

  const releases = jobs.filter((job) => job.name === 'release');

  assert.equal(releases.length, 1, 'Missing or ambiguous legacy release job');

  verifyJob(releases[0], legacy, false);
}

async function attemptJobs(github, identity) {
  const jobs = [];

  for (let page = 1; ; page++) {
    const response = await github.api(
      `actions/runs/${identity.id}/attempts/${identity.attempt}/jobs?per_page=100&page=${page}`
    );

    assert.ok(Array.isArray(response.jobs));

    jobs.push(...response.jobs);

    if (response.jobs.length < 100) {
      return jobs;
    }

    assert.ok(page < 100, 'Too many job pages');
  }
}

function verifyWorkflow(workflow, id, path) {
  assert.equal(workflow.id, id);
  assert.equal(workflow.path, path);
}

export async function resolveNgProvenance(github, runId, expected = {}) {
  positive(runId);

  const workflow = await github.api(
    'actions/workflows/integration-release.yml'
  );

  verifyWorkflow(workflow, NG_WORKFLOW_ID, NG_WORKFLOW_PATH);

  assert.equal(workflow.name, NG_WORKFLOW_NAME);

  const endpoint = `actions/runs/${runId}`;

  const promotion = promotionRunIdentity(await github.api(endpoint));

  assert.equal(promotion.id, runId);

  assert.deepEqual(
    promotionRunIdentity(
      await github.api(`${endpoint}/attempts/${promotion.attempt}`)
    ),
    promotion,
    'Canonical promotion attempt mismatch'
  );

  if (expected.commit !== undefined) {
    assert.equal(promotion.commit, expected.commit);
  }

  if (expected.attempt !== undefined) {
    assert.equal(promotion.attempt, expected.attempt);
  }

  let buildNumber;
  let candidate;

  const jobs = await attemptJobs(github, promotion);

  if (promotion.mode === 'legacy') {
    verifyLegacyJobs(jobs, promotion);

    buildNumber = promotion.buildNumber;
  } else {
    verifyPromotionJobs(jobs, promotion);

    const candidateWorkflow = await github.api(
      'actions/workflows/ghostfolio-ng-candidate-test.yml'
    );

    verifyWorkflow(
      candidateWorkflow,
      CANDIDATE_WORKFLOW_ID,
      CANDIDATE_WORKFLOW_PATH
    );

    const readAuthorization = async () => {
      verifyAuthorizationTag(
        await github.api(`git/ref/tags/${promotion.authorizationTag}`),
        promotion
      );
    };

    await readAuthorization();

    const candidateEndpoint = `actions/runs/${promotion.candidateRunId}`;

    const attemptEndpoint = `${candidateEndpoint}/attempts/${promotion.candidateAttempt}`;

    candidate = candidateRunIdentity(
      await github.api(attemptEndpoint),
      promotion
    );

    verifyCandidateJobs(await attemptJobs(github, candidate), candidate);

    buildNumber = candidate.buildNumber;

    assert.deepEqual(
      candidateRunIdentity(await github.api(attemptEndpoint), promotion),
      candidate,
      'Candidate attempt changed during verification'
    );

    await readAuthorization();
  }

  const version = JSON.parse(
    await github.file('package.json', promotion.commit)
  ).version;

  const tag = integrationTag(version, buildNumber);

  if (expected.integrationTag !== undefined) {
    assert.equal(tag, expected.integrationTag, 'NG build identity mismatch');
  }

  assert.deepEqual(
    promotionRunIdentity(await github.api(endpoint)),
    promotion,
    'Promotion changed during verification'
  );

  return {
    ...promotion,
    buildNumber,
    version,
    integrationTag: tag,
    ...(candidate ? { candidate } : {})
  };
}

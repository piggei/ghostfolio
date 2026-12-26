import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assertCashTestReport,
  assertUserSettingsReport,
  cashTestFiles,
  userSettingsTestFile
} from './cash-test-report.mjs';
import {
  qualifyArtifact,
  releaseIdentity,
  verifyJobs,
  verifyPromotionRef,
  verifyPromotionRules,
  verifyRun
} from './ghostfolio-ng-qualification.mjs';

const repository = { full_name: 'piggei/ghostfolio', id: 1417521635 };
const sha = 'a'.repeat(40);
const context = { runId: '51896477948', attempt: '2', sha };

const promotionName = `ng-promote-${context.runId}-${context.attempt}-${sha}`;
const promotion = () => ({
  name: promotionName,
  sha,
  protectedRef: 'true',
  workflowSha: sha,
  workflowRef: `piggei/ghostfolio/.github/workflows/integration-release.yml@refs/tags/${promotionName}`,
  tag: { object: { type: 'commit', sha } },
  branch: { protected: true, commit: { sha } }
});

test('authorization binds the exact producer and source to a protected lightweight tag', () => {
  assert.deepEqual(verifyPromotionRef(promotion()), {
    candidate_run_id: context.runId,
    candidate_attempt: context.attempt
  });
  assert.throws(
    () => verifyPromotionRef({ ...promotion(), protectedRef: 'false' }),
    /protected tag/
  );
  assert.throws(
    () =>
      verifyPromotionRef({ ...promotion(), name: 'integration-3.109.0-74' }),
    /RUN_ID-ATTEMPT-SHA/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        name: promotionName.replace(sha, 'b'.repeat(40))
      }),
    /name specifies a different SHA/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        tag: { object: { type: 'tag', sha } }
      }),
    /lightweight/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        tag: { object: { type: 'commit', sha: 'b'.repeat(40) } }
      }),
    /tag points at a different SHA/
  );
});

test('rejects code from a different workflow ref or a commit outside the protected integration head', () => {
  assert.throws(
    () => verifyPromotionRef({ ...promotion(), workflowSha: 'b'.repeat(40) }),
    /loaded from a different SHA/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        workflowRef:
          'piggei/ghostfolio/.github/workflows/integration-release.yml@refs/heads/main'
      }),
    /workflow ref/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        branch: { protected: false, commit: { sha } }
      }),
    /branch must be protected/
  );
  assert.throws(
    () =>
      verifyPromotionRef({
        ...promotion(),
        branch: { protected: true, commit: { sha: 'b'.repeat(40) } }
      }),
    /integration head/
  );
});

test('requires separate active creation and immutability rulesets that cover the authorization namespace', () => {
  const ruleset = (...rules) => ({
    target: 'tag',
    enforcement: 'active',
    conditions: {
      ref_name: { include: ['refs/tags/ng-promote-*'], exclude: [] }
    },
    rules: rules.map((type) => ({ type }))
  });
  const create = ruleset('creation');
  const immutable = ruleset('update', 'deletion');
  verifyPromotionRules([create, immutable]);
  assert.throws(
    () =>
      verifyPromotionRules([create, { ...immutable, enforcement: 'evaluate' }]),
    /immutability/
  );
  assert.throws(
    () => verifyPromotionRules([ruleset('creation', 'update', 'deletion')]),
    /creation/
  );
  assert.throws(
    () => verifyPromotionRules([create, ruleset('update')]),
    /immutability/
  );
  const partlyExcluded = {
    ...immutable,
    conditions: {
      ref_name: {
        include: ['refs/tags/ng-promote-*'],
        exclude: [`refs/tags/${promotionName}`]
      }
    }
  };
  assert.throws(
    () => verifyPromotionRules([create, partlyExcluded]),
    /immutability/
  );
});

test('keeps build numbering above the cutover and stable across authorized attempts', () => {
  const previous = 56;
  for (const attempt of ['1', '2']) {
    const current = { ...run(), run_attempt: Number(attempt) };
    verifyRun(current, { ...context, attempt });
    assert.equal(
      releaseIdentity('3.109.0', current.run_number).tag,
      'integration-3.109.0-74'
    );
  }
  assert.equal(Number(releaseIdentity('3.109.0', 1).buildNumber), previous + 1);
});

function run() {
  return {
    id: Number(context.runId),
    run_number: 18,
    run_attempt: 2,
    workflow_id: 403810389,
    path: '.github/workflows/ghostfolio-ng-candidate-test.yml',
    repository,
    head_repository: repository,
    head_branch: 'integration/ghostfolio-3.109-candidate',
    head_sha: sha,
    event: 'push',
    status: 'completed',
    conclusion: 'success'
  };
}

function jobs() {
  const producer = run();
  const job = (name, steps) => ({
    name,
    run_id: producer.id,
    head_sha: sha,
    run_attempt: producer.run_attempt,
    status: 'completed',
    conclusion: 'success',
    steps: steps.map((step) => ({
      name: step,
      status: 'completed',
      conclusion: 'success'
    }))
  });
  return [
    job('prepare', ['Allocate release identity']),
    job('verify', ['Qualify workspace']),
    ...['UTC', 'Europe/Rome'].map((tz) =>
      job(`postgres / cash-postgres (${tz})`, [
        'Qualify mandatory financial suites',
        'Qualify concurrent user settings requests',
        'Preserve PostgreSQL evidence'
      ])
    ),
    ...['amd64', 'arm64'].map((arch) =>
      job(`build (${arch})`, [
        'Build Ghostfolio-NG architecture image',
        'Run Ghostfolio-NG runtime smoke test',
        'Export qualified Docker image',
        'Preserve qualified Docker image'
      ])
    )
  ];
}

const artifactName = 'ng-docker-amd64-2';
function artifact() {
  return {
    id: 91,
    name: artifactName,
    expired: false,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    digest: `sha256:${'b'.repeat(64)}`,
    workflow_run: {
      id: run().id,
      repository_id: repository.id,
      head_repository_id: repository.id,
      head_sha: sha,
      head_branch: run().head_branch
    }
  };
}

function report(files, count = 1) {
  return {
    success: true,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    numPassedTests: files.length * count,
    numTotalTests: files.length * count,
    numPendingTestSuites: 0,
    testResults: files.map((name) => ({
      name,
      status: 'passed',
      assertionResults: Array.from({ length: count }, () => ({
        status: 'passed'
      }))
    }))
  };
}

test('accepts a complete candidate and derives a stable build identity', () => {
  verifyRun(run(), context);
  verifyJobs(jobs(), run());
  assert.equal(qualifyArtifact([artifact()], artifactName, run()).id, 91);
  assertCashTestReport(report(cashTestFiles), cashTestFiles);
  assertUserSettingsReport(report([userSettingsTestFile], 17));
  assert.deepEqual(releaseIdentity('3.109.0', run().run_number), {
    buildNumber: '74',
    image: 'ghcr.io/piggei/ghostfolio-ng',
    tag: 'integration-3.109.0-74',
    version: '3.109.0'
  });
});

for (const [field, value, reason] of [
  ['head_sha', 'b'.repeat(40), /different SHA/],
  ['workflow_id', 123, /workflow ID/],
  ['path', '.github/workflows/untrusted.yml', /workflow path/],
  ['head_branch', 'feat/ghostfolio-ng-distribution', /candidate branch/],
  ['head_repository', { ...repository, id: 10 }, /repository ID/],
  ['run_attempt', 1, /attempt/],
  ['status', 'in_progress', /incomplete/],
  ['conclusion', 'failure', /failed/]
]) {
  test(`rejects qualification with invalid ${field}`, () => {
    assert.throws(
      () => verifyRun({ ...run(), [field]: value }, context),
      reason
    );
  });
}

test('rejects partial attempts and incomplete architecture or timezone coverage', () => {
  const all = jobs();
  all[0].run_attempt = 1;
  assert.throws(() => verifyJobs(all, run()), /not rerun/);
  for (const absent of [
    'build (arm64)',
    'postgres / cash-postgres (Europe/Rome)'
  ]) {
    assert.throws(
      () =>
        verifyJobs(
          jobs().filter(({ name }) => name !== absent),
          run()
        ),
      /Incomplete/
    );
  }
});

test('rejects a failed timezone, skipped financial check or failed smoke test', () => {
  const failed = jobs();
  failed[3].conclusion = 'failure';
  assert.throws(() => verifyJobs(failed, run()), /Failed job.*Europe\/Rome/);
  failed[3].conclusion = 'success';
  failed[3].steps[0].conclusion = 'skipped';
  assert.throws(() => verifyJobs(failed, run()), /Failed or skipped step/);
  const smoke = jobs();
  smoke[5].steps[1].conclusion = 'failure';
  assert.throws(() => verifyJobs(smoke, run()), /runtime smoke test/);
});

test('rejects missing suites and omitted user settings tests despite successful conclusions', () => {
  assert.throws(
    () => assertCashTestReport(report(cashTestFiles.slice(1)), cashTestFiles),
    /Missing/
  );
  assert.throws(
    () => assertUserSettingsReport(report([userSettingsTestFile], 16)),
    /minimum 17/
  );
  const settings = report([userSettingsTestFile], 17);
  settings.testResults[0].assertionResults[0].status = 'pending';
  assert.throws(() => assertUserSettingsReport(settings), /skipped/);
});

test('rejects artifacts that are missing, ambiguous, expired or belong to another producer', () => {
  for (const artifacts of [[], [artifact(), artifact()]]) {
    assert.throws(
      () => qualifyArtifact(artifacts, artifactName, run()),
      /Missing or duplicate/
    );
  }
  assert.throws(
    () =>
      qualifyArtifact([{ ...artifact(), expired: true }], artifactName, run()),
    /Expired/
  );
  const foreign = artifact();
  foreign.workflow_run.id++;
  assert.throws(
    () => qualifyArtifact([foreign], artifactName, run()),
    /Wrong producer/
  );
  assert.throws(
    () => qualifyArtifact([{ ...artifact(), digest: '' }], artifactName, run()),
    /digest/
  );
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertCashTestReport,
  assertUserSettingsReport,
  cashTestFiles
} from './cash-test-report.mjs';

const repository = 'piggei/ghostfolio';
const repositoryId = 1417521635;
const workflowId = 403810389;
const workflowPath = '.github/workflows/ghostfolio-ng-candidate-test.yml';
const branchPattern = /^integration\/ghostfolio-\d+(?:\.\d+)*-candidate$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const decimal = /^[1-9]\d*$/;
const architectures = ['amd64', 'arm64'];

const promotionPattern = /^ng-promote-([1-9]\d*)-([1-9]\d*)-([a-f0-9]{40})$/;

export function verifyPromotionRef({
  name,
  sha,
  protectedRef,
  workflowRef,
  workflowSha,
  tag,
  branch
}) {
  assert.equal(protectedRef, 'true', 'Promotion requires a protected tag');
  const match = promotionPattern.exec(name);
  assert(match, 'Expected ng-promote-RUN_ID-ATTEMPT-SHA');
  const [, runId, attempt, qualifiedSha] = match;
  assert.equal(
    qualifiedSha,
    sha,
    'Authorization name specifies a different SHA'
  );
  assert.equal(
    workflowSha,
    sha,
    'Promotion workflow was loaded from a different SHA'
  );
  assert.equal(
    workflowRef,
    `${repository}/.github/workflows/integration-release.yml@refs/tags/${name}`,
    'Unexpected promotion workflow ref'
  );
  assert.equal(
    tag.object?.type,
    'commit',
    'Authorization tag must be lightweight'
  );
  assert.equal(
    tag.object?.sha,
    sha,
    'Authorization tag points at a different SHA'
  );
  assert.equal(branch.protected, true, 'Integration branch must be protected');
  assert.equal(
    branch.commit?.sha,
    sha,
    'Promotion is not on the integration head'
  );
  return { candidate_run_id: runId, candidate_attempt: attempt };
}

export function verifyPromotionRules(rulesets) {
  const relevant = rulesets
    .filter(
      (ruleset) =>
        ruleset.target === 'tag' &&
        ruleset.enforcement === 'active' &&
        ruleset.conditions?.ref_name?.include?.includes(
          'refs/tags/ng-promote-*'
        ) &&
        (ruleset.conditions.ref_name.exclude ?? []).length === 0
    )
    .map((ruleset) => new Set(ruleset.rules.map(({ type }) => type)));
  assert(
    relevant.some(
      (rules) =>
        rules.has('creation') && !rules.has('update') && !rules.has('deletion')
    ),
    'An active promotion tag creation ruleset is required'
  );
  assert(
    relevant.some(
      (rules) =>
        rules.has('update') && rules.has('deletion') && !rules.has('creation')
    ),
    'An active promotion tag immutability ruleset is required'
  );
}

export function releaseIdentity(version, candidateRunNumber) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.match(String(candidateRunNumber), decimal);
  // 56 is the final release-workflow build number before candidate numbering.
  const buildNumber = 56 + Number(candidateRunNumber);
  assert(Number.isSafeInteger(buildNumber), 'Invalid candidate run number');
  return {
    buildNumber: String(buildNumber),
    image: 'ghcr.io/piggei/ghostfolio-ng',
    tag: `integration-${version}-${buildNumber}`,
    version
  };
}

export function verifyRun(run, { runId, attempt, sha }) {
  assert.equal(String(run.id), runId, 'Wrong qualification run');
  assert.equal(String(run.run_attempt), attempt, 'Wrong qualification attempt');
  assert.equal(run.workflow_id, workflowId, 'Unauthorized workflow ID');
  assert.equal(run.path, workflowPath, 'Unauthorized workflow path');
  for (const repo of [run.repository, run.head_repository]) {
    assert.equal(repo?.full_name, repository, 'Unauthorized repository');
    assert.equal(repo?.id, repositoryId, 'Unauthorized repository ID');
  }
  assert.equal(run.head_sha, sha, 'Qualification is for a different SHA');
  assert.match(run.head_branch, branchPattern, 'Unauthorized candidate branch');
  assert.equal(run.event, 'push', 'Qualification must be a candidate push');
  assert.equal(run.status, 'completed', 'Qualification is incomplete');
  assert.equal(run.conclusion, 'success', 'Qualification failed');
}

export function verifyJobs(jobs, run) {
  const mandatory = new Map([
    ['prepare', ['Allocate release identity']],
    ['verify', ['Qualify workspace']],
    ...['UTC', 'Europe/Rome'].map((tz) => [
      `postgres / cash-postgres (${tz})`,
      [
        'Qualify mandatory financial suites',
        'Qualify concurrent user settings requests',
        'Preserve PostgreSQL evidence'
      ]
    ]),
    ...architectures.map((arch) => [
      `build (${arch})`,
      [
        'Build Ghostfolio-NG architecture image',
        'Run Ghostfolio-NG runtime smoke test',
        'Export qualified Docker image',
        'Preserve qualified Docker image'
      ]
    ])
  ]);
  assert.equal(jobs.length, mandatory.size, 'Incomplete qualification jobs');
  for (const job of jobs) {
    const steps = mandatory.get(job.name);
    assert(steps, `Unexpected or duplicate job: ${job.name}`);
    mandatory.delete(job.name);
    assert.equal(job.run_id, run.id, 'Job belongs to a different run');
    assert.equal(
      job.run_attempt,
      run.run_attempt,
      'Job was not rerun in this attempt'
    );
    assert.equal(job.head_sha, run.head_sha, 'Job is for a different SHA');
    assert.equal(job.status, 'completed', `Incomplete job: ${job.name}`);
    assert.equal(job.conclusion, 'success', `Failed job: ${job.name}`);
    for (const name of steps) {
      const matches = job.steps.filter((step) => step.name === name);
      assert.equal(matches.length, 1, `Missing or duplicate step: ${name}`);
      assert.equal(matches[0].status, 'completed', `Incomplete step: ${name}`);
      assert.equal(
        matches[0].conclusion,
        'success',
        `Failed or skipped step: ${name}`
      );
    }
  }
}

export function qualifyArtifact(artifacts, name, run) {
  const matches = artifacts.filter((artifact) => artifact.name === name);
  assert.equal(matches.length, 1, `Missing or duplicate artifact: ${name}`);
  const artifact = matches[0];
  assert.equal(artifact.expired, false, `Expired artifact: ${name}`);
  assert(
    Date.parse(artifact.expires_at) > Date.now(),
    `Invalid or expired deadline: ${name}`
  );
  assert.match(String(artifact.id), decimal);
  assert.match(
    artifact.digest,
    digestPattern,
    `Missing artifact digest: ${name}`
  );
  const producer = artifact.workflow_run;
  assert.equal(producer?.id, run.id, `Wrong producer for ${name}`);
  assert.equal(producer.repository_id, repositoryId);
  assert.equal(producer.head_repository_id, repositoryId);
  assert.equal(producer.head_sha, run.head_sha);
  assert.equal(producer.head_branch, run.head_branch);
  return artifact;
}

const gh = (...args) =>
  execFileSync('gh', ['api', ...args], { encoding: 'utf8' });
const api = (path) => JSON.parse(gh(`repos/${repository}/${path}`));
const pages = (path, key) =>
  JSON.parse(
    gh('--paginate', '--slurp', `repos/${repository}/${path}`)
  ).flatMap((page) => page[key]);

function verifyAuthorization() {
  const name = process.env.GITHUB_REF_NAME;
  assert(promotionPattern.test(name), 'Invalid authorization tag');
  const outputs = verifyPromotionRef({
    name,
    sha: process.env.GITHUB_SHA,
    protectedRef: process.env.REF_PROTECTED,
    workflowRef: process.env.GITHUB_WORKFLOW_REF,
    workflowSha: process.env.GITHUB_WORKFLOW_SHA,
    tag: api(`git/ref/tags/${name}`),
    branch: api('branches/integration%2Fghostfolio-all-pr')
  });
  const rulesets = JSON.parse(
    gh(
      '--paginate',
      '--slurp',
      `repos/${repository}/rulesets?targets=tag&includes_parents=false&per_page=100`
    )
  ).flat();
  verifyPromotionRules(
    rulesets
      .filter(({ enforcement }) => enforcement === 'active')
      .map(({ id }) => api(`rulesets/${id}`))
  );
  return outputs;
}

function verifyReports(artifact) {
  assert(
    artifact.size_in_bytes > 0 && artifact.size_in_bytes < 16 * 1024 * 1024,
    'Invalid PostgreSQL artifact size'
  );
  const directory = mkdtempSync(join(tmpdir(), 'ng-postgres-proof-'));
  const zip = join(directory, 'proof.zip');
  try {
    execFileSync('bash', [
      'scripts/ghostfolio-ng-download-artifact.sh',
      String(artifact.id),
      artifact.digest,
      zip
    ]);
    const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' });
    assert.deepEqual(
      names.trimEnd().split('\n').sort(),
      ['cash-jest.json', 'user-settings-jest.json'],
      'Unexpected PostgreSQL evidence files'
    );
    const readReport = (name) =>
      JSON.parse(
        execFileSync('unzip', ['-p', zip, name], { encoding: 'utf8' })
      );
    assertCashTestReport(readReport('cash-jest.json'), cashTestFiles);
    assertUserSettingsReport(readReport('user-settings-jest.json'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function verifyCandidate({ runId, attempt, sha, version }) {
  assert.match(runId, decimal, 'Invalid candidate run ID');
  assert.match(attempt, decimal, 'Invalid candidate run attempt');
  assert.match(sha, /^[a-f0-9]{40}$/, 'Invalid source SHA');

  const endpoint = `actions/runs/${runId}`;
  const run = api(endpoint);
  verifyRun(run, { runId, attempt, sha });
  verifyRun(api(`${endpoint}/attempts/${attempt}`), { runId, attempt, sha });
  assert.equal(
    api(`git/ref/heads/${run.head_branch}`).object.sha,
    sha,
    'Candidate branch advanced'
  );
  verifyJobs(
    pages(`${endpoint}/attempts/${attempt}/jobs?per_page=100`, 'jobs'),
    run
  );
  const artifacts = pages(`${endpoint}/artifacts?per_page=100`, 'artifacts');
  const identity = releaseIdentity(version, run.run_number);
  const outputs = { ...identity, branch: run.head_branch };
  for (const arch of architectures) {
    const artifact = qualifyArtifact(
      artifacts,
      `ng-docker-${arch}-${attempt}`,
      run
    );
    outputs[`${arch}_id`] = artifact.id;
    outputs[`${arch}_digest`] = artifact.digest;
  }
  for (const zone of ['utc', 'europe-rome']) {
    verifyReports(
      qualifyArtifact(artifacts, `ng-postgres-${zone}-${attempt}`, run)
    );
  }
  console.log(
    `Verified candidate ${runId}/${attempt} from ${run.head_branch} at ${sha}`
  );
  console.log(
    `Release ${identity.tag}, artifact IDs amd64=${outputs.amd64_id} arm64=${outputs.arm64_id}`
  );
  return outputs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  let outputs;
  switch (process.argv[2]) {
    case 'allocate':
      outputs = releaseIdentity(version, process.env.GITHUB_RUN_NUMBER);
      break;
    case 'authorize':
      outputs = verifyAuthorization();
      break;
    default:
      outputs = verifyCandidate({
        runId: process.env.CANDIDATE_RUN_ID,
        attempt: process.env.CANDIDATE_ATTEMPT,
        sha: process.env.GITHUB_SHA,
        version
      });
  }
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([key, value]) => `${key}=${value}\n`)
      .join('')
  );
}

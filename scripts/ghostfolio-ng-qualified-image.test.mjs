import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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

const sha = 'a'.repeat(40);
const image = 'ghcr.io/piggei/ghostfolio-ng';
const tag = 'integration-3.109.0-74';
const manifest = `sha256:${'c'.repeat(64)}`;
const checksum = (data) =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`;

const configContents = '{"architecture":"amd64","os":"linux"}';
const config = checksum(configContents);

function scenario(
  t,
  { proof = {}, wrongZip = false, remoteConfig = config, classic = false } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), 'ng-qualified-image-test-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const zip = join(directory, 'archive.zip');
  const log = join(directory, 'docker.log');
  const registry = join(directory, 'registry');
  const configName = classic
    ? `${config.slice(7)}.json`
    : `blobs/sha256/${config.slice(7)}`;
  if (!classic)
    mkdirSync(join(directory, 'blobs', 'sha256'), { recursive: true });
  writeFileSync(join(directory, configName), configContents);
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify([
      { Config: configName, RepoTags: [`${image}:${tag}`], Layers: [] }
    ])
  );
  execFileSync('tar', ['-czf', 'image.tar.gz', 'manifest.json', configName], {
    cwd: directory
  });
  const contents = readFileSync(join(directory, 'image.tar.gz'));
  writeFileSync(
    join(directory, 'image.json'),
    JSON.stringify({
      config,
      archive: checksum(contents),
      arch: 'amd64',
      image,
      tag,
      sha,
      run: '92',
      attempt: '2',
      build: '74',
      version: '3.109.0',
      ...proof
    })
  );
  execFileSync('zip', ['-q', zip, 'image.tar.gz', 'image.json'], {
    cwd: directory
  });
  writeFileSync(
    join(directory, 'gh'),
    `#!/bin/bash
set -eu
[[ "$*" == "api repos/piggei/ghostfolio/actions/artifacts/123/zip" ]]
cat "$MOCK_ZIP"
`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(directory, 'docker'),
    `#!/bin/bash
set -eu
printf '%s\\n' "$*" >> "$MOCK_LOG"
case "$1 $2" in
  'load --input'|'tag '${image}:${tag}) ;;
  'image inspect')
    jq -n --arg id "${config}" '[{Id: "a-different-index-id", Os: "linux", Architecture: "amd64",
      Config: {Labels: {"org.opencontainers.image.source": "https://github.com/piggei/ghostfolio",
        "org.opencontainers.image.revision": env.GITHUB_SHA,
        "org.opencontainers.image.version": env.VERSION,
        "io.ghostfolio.ng.build-number": env.BUILD_NUMBER}}}]'
    ;;
  'push '*)
    touch "$MOCK_REGISTRY"
    ;;
  'buildx imagetools')
    if [[ "${'$'}{4:-}" == --raw ]]; then
      [[ "$5" == "${image}@${manifest}" ]]
      jq -n --arg config "$MOCK_REMOTE_CONFIG" '{schemaVersion: 2,
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        config: {digest: $config}}'
    elif [[ -e "$MOCK_REGISTRY" ]]; then
      printf 'Digest: %s\\n' '${manifest}'
    else
      printf 'ERROR: %s: not found\\n' "$4" >&2
      exit 1
    fi
    ;;
  *) exit 99 ;;
esac
`,
    { mode: 0o755 }
  );
  const call = (mode) =>
    spawnSync(
      'bash',
      [
        'scripts/ghostfolio-ng-qualified-image.sh',
        mode,
        join(directory, 'assets')
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          MOCK_ZIP: zip,
          MOCK_LOG: log,
          MOCK_REGISTRY: registry,
          MOCK_REMOTE_CONFIG: remoteConfig,
          ARTIFACT_ID: '123',
          ARTIFACT_DIGEST: wrongZip ? manifest : checksum(readFileSync(zip)),
          ARCH: 'amd64',
          IMAGE: image,
          TAG: tag,
          VERSION: '3.109.0',
          BUILD_NUMBER: '74',
          GITHUB_SHA: sha,
          CANDIDATE_RUN_ID: '92',
          CANDIDATE_ATTEMPT: '2'
        }
      }
    );
  return { call, commands: () => readFileSync(log, 'utf8') };
}

test('stages the qualified image, recovers a staged retry and verifies the offline archive', (t) => {
  const { call, commands } = scenario(t);
  for (const mode of ['stage', 'stage', 'verify']) {
    const result = call(mode);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), manifest);
  }
  assert.equal((commands().match(/^push /gm) ?? []).length, 1);
  assert.doesNotMatch(commands(), /^(?:run|create|build) /m);
});

for (const [label, opts] of [
  ['different ZIP digest', { wrongZip: true }],
  ['different archive digest', { proof: { archive: manifest } }],
  ['different config digest', { proof: { config: manifest } }],
  ['incoherent build number', { proof: { build: '75' } }],
  ['different attempt', { proof: { attempt: '3' } }]
]) {
  test(`rejects a qualified image with ${label} before using Docker`, (t) => {
    const { call, commands } = scenario(t, opts);
    assert.notEqual(call('stage').status, 0);
    assert.throws(commands, { code: 'ENOENT' });
  });
}

test('rejects a staged registry digest whose config does not match the qualified image', (t) => {
  const { call } = scenario(t, { remoteConfig: manifest });
  assert.notEqual(call('stage').status, 0);
  assert.notEqual(call('verify').status, 0);
});

test('accepts a legacy Docker archive config path', (t) => {
  const { call } = scenario(t, { classic: true });
  const result = call('stage');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), manifest);
});

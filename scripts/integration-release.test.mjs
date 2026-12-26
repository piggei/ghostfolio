import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  brokerImportReleaseNotes,
  changelogSections,
  generateReleaseCompose,
  homeAssistantReleaseNotes,
  includedReleases,
  integratedPullRequestsMarkdown,
  localPatchesMarkdown,
  retagReleaseCompose
} from './integration-release.mjs';

const changelog = `# Changelog

## Unreleased

### Changed
- New endpoint

## 3.100.0 - 2026-11-01

### Fixed
- Future change

## 3.94.0 - 2026-10-28

### Fixed
- Current fix

## 3.93.0 - 2026-10-25

- Previous fix

## 3.92.0 - 2026-10-24

- Old fix
`;

test('release notes keep complete sections including the final section', () => {
  const sections = changelogSections(changelog);
  assert.equal(sections.length, 5);
  assert.match(sections[0].body, /New endpoint/);
  assert.equal(sections.at(-1).body, '- Old fix');
});

test('include new official releases, excluding old and future releases', () => {
  assert.deepEqual(
    includedReleases(changelogSections(changelog), '3.94.0', '3.92.0').map(
      ({ version }) => version
    ),
    ['3.94.0', '3.93.0']
  );
});

test('an update within the same official version does not repeat release notes', () => {
  assert.deepEqual(
    includedReleases(changelogSections(changelog), '3.94.0', '3.94.0'),
    []
  );
});

test('without a baseline include only the current official version', () => {
  assert.deepEqual(
    includedReleases(changelogSections(changelog), '3.94.0').map(
      ({ version }) => version
    ),
    ['3.94.0']
  );
});

test('renders integrated Pull Requests grouped by category', () => {
  const markdown = integratedPullRequestsMarkdown({
    pullRequests: [
      {
        number: 8221,
        title: 'Implement time-weighted return calculation',
        category: 'Portfolio calculations'
      },
      {
        number: 8315,
        title: 'Allow renaming fee activities',
        category: 'Activity management'
      }
    ]
  });

  assert.match(markdown, /### Portfolio calculations/);
  assert.match(markdown, /### Activity management/);
  assert.ok(
    markdown.includes('https://github.com/ghostfolio/ghostfolio/pull/8221')
  );
  assert.ok(
    markdown.includes('https://github.com/ghostfolio/ghostfolio/pull/8315')
  );
});

test('rejects duplicate integrated Pull Request numbers', () => {
  assert.throws(
    () =>
      integratedPullRequestsMarkdown({
        pullRequests: [
          { number: 8221, title: 'TWR', category: 'Calculations' },
          { number: 8221, title: 'Duplicate', category: 'Features' }
        ]
      }),
    /Duplicate integrated PR/
  );
});

test('rejects malformed integrated Pull Request entries', () => {
  assert.throws(
    () =>
      integratedPullRequestsMarkdown({
        pullRequests: [{ number: -1, title: '', category: '' }]
      }),
    /Invalid integrated PR entry/
  );
});

test('supports an empty integrated Pull Request list', () => {
  assert.match(
    integratedPullRequestsMarkdown({ pullRequests: [] }),
    /No additional upstream Pull Requests/
  );
});

test('renders integrated PRs on separate Markdown lines', () => {
  const markdown = integratedPullRequestsMarkdown({
    pullRequests: [
      { number: 8220, title: 'ROI', category: 'Calculations' },
      { number: 8221, title: 'TWR', category: 'Calculations' }
    ]
  });

  const lines = markdown.split('\n');

  assert.equal(lines.filter((line) => line.startsWith('- [#')).length, 2);
  assert.ok(lines.includes('### Calculations'));
  assert.ok(!markdown.includes('\\\\n'));
});

const localPatch = {
  id: 'fx-cache-context',
  title: 'Preserve FX context in cached portfolio snapshots',
  category: 'Portfolio calculations',
  source: 'fix/portfolio-cached-fx-context',
  manifest: 'docker/patches/fx-cache-context.json',
  integrationCommit: 'c9bd747985fcedbbf7a0ac01110510ac9a973746'
};

test('renders local patches grouped by category', () => {
  const markdown = localPatchesMarkdown({
    pullRequests: [],
    localPatches: [localPatch]
  });

  assert.match(markdown, /### Portfolio calculations/);
  assert.match(markdown, /Preserve FX context/);
  assert.match(markdown, /fx-cache-context/);
  assert.match(markdown, /fix\/portfolio-cached-fx-context/);
  assert.match(markdown, /docker\/patches\/fx-cache-context\.json/);
});

test('supports legacy manifests without local patches', () => {
  assert.match(localPatchesMarkdown({ pullRequests: [] }), /No local patches/);
});

test('supports an empty local patch list', () => {
  assert.match(
    localPatchesMarkdown({ pullRequests: [], localPatches: [] }),
    /No local patches/
  );
});

test('rejects duplicate local patch identifiers', () => {
  assert.throws(
    () =>
      localPatchesMarkdown({
        pullRequests: [],
        localPatches: [localPatch, { ...localPatch }]
      }),
    /Duplicate local patch/
  );
});

test('rejects malformed local patch entries', () => {
  const invalid = [
    { ...localPatch, id: '../invalid' },
    { ...localPatch, title: '' },
    { ...localPatch, source: '' },
    { ...localPatch, manifest: '../invalid.json' },
    { ...localPatch, manifest: 'docker/patches/other.json' }
  ];

  for (const patch of invalid) {
    assert.throws(
      () =>
        localPatchesMarkdown({
          pullRequests: [],
          localPatches: [patch]
        }),
      /Invalid local patch entry/
    );
  }
});

test('rejects invalid integration commit hashes', () => {
  for (const integrationCommit of ['', 'abc123', 'z'.repeat(40)]) {
    assert.throws(
      () =>
        localPatchesMarkdown({
          pullRequests: [],
          localPatches: [{ ...localPatch, integrationCommit }]
        }),
      /Invalid local patch entry/
    );
  }
});

test('supports an independent immutable documentation reference', () => {
  const integrationCommit = 'a'.repeat(40);
  const documentationRef = 'b'.repeat(40);
  const documentation = 'docs/ng-portfolio-data-replacement.md';

  const markdown = localPatchesMarkdown({
    pullRequests: [],
    localPatches: [
      {
        ...localPatch,
        manifest: undefined,
        documentation,
        integrationCommit,
        documentationRef
      }
    ]
  });

  assert.ok(
    markdown.includes(
      `github.com/piggei/ghostfolio/commit/${integrationCommit}`
    )
  );
  assert.ok(
    markdown.includes(
      `github.com/piggei/ghostfolio/blob/${documentationRef}/${documentation}`
    )
  );
});

test('preserves legacy documentation links without documentationRef', () => {
  const documentation = 'docs/ng-portfolio-data-replacement.md';

  const markdown = localPatchesMarkdown({
    pullRequests: [],
    localPatches: [
      {
        ...localPatch,
        manifest: undefined,
        documentation
      }
    ]
  });

  assert.ok(
    markdown.includes(
      `github.com/piggei/ghostfolio/blob/${localPatch.integrationCommit}/${documentation}`
    )
  );
});

test('rejects malformed documentation references', () => {
  for (const documentationRef of [
    '',
    'abc123',
    'integration/ghostfolio-all-pr',
    '../main',
    'z'.repeat(40),
    123
  ]) {
    assert.throws(
      () =>
        localPatchesMarkdown({
          pullRequests: [],
          localPatches: [
            {
              ...localPatch,
              manifest: undefined,
              documentation: 'docs/ng-portfolio-data-replacement.md',
              documentationRef
            }
          ]
        }),
      /Invalid local patch entry/
    );
  }
});

test('does not assign upstream PR numbers to local patches', () => {
  const markdown = localPatchesMarkdown({
    pullRequests: [],
    localPatches: [localPatch]
  });

  assert.ok(!markdown.includes('github.com/ghostfolio/ghostfolio/pull/'));
  assert.ok(!markdown.includes('PR #'));
});

test('generates Ghostfolio-NG release Compose with the correct image', () => {
  const template = [
    'services:',
    '  ghostfolio:',
    '    image: docker.io/ghostfolio/ghostfolio:latest',
    '    env_file:',
    '      - ../.env'
  ].join('\n');

  const compose = generateReleaseCompose(
    template,
    'ghcr.io/piggei/ghostfolio-ng',
    'integration-3.94.0-8.1'
  );

  assert.ok(
    compose.includes('ghcr.io/piggei/ghostfolio-ng:integration-3.94.0-8.1')
  );
  assert.ok(!compose.includes('docker.io/ghostfolio/ghostfolio:latest'));
  assert.ok(compose.includes('- .env'));
});

test('rejects missing or duplicated Ghostfolio Compose image', () => {
  const source = 'docker.io/ghostfolio/ghostfolio:latest';
  const image = 'ghcr.io/piggei/ghostfolio-ng';
  const tag = 'integration-3.94.0-8.1';

  assert.throws(
    () => generateReleaseCompose('services: {}', image, tag),
    /Expected exactly one/
  );

  assert.throws(
    () => generateReleaseCompose(`${source}\n${source}`, image, tag),
    /Expected exactly one/
  );
});

test('retags only the Ghostfolio image in a generated Compose file', () => {
  const source = 'ghcr.io/piggei/ghostfolio-ng:integration-3.94.0-8.1';
  const target = 'ghcr.io/piggei/ghostfolio-ng:candidate-123456-1-multiarch';

  const compose = [
    'services:',
    '  ghostfolio:',
    `    image: ${source}`,
    '    ports:',
    '      - 3333:3333',
    '  postgres:',
    '    image: postgres:15-alpine',
    '    volumes:',
    '      - postgres:/var/lib/postgresql/data'
  ].join('\\n');

  const result = retagReleaseCompose(compose, source, target);

  assert.equal(result.split(source).length - 1, 0);
  assert.equal(result.split(target).length - 1, 1);
  assert.ok(result.includes('3333:3333'));
  assert.ok(result.includes('postgres:15-alpine'));
  assert.ok(result.includes('postgres:/var/lib/postgresql/data'));
});

test('rejects missing or duplicated Compose image references', () => {
  const source = 'ghcr.io/piggei/ghostfolio-ng:integration-test';
  const target = 'ghcr.io/piggei/ghostfolio-ng:candidate-test';

  assert.throws(
    () => retagReleaseCompose('services: {}', source, target),
    /Expected exactly one/
  );

  assert.throws(
    () => retagReleaseCompose(`${source}\\n${source}`, source, target),
    /Expected exactly one/
  );
});

test('rejects invalid Compose image replacement', () => {
  assert.throws(
    () => retagReleaseCompose('image: test', '', 'target'),
    /Invalid Compose image replacement/
  );
});

test('generates the Home Assistant release section with the correct links', () => {
  const markdown = [
    '## Updating the integration channel',
    homeAssistantReleaseNotes(),
    '## Official Ghostfolio updates'
  ].join('\\n\\n');

  const updating = markdown.indexOf('## Updating the integration channel');
  const homeAssistant = markdown.indexOf('## Home Assistant Add-on');
  const official = markdown.indexOf('## Official Ghostfolio updates');

  assert.ok(updating < homeAssistant);
  assert.ok(homeAssistant < official);

  assert.equal(markdown.split('## Home Assistant Add-on').length - 1, 1);

  assert.ok(
    markdown.includes(
      'https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg'
    )
  );

  assert.ok(
    markdown.includes(
      'https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fpiggei%2Fghostfolio%23feat%2Fhome-assistant-addon'
    )
  );

  assert.ok(
    markdown.includes(
      'https://github.com/piggei/ghostfolio/blob/feat/home-assistant-addon/home-assistant-addon/README.md'
    )
  );

  assert.ok(
    markdown.includes(
      'https://github.com/piggei/ghostfolio/blob/feat/home-assistant-addon/home-assistant-addon/DOCS.md'
    )
  );
});

test('renders documented Cash Management integration with description', () => {
  const manifest = JSON.parse(
    readFileSync('docker/integrated-prs.json', 'utf8')
  );

  const markdown = localPatchesMarkdown(manifest);

  assert.match(markdown, /### Cash Management/);
  assert.match(markdown, /cash-activity-tax-integration/);
  assert.match(markdown, /Correctly accounts for taxes and fees exactly once/);
  assert.match(
    markdown,
    /\[#8252\]\(https:\/\/github\.com\/ghostfolio\/ghostfolio\/pull\/8252\)/
  );
  assert.match(
    markdown,
    /\[#8305\]\(https:\/\/github\.com\/ghostfolio\/ghostfolio\/pull\/8305\)/
  );
  assert.match(markdown, /\[Integration commit\]/);
  assert.match(markdown, /\[Documentation\]/);
});

test('rejects conflicting or invalid local patch provenance', () => {
  const invalid = [
    { ...localPatch, documentation: 'docs/example.md' },
    { ...localPatch, manifest: undefined },
    { ...localPatch, manifest: undefined, documentation: '../invalid.md' },
    { ...localPatch, description: '' },
    { ...localPatch, description: 'Invalid\nMarkdown' }
  ];

  for (const patch of invalid) {
    assert.throws(
      () =>
        localPatchesMarkdown({
          pullRequests: [],
          localPatches: [patch]
        }),
      /Invalid local patch entry/
    );
  }
});

test('release introduction uses the official Ghostfolio-NG description', () => {
  const source = readFileSync('scripts/integration-release.mjs', 'utf8');

  assert.ok(
    source.includes(
      'Ghostfolio-NG is an **unofficial experimental distribution of Ghostfolio**'
    )
  );

  assert.ok(
    source.includes(
      'along with a small set of documented integration-specific patches.'
    )
  );
});

test('Broker release highlights document supported scope and proposed upstream status', () => {
  const markdown = brokerImportReleaseNotes('example/ghostfolio');

  assert.match(markdown, /^## Broker Import\n\n/);
  assert.match(markdown, /supported Directa Movimenti CSV export/);
  assert.match(
    markdown,
    /automatic fee and withholding-tax association when unambiguous/
  );
  assert.match(markdown, /Cash Management already enabled/);
  assert.match(markdown, /operation date requires consent/);
  assert.match(markdown, /persistent duplicate protection/);
  assert.match(markdown, /explicit confirmation and are saved atomically/);
  assert.match(
    markdown,
    /Unverifiable instruments and unresolved associations remain blocked/
  );
  assert.match(
    markdown,
    /Excel uploads and arbitrary historical export layouts are not supported/
  );
  assert.match(
    markdown,
    /https:\/\/github.com\/example\/ghostfolio\/blob\/integration\/ghostfolio-all-pr\/docs\/ng-directa-import.md/
  );
  assert.match(markdown, /Proposed upstream in PR #8491/);
  assert.match(
    markdown,
    /https:\/\/github.com\/ghostfolio\/ghostfolio\/pull\/8491/
  );
  assert.match(markdown, /reduced accounting scope/);
  assert.doesNotMatch(
    markdown,
    /Merged upstream|Officially supported by Ghostfolio|Available in upstream Ghostfolio/
  );
});

const releaseFixture = (name) =>
  readFileSync(
    new URL(`./fixtures/integration-release/${name}.md`, import.meta.url),
    'utf8'
  );

test('current NG inventory preserves categorized PRs, local patches and the broker introduction', () => {
  const manifest = JSON.parse(
    readFileSync('docker/integrated-prs.json', 'utf8')
  );
  const integrated = integratedPullRequestsMarkdown(manifest);
  const local = localPatchesMarkdown(manifest);

  assert.equal(integrated + '\n', releaseFixture('integrated-prs'));
  assert.equal(local + '\n', releaseFixture('local-patches'));
  assert.equal(
    brokerImportReleaseNotes('piggei/ghostfolio').trimEnd() + '\n',
    releaseFixture('broker-introduction')
  );
  assert.equal(
    manifest.pullRequests.filter(({ number }) => number === 8491).length,
    1
  );
  assert.equal(manifest.pullRequests.length, 18);
  assert.equal(manifest.localPatches.length, 7);

  for (const number of [8679, 8680, 8694, 8703]) {
    assert.equal(
      manifest.pullRequests.filter((entry) => entry.number === number).length,
      1
    );
  }
  assert.equal(
    manifest.localPatches.filter(({ id }) => id === 'about-chapter-navigation')
      .length,
    1
  );

  assert.equal(
    manifest.localPatches.filter(({ id }) => id === 'questrade-csv-import')
      .length,
    1
  );
  assert.equal(
    manifest.localPatches.filter(({ id }) => id === 'ibkr-flex-preview').length,
    1
  );
  assert.doesNotMatch(local, /#8491/);

  // Check the Markdown hierarchy without external dependencies.
  const brokerSection = integrated.split(/^### Broker Import$/m);

  assert.equal(brokerSection.length, 2);

  const brokerBody = brokerSection[1].split(/^#{1,3} /m)[0].trim();

  assert.equal(
    brokerBody,
    '- [#8491 — Add extensible broker CSV import with Directa support](https://github.com/ghostfolio/ghostfolio/pull/8491)'
  );

  assert.equal(
    (
      integrated.match(
        /https:\/\/github\.com\/ghostfolio\/ghostfolio\/pull\/8491\b/g
      ) || []
    ).length,
    1
  );
  assert.doesNotMatch(integrated, /\\n/);
});

test('full local release generation keeps the broker introduction and categorized entry deterministic', (t) => {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const workdir = mkdtempSync(join(tmpdir(), 'ng-release-notes-'));
  t.after(() => rmSync(workdir, { recursive: true, force: true }));

  // Use current branch inputs in an isolated repository. Matching baseline and
  // current versions deliberately avoid requesting official release notes online.
  for (const filename of [
    'package.json',
    'CHANGELOG.md',
    '.env.example',
    'docker/integrated-prs.json',
    'docker/docker-compose.yml'
  ]) {
    const destination = join(workdir, filename);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(root, filename), destination);
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd: workdir, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', 'package.json');
  git(
    '-c',
    'user.name=Release fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Fixture baseline'
  );
  git('tag', 'integration-fixture-baseline');
  const sha = git('rev-parse', 'HEAD');
  const env = {
    ...process.env,
    IMAGE: 'ghcr.io/piggei/ghostfolio',
    TAG: 'integration-fixture-preview',
    GITHUB_REPOSITORY: 'piggei/ghostfolio',
    GITHUB_SHA: sha
  };
  const generate = () => {
    execFileSync(
      process.execPath,
      [join(root, 'scripts/integration-release.mjs')],
      { cwd: workdir, env, stdio: 'pipe' }
    );
    return ['notes.md', 'docker-compose.yml', 'ghostfolio.env.example'].map(
      (filename) =>
        readFileSync(join(workdir, 'release-assets', filename), 'utf8')
    );
  };
  const first = generate();
  assert.deepEqual(generate(), first);
  const [notes] = first;
  const integrated = notes
    .split('## Integrated Pull Requests\n\n')[1]
    .split('\n\n## Local Patches')[0];
  const local = notes
    .split('## Local Patches\n\n')[1]
    .split('\n\n## Installation')[0];
  assert.ok(integrated.endsWith(releaseFixture('integrated-prs').trimEnd()));
  assert.ok(local.endsWith(releaseFixture('local-patches').trimEnd()));
  assert.ok(notes.includes(releaseFixture('broker-introduction')));
  assert.ok(
    notes.indexOf('## Broker Import') <
      notes.indexOf('## Integrated Pull Requests')
  );
  assert.equal((integrated.match(/^- \[#8491 —/gm) || []).length, 1);
  assert.match(integrated, /Inclusion does not imply acceptance or merger/);
  assert.doesNotMatch(local, /#8491/);
  assert.match(local, /### Broker Import/);
  assert.match(local, /Questrade — Full CSV Import/);
  assert.match(local, /Interactive Brokers — Experimental Preview/);
  assert.match(
    notes,
    /## Official Ghostfolio updates\n\nNo new official Ghostfolio release/
  );
  assert.doesNotMatch(
    notes
      .split('## Official Ghostfolio updates')[1]
      .split('## Integration-specific changes')[0],
    /#8491/
  );
  assert.equal((notes.match(/^```/gm) || []).length % 2, 0);
  assert.match(notes, /^## Integrated Pull Requests$/m);
  assert.match(notes, /^## Fear & Greed Index$/m);
  assert.match(notes, /^## Home Assistant Add-on$/m);
  assert.match(notes, /^## Offline installation$/m);
  assert.doesNotMatch(
    notes,
    /Account Management Improvements|creating or editing accounts/
  );
  assert.doesNotMatch(local, /### Usability|about-chapter-navigation/);

  // Explicit opt-in exports the exact tested description for local inspection.
  if (process.env.NG_RELEASE_NOTES_PREVIEW) {
    writeFileSync(process.env.NG_RELEASE_NOTES_PREVIEW, notes);
  }
});

test('NG release highlights retain Fear & Greed and experimental IBKR', async () => {
  const { ngAdditionalReleaseNotes } =
    await import('./integration-release.mjs');
  const markdown = ngAdditionalReleaseNotes();

  assert.doesNotMatch(markdown, /Account Management Improvements/);
  assert.match(markdown, /## Fear & Greed Index/);
  assert.match(markdown, /FearGreedFlow/);
  assert.match(markdown, /numeric locale/);
  assert.match(markdown, /one decimal place/);
  assert.match(markdown, /Zen mode/);
  assert.match(markdown, /pull\/8693/);
  assert.doesNotMatch(markdown, /creating or editing accounts/);
  assert.doesNotMatch(markdown, /Interactive Brokers/);

  const brokers = brokerImportReleaseNotes('piggei/ghostfolio');

  assert.match(brokers, /### Directa — Full support/);
  assert.match(brokers, /### Questrade — Full CSV Import/);
  assert.match(brokers, /### Interactive Brokers — Experimental Preview/);
  assert.match(brokers, /Questrade Account Activity CSV exports/);
  assert.match(brokers, /ng-questrade-import\.md/);
  assert.match(brokers, /committed atomically/);
  assert.match(brokers, /Activity Flex CSV/);
  assert.match(brokers, /read-only preview/);
  assert.match(
    brokers,
    /financial transactions cannot yet be imported or persisted/
  );
  assert.match(brokers, /Real-world report qualification is still pending/);
  assert.match(brokers, /ng-ibkr-flex-import\.md/);
  assert.match(brokers, /ghostfolio\/ghostfolio\/discussions\/6004/);
});

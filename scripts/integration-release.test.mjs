import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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

test('Directa release highlight documents supported scope and proposed upstream status', () => {
  const markdown = brokerImportReleaseNotes('example/ghostfolio');

  assert.match(markdown, /^## Broker Import — Directa Support\n\n/);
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

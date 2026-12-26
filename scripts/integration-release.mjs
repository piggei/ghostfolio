import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function changelogSections(changelog) {
  return [
    ...changelog.matchAll(/^## ([^\n]+)\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm)
  ].map(([, heading, body]) => ({
    heading,
    body: body.trim(),
    version: heading.split(' ')[0]
  }));
}

export function includedReleases(sections, current, previous) {
  const numeric = (version) => version.split('.').map(Number);
  const compare = (a, b) => {
    const left = numeric(a);
    const right = numeric(b);
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
  };
  return sections.filter(
    ({ version }) =>
      /^\d+\.\d+\.\d+$/.test(version) &&
      compare(version, current) <= 0 &&
      (!previous ? version === current : compare(version, previous) > 0)
  );
}

export function integratedPullRequestsMarkdown(manifest) {
  if (!manifest || !Array.isArray(manifest.pullRequests)) {
    throw new Error('Invalid integrated PR manifest');
  }

  const categories = new Map();
  const numbers = new Set();

  for (const pr of manifest.pullRequests) {
    if (
      !Number.isSafeInteger(pr.number) ||
      pr.number <= 0 ||
      typeof pr.title !== 'string' ||
      !pr.title.trim() ||
      typeof pr.category !== 'string' ||
      !pr.category.trim()
    ) {
      throw new Error('Invalid integrated PR entry');
    }

    if (numbers.has(pr.number)) {
      throw new Error(`Duplicate integrated PR #${pr.number}`);
    }

    numbers.add(pr.number);

    if (!categories.has(pr.category)) {
      categories.set(pr.category, []);
    }

    categories
      .get(pr.category)
      .push(
        `- [#${pr.number} — ${pr.title}](https://github.com/ghostfolio/ghostfolio/pull/${pr.number})`
      );
  }

  if (categories.size === 0) {
    return 'No additional upstream Pull Requests are currently listed.';
  }

  return [...categories]
    .map(([category, entries]) => `### ${category}\n\n${entries.join('\n')}`)
    .join('\n\n');
}

export function localPatchesMarkdown(manifest) {
  if (!manifest || !Array.isArray(manifest.pullRequests)) {
    throw new Error('Invalid integrated PR manifest');
  }

  if (manifest.localPatches === undefined) {
    return 'No local patches are currently listed.';
  }

  if (!Array.isArray(manifest.localPatches)) {
    throw new Error('Invalid local patches manifest');
  }

  const categories = new Map();
  const ids = new Set();

  for (const patch of manifest.localPatches) {
    if (
      !patch ||
      typeof patch.id !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(patch.id) ||
      typeof patch.title !== 'string' ||
      !patch.title.trim() ||
      typeof patch.category !== 'string' ||
      !patch.category.trim() ||
      typeof patch.source !== 'string' ||
      !patch.source.trim() ||
      typeof patch.integrationCommit !== 'string' ||
      !/^[0-9a-f]{40}$/.test(patch.integrationCommit) ||
      (patch.documentationRef !== undefined &&
        (typeof patch.documentationRef !== 'string' ||
          !/^[0-9a-f]{40}$/.test(patch.documentationRef))) ||
      (patch.manifest === undefined) === (patch.documentation === undefined) ||
      (patch.manifest !== undefined &&
        patch.manifest !== `docker/patches/${patch.id}.json`) ||
      (patch.documentation !== undefined &&
        (typeof patch.documentation !== 'string' ||
          !/^docs\/[a-z0-9-]+\.md$/.test(patch.documentation))) ||
      (patch.description !== undefined &&
        (typeof patch.description !== 'string' ||
          !patch.description.trim() ||
          /[\r\n]/.test(patch.description)))
    ) {
      throw new Error('Invalid local patch entry');
    }

    if (ids.has(patch.id)) {
      throw new Error(`Duplicate local patch: ${patch.id}`);
    }

    ids.add(patch.id);

    if (!categories.has(patch.category)) {
      categories.set(patch.category, []);
    }

    categories
      .get(patch.category)
      .push(
        `- **${patch.title}** (local patch: \`${patch.id}\`) — ` +
          (patch.description ? `${patch.description} ` : '') +
          (patch.manifest
            ? `source: \`${patch.source}\`; ` +
              `[provenance](https://github.com/piggei/ghostfolio/blob/${patch.integrationCommit}/${patch.manifest})`
            : `[Integration commit](https://github.com/piggei/ghostfolio/commit/${patch.integrationCommit}); ` +
              `[Documentation](https://github.com/piggei/ghostfolio/blob/${patch.documentationRef ?? patch.integrationCommit}/${patch.documentation})`)
      );
  }

  if (categories.size === 0) {
    return 'No local patches are currently listed.';
  }

  return [...categories]
    .map(([category, entries]) => `### ${category}\n\n${entries.join('\n')}`)
    .join('\n\n');
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

export function brokerImportReleaseNotes(repository) {
  return (
    `## Broker Import\n\n` +
    `### Directa — Full support\n\n` +
    `Ghostfolio-NG now supports importing transaction history from the supported ` +
    `Directa Movimenti CSV export. The extensible broker-import framework ` +
    `provides verified instrument matching, automatic fee and withholding-tax ` +
    `association when unambiguous, Cash Management integration, a guided preview ` +
    `with cash reconciliation and persistent duplicate protection. Imports ` +
    `require explicit confirmation and are saved atomically.\n\n` +
    `This first adapter requires an EUR source and account with Cash Management ` +
    `already enabled. Booking cash on the operation date requires consent; ` +
    `settlement dates are retained in provenance. Unverifiable instruments and ` +
    `unresolved associations remain blocked. Excel uploads and arbitrary ` +
    `historical export layouts are not supported.\n\n` +
    `Read **About → Ghostfolio-NG → Broker Import** in the application or the ` +
    `[Directa guide](https://github.com/${repository}/blob/` +
    `integration/ghostfolio-all-pr/docs/ng-directa-import.md).\n\n` +
    `**[Proposed upstream in PR #8491]` +
    `(https://github.com/ghostfolio/ghostfolio/pull/8491)**: ` +
    `an upstream-compatible version has a reduced accounting scope and does ` +
    `not include NG's advanced Cash Management and tax integration. ` +
    `The proposal does not imply official support or acceptance by Ghostfolio.\n\n` +
    `### Questrade — Full CSV Import\n\n` +
    `Ghostfolio-NG now supports importing transaction history from ` +
    `Questrade Account Activity CSV exports.\n\n` +
    `The integration provides multi-currency support, instrument and ` +
    `listing verification, guided operation preview, financial ` +
    `reconciliation against Cash Management, explicit confirmation of ` +
    `negative cash balances, and transactional persistence of orders ` +
    `and cash movements.\n\n` +
    `Imports are protected by persistent provenance records, duplicate ` +
    `detection and replay protection. Financial operations, cash ` +
    `movements and import provenance are committed atomically, with ` +
    `rollback on failure. Portfolio backup and restoration preserve ` +
    `the associated broker-import provenance.\n\n` +
    `The preview identifies unresolved instruments, conflicting records ` +
    `and ambiguous financial conditions before execution. Only ` +
    `explicitly confirmed and fully validated operations are imported.\n\n` +
    `See the [Questrade import guide]` +
    `(https://github.com/${repository}/blob/integration/ghostfolio-all-pr/docs/ng-questrade-import.md) ` +
    `for supported CSV formats, configuration requirements and ` +
    `operational details.\n\n` +
    `### Interactive Brokers — Experimental Preview\n\n` +
    `Ghostfolio-NG introduces a read-only preview for Interactive Brokers ` +
    `Activity Flex CSV reports. It includes multi-section parsing, ` +
    `instrument and listing verification, multi-currency recognition, ` +
    `capability validation and cash reconciliation analysis.\n\n` +
    `**Preview only:** financial transactions cannot yet be imported or ` +
    `persisted. Real-world report qualification is still pending.\n\n` +
    `See the [IBKR Flex configuration guide]` +
    `(https://github.com/${repository}/blob/integration/ghostfolio-all-pr/docs/ng-ibkr-flex-import.md) ` +
    `and the [broker import discussion]` +
    `(https://github.com/ghostfolio/ghostfolio/discussions/6004) ` +
    `for configuration instructions, feedback and sample contributions.\n\n`
  );
}

export function homeAssistantReleaseNotes() {
  return (
    `## Home Assistant Add-on\n\n` +
    `Ghostfolio NG is also available as a native **Home Assistant Add-on** ` +
    `for AMD64 and ARM64.\n\n` +
    `[![Add repository to Home Assistant]` +
    `(https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)]` +
    `(https://my.home-assistant.io/redirect/supervisor_add_addon_repository/` +
    `?repository_url=https%3A%2F%2Fgithub.com%2Fpiggei%2Fghostfolio` +
    `%23feat%2Fhome-assistant-addon)\n\n` +
    `The Add-on provides Home Assistant Ingress, integrated Redis and ` +
    `persistent configuration. A separate PostgreSQL server is required.\n\n` +
    `For installation and configuration instructions, see the ` +
    `[Add-on README](https://github.com/piggei/ghostfolio/blob/` +
    `feat/home-assistant-addon/home-assistant-addon/README.md) and ` +
    `[detailed documentation](https://github.com/piggei/ghostfolio/blob/` +
    `feat/home-assistant-addon/home-assistant-addon/DOCS.md).\n\n`
  );
}

export function generateReleaseCompose(template, image, tag) {
  const source = 'docker.io/ghostfolio/ghostfolio:latest';

  if (template.split(source).length !== 2) {
    throw new Error(
      'Expected exactly one Ghostfolio image in Compose template'
    );
  }

  if (!image || !tag) {
    throw new Error('Missing release image or tag');
  }

  return template
    .replace(source, `${image}:${tag}`)
    .replaceAll('../.env', '.env');
}

export function retagReleaseCompose(template, sourceImage, targetImage) {
  if (!sourceImage || !targetImage || sourceImage === targetImage) {
    throw new Error('Invalid Compose image replacement');
  }

  if (template.split(sourceImage).length !== 2) {
    throw new Error('Expected exactly one source image reference');
  }

  return template.replace(sourceImage, targetImage);
}

export function ngAdditionalReleaseNotes(repository) {
  return (
    `## Account Management Improvements\n\n` +
    `Cash Management preferences can now be configured directly when ` +
    `creating or editing accounts.\n\n` +
    `## Fear & Greed Index\n\n` +
    `Markets now includes a sentiment gauge and a one-year historical chart, ` +
    `powered by FearGreedFlow by default. The gauge respects the user's ` +
    `numeric locale and displays up to one decimal place. Users can hide ` +
    `the index in their settings, and Zen mode always hides it. ` +
    `Provider failures are handled through validated caching and bounded ` +
    `HTTP responses. See upstream ` +
    `[PR #8693](https://github.com/ghostfolio/ghostfolio/pull/8693).\n\n`
  );
}

export function generateRelease() {
  const {
    IMAGE: image,
    TAG: tag,
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: sha
  } = process.env;
  if (!image || !tag || !repository || !sha)
    throw new Error('Missing release environment');
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const sections = changelogSections(readFileSync('CHANGELOG.md', 'utf8'));
  // Only tags reachable from this integration branch can define the previous release.
  const previousTag = git(
    'tag',
    '--merged',
    sha,
    '--list',
    'integration-*',
    '--sort=-creatordate'
  )
    .split('\n')
    .find((value) => value && value !== tag);
  const previousVersion = previousTag
    ? JSON.parse(git('show', `${previousTag}:package.json`)).version
    : '3.92.0';
  const official = includedReleases(sections, version, previousVersion).map(
    (section) => {
      let body = section.body;
      const url = `https://github.com/ghostfolio/ghostfolio/releases/tag/${section.version}`;
      try {
        const release = JSON.parse(
          execFileSync(
            'gh',
            [
              'api',
              `repos/ghostfolio/ghostfolio/releases/tags/${section.version}`
            ],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
          )
        );
        body = release.body || body;
      } catch {
        console.warn(
          `Official release ${section.version} unavailable; using the checked-in changelog.`
        );
      }
      return `### [Ghostfolio ${section.version}](${url})\n\n${body.replace(/^### /gm, '#### ').trim()}`;
    }
  );
  const unreleased = sections.find(
    ({ version: value }) => value === 'Unreleased'
  );
  const changes = previousTag
    ? git(
        'log',
        '--first-parent',
        '--format=- %s (%h)',
        `${previousTag}..${sha}`
      )
    : git('log', '--first-parent', '-12', '--format=- %s (%h)', sha);
  const manifest = JSON.parse(
    readFileSync('docker/integrated-prs.json', 'utf8')
  );
  const integratedPrs = integratedPullRequestsMarkdown(manifest);
  const localPatches = localPatchesMarkdown(manifest);

  const notes =
    `Ghostfolio-NG is an **unofficial experimental distribution of Ghostfolio**, ` +
    `designed to make independently proposed features available for hands-on ` +
    `testing and evaluation. It combines the official Ghostfolio release with ` +
    `additional features submitted as independent upstream Pull Requests, ` +
    `along with a small set of documented integration-specific patches.\n\n` +
    `This release is built from the \`integration/ghostfolio-all-pr\` branch ` +
    `and is based on Ghostfolio **${version}**.\n\n` +
    `For an overview of the additional features, screenshots and usage ` +
    `instructions, see the [Ghostfolio-NG documentation]` +
    `(https://github.com/${repository}/blob/integration/ghostfolio-all-pr/README-NG.md).\n\n` +
    brokerImportReleaseNotes(repository) +
    ngAdditionalReleaseNotes(repository) +
    `## Release information\n\n` +
    `- Source commit: [${sha.slice(0, 9)}](https://github.com/${repository}/commit/${sha})\n` +
    `- Docker image: \`${image}:${tag}\`\n` +
    `- Rolling integration channel: \`${image}:integration\`\n` +
    `- Immutable commit tag: \`${image}:sha-${sha}\`\n` +
    `- Supported architectures: Linux AMD64 and ARM64\n\n` +
    `## Integrated Pull Requests\n\n` +
    `The following contributions were proposed to the upstream project and ` +
    `are maintained in the integration branch. Inclusion does not imply ` +
    `acceptance or merger into the official Ghostfolio project.\n\n` +
    `${integratedPrs}\n\n` +
    `## Local Patches\n\n` +
    `These changes are maintained locally and do not currently have an upstream Pull Request.\n\n` +
    `${localPatches}\n\n` +
    `## Installation\n\n` +
    `Download \`docker-compose.yml\` and \`ghostfolio.env.example\` from this ` +
    `release. Copy \`ghostfolio.env.example\` to \`.env\` and configure the ` +
    `required passwords and randomly generated secrets.\n\n` +
    '```sh\ndocker compose pull\ndocker compose up -d\n```\n\n' +
    `Ghostfolio is available on port 3333. The Compose configuration includes ` +
    `PostgreSQL and Redis, with persistent PostgreSQL storage.\n\n` +
    `Database migrations and seeding run during application startup. ` +
    `Back up the database and preserve existing volumes and configuration ` +
    `before upgrading.\n\n` +
    `## Offline installation\n\n` +
    `Download the archive matching your architecture and load it using:\n\n` +
    `\`\`\`sh\ndocker load -i ghostfolio-ng-${tag}-linux-amd64.tar.gz\n` +
    `docker compose up -d --pull never\n\`\`\`\n\n` +
    `For ARM64, use the archive ending in \`linux-arm64.tar.gz\`. ` +
    `PostgreSQL and Redis images must also be available locally or downloadable. ` +
    `Verify the release assets with \`sha256sum -c SHA256SUMS\`.\n\n` +
    `## Updating the integration channel\n\n` +
    `To follow the latest successfully published integration build, set ` +
    `the Ghostfolio image in Docker Compose to \`${image}:integration\`.\n\n` +
    '```sh\ndocker compose pull\ndocker compose up -d\n```\n\n' +
    `For reproducible deployments, prefer a version-specific or commit-based tag.\n\n` +
    homeAssistantReleaseNotes() +
    `## Official Ghostfolio updates\n\n` +
    (official.join('\n\n') ||
      `No new official Ghostfolio release since the previous integration build (${version}).`) +
    (unreleased?.body
      ? `\n\n### Additional upstream changes\n\n${unreleased.body.replace(/^### /gm, '#### ')}`
      : '') +
    `\n\n## Integration-specific changes\n\n${changes}\n\n` +
    `## Project status\n\n` +
    `This is an unofficial integration release maintained independently of ` +
    `the Ghostfolio upstream project.\n\n` +
    `Official project: https://github.com/ghostfolio/ghostfolio\n\n` +
    `Integration fork: https://github.com/${repository}\n`;
  mkdirSync('release-assets', { recursive: true });
  writeFileSync('release-assets/notes.md', notes);
  // A standalone copy uses the versioned image and an environment file beside the compose file.
  const compose = generateReleaseCompose(
    readFileSync('docker/docker-compose.yml', 'utf8'),
    image,
    tag
  );
  writeFileSync('release-assets/docker-compose.yml', compose);
  writeFileSync(
    'release-assets/ghostfolio.env.example',
    readFileSync('.env.example')
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  generateRelease();

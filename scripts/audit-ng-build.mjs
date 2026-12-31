import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const LOCALES = [
  'en',
  'ca',
  'de',
  'es',
  'fr',
  'hu',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt',
  'ru',
  'sv',
  'tr',
  'uk',
  'zh'
];

const obsoletePlaceholder = '{BUILD_TIMESTAMP}';

function resolveAsset(root, url) {
  if (
    typeof url !== 'string' ||
    !url.startsWith('/') ||
    url.startsWith('//') ||
    /[?#\\]/.test(url)
  ) {
    throw new Error(`Invalid asset URL: ${url}`);
  }

  const relative = decodeURIComponent(url.slice(1));

  if (
    relative.split('/').some((part) => part === '..' || part === '.') ||
    relative.includes('\\') ||
    relative.includes('\0')
  ) {
    throw new Error(`Unsafe asset URL: ${url}`);
  }

  const path = resolve(root, relative);

  if (!path.startsWith(root + sep)) {
    throw new Error(`Asset outside build root: ${url}`);
  }

  return path;
}

function sha1(path) {
  return createHash('sha1').update(readFileSync(path)).digest('hex');
}

function* walk(directory) {
  for (const entry of readdirSync(directory, {
    withFileTypes: true
  })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      yield* walk(path);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

export function auditBuild(directory, locales = LOCALES) {
  const root = resolve(directory);
  const errors = [];
  const reports = [];

  for (const locale of locales) {
    const prefix = `/${locale}/`;
    const localeDir = join(root, locale);

    const report = {
      locale,
      assets: 0,
      verified: 0,
      bundles: 0
    };

    reports.push(report);

    try {
      const index = join(localeDir, 'index.html');
      const manifestPath = join(localeDir, 'ngsw.json');

      if (!existsSync(index)) {
        throw new Error('Missing index.html');
      }

      if (!existsSync(manifestPath)) {
        throw new Error('Missing ngsw.json');
      }

      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

      const expectedIndex = `${prefix}index.html`;

      if (manifest.index !== expectedIndex) {
        errors.push(`${locale}: Unexpected manifest index: ${manifest.index}`);
      }

      const hashes = manifest.hashTable;

      if (
        !hashes ||
        typeof hashes !== 'object' ||
        Array.isArray(hashes) ||
        Object.keys(hashes).length === 0
      ) {
        throw new Error('Missing or empty hashTable');
      }

      if (!(expectedIndex in hashes)) {
        errors.push(`${locale}: Index is not hashed`);
      }

      report.assets = Object.keys(hashes).length;

      for (const [url, expectedHash] of Object.entries(hashes)) {
        try {
          if (!/^[a-f0-9]{40}$/i.test(expectedHash)) {
            throw new Error(`Invalid SHA-1: ${url}`);
          }

          const path = resolveAsset(root, url);

          if (!existsSync(path) || !statSync(path).isFile()) {
            throw new Error(`Missing asset: ${url}`);
          }

          if (sha1(path) !== expectedHash.toLowerCase()) {
            throw new Error(`Hash mismatch: ${url}`);
          }

          report.verified++;
        } catch (error) {
          errors.push(`${locale}: ${error.message}`);
        }
      }

      const mainBundles = Object.keys(hashes).filter(
        (url) =>
          url.startsWith(prefix) &&
          /^main(?:[.-][^/]+)?\.js$/.test(url.slice(prefix.length))
      );

      if (mainBundles.length === 0) {
        errors.push(`${locale}: No hashed main bundle`);
      }

      for (const path of walk(localeDir)) {
        if (!/\.(?:js|mjs)$/.test(path)) {
          continue;
        }

        report.bundles++;

        if (readFileSync(path, 'utf8').includes(obsoletePlaceholder)) {
          errors.push(`${locale}: Obsolete placeholder in ${path}`);
        }
      }
    } catch (error) {
      errors.push(`${locale}: ${error.message}`);
    }
  }

  return { reports, errors };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const result = auditBuild(process.argv[2] ?? 'dist/apps/client');

  for (const report of result.reports) {
    console.log(
      `${report.locale}: ` +
        `${report.verified}/${report.assets} hashes verified; ` +
        `${report.bundles} JS bundles checked`
    );
  }

  const total = result.reports.reduce(
    (sum, report) => sum + report.verified,
    0
  );

  console.log(`\nLocales checked: ${result.reports.length}`);
  console.log(`Verified hashes: ${total}`);
  console.log(`Errors: ${result.errors.length}`);

  if (result.errors.length > 0) {
    for (const error of result.errors) {
      console.error(error);
    }

    process.exitCode = 1;
  } else {
    console.log('Build integrity audit passed.');
  }
}

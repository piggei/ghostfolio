import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function copyTree(source, destination) {
  if (lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`Symlink destination: ${destination}`);
  if (lstatSync(source).isSymbolicLink())
    throw new Error(`Refusing symlink: ${source}`);
  if (lstatSync(source).isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const name of readdirSync(source).sort())
      copyTree(join(source, name), join(destination, name));
  } else {
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }
}

/** Complete the shared root used by absolute /assets URLs, without cleaning output. */
export function packageClientAssets(output, root = workspace) {
  const destination = resolve(output);
  if (
    destination === resolve(root) ||
    destination.startsWith(join(resolve(root), 'apps') + sep) ||
    destination.startsWith(join(resolve(root), 'libs') + sep)
  ) {
    throw new Error('Output must not replace workspace sources');
  }
  // Refuse existing symlink components before copying through the destination.
  for (let path = destination; path !== dirname(path); path = dirname(path)) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`Symlink output: ${path}`);
  }
  const assets = join(root, 'apps/client/src/assets');
  copyTree(assets, join(destination, 'assets'));
  for (const name of ['favicon.ico', 'robots.txt'])
    copyTree(join(assets, name), join(destination, name));
  copyTree(
    join(assets, '.well-known/assetlinks.json'),
    join(destination, '.well-known/assetlinks.json')
  );
  for (const name of ['CHANGELOG.md', 'LICENSE'])
    copyTree(join(root, name), join(destination, 'assets', name));
  copyTree(
    join(
      root,
      'node_modules/country-flag-emoji-polyfill/dist/TwemojiCountryFlags.woff2'
    ),
    join(destination, 'assets/fonts/TwemojiCountryFlags.woff2')
  );
  return auditClientAssets(destination);
}

/** Check real shared resources and every local CSS font/image reference. */
export function auditClientAssets(output) {
  const root = resolve(output);
  const errors = [];
  let files = 0;
  let fontReferences = 0;
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        errors.push(`Symlink in package: ${path}`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      files++;
      if (
        /\.woff2$/.test(path) &&
        readFileSync(path).subarray(0, 4).toString() !== 'wOF2'
      )
        errors.push(`Invalid WOFF2: ${relative(root, path)}`);
      if (!/\.css$/.test(path)) continue;
      for (const match of readFileSync(path, 'utf8').matchAll(
        /url\(\s*['"]?([^'"\)]+)['"]?\s*\)/g
      )) {
        const url = match[1].trim();
        if (/^(?:data:|https?:|\/\/|#)/.test(url)) continue;
        let target;
        try {
          const part = decodeURIComponent(url.split(/[?#]/)[0]);
          target = part.startsWith('/')
            ? resolve(root, '.' + part)
            : resolve(dirname(path), part);
        } catch {
          errors.push(`Invalid CSS resource URL: ${url}`);
          continue;
        }
        if (
          !target.startsWith(root + sep) ||
          !existsSync(target) ||
          !lstatSync(target).isFile()
        )
          errors.push(
            `Missing CSS resource: ${relative(root, path)} -> ${url}`
          );
        else fontReferences++;
      }
    }
  }
  for (const path of [
    'assets/fonts/InterVariable.woff2',
    'assets/fonts/InterVariable-Italic.woff2',
    'assets/fonts/TwemojiCountryFlags.woff2',
    '.well-known/assetlinks.json',
    'favicon.ico',
    'robots.txt',
    'assets/LICENSE',
    'assets/CHANGELOG.md'
  ]) {
    if (!existsSync(join(root, path)))
      errors.push(`Missing shared resource: ${path}`);
  }
  if (existsSync(root)) walk(root);
  else errors.push('Missing output directory');
  return { files, fontReferences, errors };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (!process.argv[2])
    throw new Error(
      'Usage: node scripts/package-ng-client-assets.mjs OUTPUT [--audit-only]'
    );
  const result = process.argv.includes('--audit-only')
    ? auditClientAssets(process.argv[2])
    : packageClientAssets(process.argv[2]);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}

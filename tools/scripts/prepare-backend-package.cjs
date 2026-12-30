'use strict';

const fs = require('node:fs');
const path = require('node:path');

function prepareBackendPackage(original, generated, packageDirectory) {
  const result = structuredClone(generated);
  const vendorDirectory = path.resolve(packageDirectory, 'vendor');

  result.dependencies ??= {};

  for (const [name, reference] of Object.entries(original.dependencies ?? {})) {
    if (
      typeof reference !== 'string' ||
      !reference.startsWith('file:vendor/')
    ) {
      continue;
    }

    const archive = path.resolve(
      packageDirectory,
      reference.slice('file:'.length)
    );

    const relative = path.relative(vendorDirectory, archive);

    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Invalid vendor reference for ${name}: ${reference}`);
    }

    if (!fs.existsSync(archive) || !fs.statSync(archive).isFile()) {
      throw new Error(`Missing vendor archive for ${name}: ${reference}`);
    }

    const realVendor = fs.realpathSync(vendorDirectory);
    const realArchive = fs.realpathSync(archive);

    const realRelative = path.relative(realVendor, realArchive);

    if (
      !realRelative ||
      realRelative === '..' ||
      realRelative.startsWith('..' + path.sep) ||
      path.isAbsolute(realRelative)
    ) {
      throw new Error(`Vendor archive escapes vendor directory: ${name}`);
    }

    const existing = result.dependencies[name];

    if (existing !== undefined && existing !== reference) {
      throw new Error(`Conflicting dependency for ${name}: ${existing}`);
    }

    result.dependencies[name] = reference;
  }

  result.dependencies = Object.fromEntries(
    Object.entries(result.dependencies).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
  );

  return result;
}

function main(args) {
  if (args.length !== 2) {
    throw new Error(
      'Usage: prepare-backend-package.cjs ' +
        '<original-package.json> <backend-package.json>'
    );
  }

  const [originalFile, generatedFile] = args.map((file) => path.resolve(file));

  const original = JSON.parse(fs.readFileSync(originalFile, 'utf8'));

  const generated = JSON.parse(fs.readFileSync(generatedFile, 'utf8'));

  const result = prepareBackendPackage(
    original,
    generated,
    path.dirname(generatedFile)
  );

  fs.writeFileSync(generatedFile, JSON.stringify(result, null, 2) + '\n');
}

module.exports = { prepareBackendPackage };

if (require.main === module) {
  main(process.argv.slice(2));
}

#!/usr/bin/env node
/**
 * Safe migration of root-level Markdown files into data/legacy/articles/.
 *
 * Guarantees:
 *  - Read-only inventory is captured (or loaded from data/inventory.json) before moving.
 *  - Source SHA-256 is verified immediately before rename and after move.
 *  - Refuses to overwrite existing destination files.
 *  - Supports --dry-run for non-mutating verification.
 *  - Never removes or rewrites file content.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, INVENTORY_PATH, LEGACY_DIR, buildInventory, inspectFile, listRootMarkdown } from './inventory.mjs';

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Validate an inventory document's structure and required fields.
 * @param {unknown} doc
 * @returns {asserts doc is {count:number, files:Array<{name:string,path:string,size:number,sha256:string,encoding:string,title:string}>}}
 */
export function assertValidInventory(doc) {
  if (!doc || typeof doc !== 'object') throw new TypeError('inventory must be an object');
  if (!Array.isArray(doc.files)) throw new TypeError('inventory.files must be an array');
  if (typeof doc.count !== 'number' || doc.count !== doc.files.length) {
    throw new Error('inventory.count does not match files.length');
  }
  const seen = new Set();
  for (const [i, entry] of doc.files.entries()) {
    if (!entry || typeof entry !== 'object') throw new TypeError(`file[${i}] must be an object`);
    for (const field of ['path', 'name', 'size', 'encoding', 'sha256', 'title']) {
      if (!(field in entry)) throw new Error(`file[${i}] missing ${field}`);
    }
    if (typeof entry.name !== 'string' || !entry.name.toLowerCase().endsWith('.md')) {
      throw new Error(`file[${i}].name must be a .md filename`);
    }
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`file[${i}].sha256 invalid`);
    if (!Number.isInteger(entry.size) || entry.size < 0) throw new Error(`file[${i}].size invalid`);
    if (seen.has(entry.name)) throw new Error(`duplicate filename in inventory: ${entry.name}`);
    seen.add(entry.name);
  }
}

/** Load and validate existing inventory JSON. */
export async function loadInventory(file = INVENTORY_PATH) {
  const doc = JSON.parse(await readFile(file, 'utf8'));
  assertValidInventory(doc);
  return doc;
}

/**
 * Migrate all root Markdown files listed in the inventory to the legacy directory.
 * @returns {Promise<{migrated:Array<{name:string,sha256:string,destination:string}>,skipped:Array<{name:string,reason:string}>,errors:Array<{name:string,message:string}>}>}
 */
export async function migrateLegacy(options = {}) {
  const root = options.root ?? ROOT;
  const legacyDir = options.legacyDir ?? LEGACY_DIR;
  const inventoryPath = options.inventoryPath ?? INVENTORY_PATH;
  const dryRun = Boolean(options.dryRun);

  const doc = options.inventory
    ? (assertValidInventory(options.inventory), options.inventory)
    : await loadInventory(inventoryPath);

  const result = { migrated: [], skipped: [], errors: [] };
  const targets = options.files
    ? options.files.map((f) => (typeof f === 'string' ? f : f.name))
    : doc.files.map((f) => f.name);

  if (!dryRun) await mkdir(legacyDir, { recursive: true });

  for (const name of targets) {
    const override = typeof options.files?.find === 'function'
      ? options.files.find((f) => typeof f !== 'string' && f.name === name)
      : undefined;
    const entry = override ?? doc.files.find((f) => f.name === name);
    if (!entry) {
      result.errors.push({ name, message: 'not present in inventory' });
      continue;
    }
    const source = path.join(root, name);
    const destination = path.join(legacyDir, name);
    try {
      const srcStat = await stat(source);
      if (!srcStat.isFile()) throw new Error('source is not a regular file');
      const before = await readFile(source);
      const hash = sha256(before);
      if (hash !== entry.sha256 || before.length !== entry.size) {
        throw new Error('source hash or size differs from inventory');
      }
      try {
        const dstStat = await stat(destination);
        if (dstStat.isFile() && sha256(await readFile(destination)) === hash) {
          result.skipped.push({ name, reason: 'already migrated with matching hash' });
          continue;
        }
        throw new Error('destination already exists with different content');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (dryRun) {
        result.migrated.push({ name, sha256: hash, destination: path.relative(root, destination).replace(/\\/g, '/') });
        continue;
      }
      await rename(source, destination);
      const after = await readFile(destination);
      if (sha256(after) !== hash || after.length !== entry.size) {
        throw new Error('post-move verification failed');
      }
      result.migrated.push({ name, sha256: hash, destination: path.relative(root, destination).replace(/\\/g, '/') });
    } catch (err) {
      result.errors.push({ name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/** Build a post-migration inventory from the legacy directory. */
export async function buildLegacyInventory(options = {}) {
  const legacyDir = options.legacyDir ?? LEGACY_DIR;
  const names = (await listRootMarkdown(legacyDir)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return buildInventory({
    dir: legacyDir,
    output: options.output ?? INVENTORY_PATH,
    relativeBase: 'data/legacy/articles',
    sourceDirectory: 'data/legacy/articles',
    targetDirectory: 'data/legacy/articles',
    files: names,
  });
}

/**
 * Rewrite the read-only inventory so each entry records both its original root
 * path and its migrated legacy path, with verified post-migration hashes.
 */
export async function finalizeInventory(options = {}) {
  const root = options.root ?? ROOT;
  const legacyDir = options.legacyDir ?? LEGACY_DIR;
  const inventoryPath = options.inventoryPath ?? INVENTORY_PATH;
  const existing = await loadInventory(inventoryPath);
  const files = [];
  const errors = [];
  for (const entry of existing.files) {
    const dest = path.join(legacyDir, entry.name);
    try {
      const after = await inspectFile(dest, `data/legacy/articles/${entry.name}`);
      if (after.sha256 !== entry.sha256 || after.size !== entry.size) {
        throw new Error('hash or size mismatch after migration');
      }
      files.push({
        originalPath: entry.path,
        ...after,
        migrated: true,
      });
    } catch (err) {
      errors.push({ name: entry.name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (errors.length > 0) {
    const err = new Error(`finalizeInventory: ${errors.length} verification errors`);
    err.details = errors;
    throw err;
  }
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const doc = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    sourceDirectory: '.',
    targetDirectory: 'data/legacy/articles',
    count: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  };
  await mkdir(path.dirname(inventoryPath), { recursive: true });
  await writeFile(inventoryPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return doc;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const result = await migrateLegacy({ dryRun });
  console.log(`[migrate] ${result.migrated.length} migrated, ${result.skipped.length} skipped, ${result.errors.length} errors${dryRun ? ' (dry-run)' : ''}`);
  for (const err of result.errors) console.error(`  ! ${err.name}: ${err.message}`);
  if (result.errors.length > 0) process.exitCode = 1;
}

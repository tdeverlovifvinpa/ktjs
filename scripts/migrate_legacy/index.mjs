#!/usr/bin/env node
/**
 * Idempotent, rollback-protected legacy migration runner.
 *
 * Wraps scripts/inventory/migrate.mjs with a state ledger that records what was
 * moved, prevents partial/failed migrations from silently advancing, and offers
 * a hash-verified rollback that only restores files still untouched in the
 * legacy directory. Re-running a completed migration produces zero changes.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT,
  INVENTORY_PATH,
  LEGACY_DIR,
  buildInventory,
  inspectFile,
  listRootMarkdown,
} from '../inventory/inventory.mjs';
import { assertValidInventory, loadInventory, migrateLegacy, finalizeInventory, sha256 } from '../inventory/migrate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STATE_VERSION = 1;
export const DEFAULT_STATE_FILE = path.join(ROOT, 'data', 'metadata', 'migration-state.json');

/** Parse CLI arguments into a deterministic options object. */
export function parseArgs(argv = []) {
  const options = {
    command: 'migrate',
    dryRun: false,
    root: ROOT,
    legacyDir: LEGACY_DIR,
    inventoryPath: INVENTORY_PATH,
    stateFile: DEFAULT_STATE_FILE,
    files: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--status') options.command = 'status';
    else if (arg === '--rollback') options.command = 'rollback';
    else if (arg === '--finalize') options.command = 'finalize';
    else if (arg === '--root') options.root = path.resolve(argv[++i] ?? '.');
    else if (arg === '--legacy-dir') options.legacyDir = path.resolve(argv[++i] ?? LEGACY_DIR);
    else if (arg === '--inventory') options.inventoryPath = path.resolve(argv[++i] ?? INVENTORY_PATH);
    else if (arg === '--state-file') options.stateFile = path.resolve(argv[++i] ?? DEFAULT_STATE_FILE);
    else if (arg === '--file') {
      options.files = options.files ?? [];
      const value = argv[++i];
      if (!value) throw new Error('--file 需要一个文件名');
      options.files.push(value);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

export const USAGE = `用法: node scripts/migrate_legacy/index.mjs [命令] [选项]

命令:
  migrate (默认)  执行幂等迁移并记录状态
  --status        查看迁移状态与回滚保护检查结果
  --rollback      按哈希校验回滚已迁移文件
  --finalize      将清单升级为 v2 并记录迁移后路径

选项:
  --dry-run       仅模拟执行，不修改磁盘
  --file <名称>   仅处理指定文件（可重复）
  --root <目录>   源根目录（默认仓库根目录）
  --legacy-dir <目录> 目标目录（默认 data/legacy/articles）
  --inventory <路径>  清单路径（默认 data/inventory.json）
  --state-file <路径> 状态账本路径（默认 data/metadata/migration-state.json）
  --help, -h      显示帮助
`;

/** Load the migration state ledger; missing or corrupt state yields an empty ledger. */
export async function loadState(file = DEFAULT_STATE_FILE) {
  try {
    const doc = JSON.parse(await readFile(file, 'utf8'));
    if (doc && doc.schemaVersion === STATE_VERSION && doc.files && typeof doc.files === 'object'
      && !Array.isArray(doc.files)) {
      return doc;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new Error(`迁移状态文件无法解析 (${file}): ${err.message}`, { cause: err });
    }
  }
  return { schemaVersion: STATE_VERSION, command: 'migrate', updatedAt: null, files: {} };
}

/** Persist a state ledger atomically, avoiding writes when content is unchanged. */
export async function saveState(state, file = DEFAULT_STATE_FILE) {
  const content = `${JSON.stringify({
    schemaVersion: STATE_VERSION,
    command: state.command ?? 'migrate',
    updatedAt: state.updatedAt ?? null,
    files: Object.fromEntries(Object.keys(state.files ?? {}).sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((name) => [name, state.files[name]])),
  }, null, 2)}\n`;
  await mkdir(path.dirname(file), { recursive: true });
  const existing = await readFile(file, 'utf8').catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (existing === content) return { file, changed: false };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { file, changed: true };
}

/** Verify a file on disk matches an expected hash and size. */
async function verifyFile(absPath, sha, size) {
  try {
    const info = await stat(absPath);
    if (!info.isFile()) return '不是普通文件';
    const buf = await readFile(absPath);
    if (sha256(buf) !== sha || (size !== undefined && buf.length !== size)) return '哈希或大小不符';
    return null;
  } catch (err) {
    return err.code === 'ENOENT' ? '文件不存在' : err.message;
  }
}

/**
 * Execute an idempotent migration with rollback protection.
 * Returns `{ migrated, skipped, errors, rolledBack, status, dryRun }`.
 */
export async function runMigration(options = {}) {
  const root = options.root ?? ROOT;
  const legacyDir = options.legacyDir ?? LEGACY_DIR;
  const inventoryPath = options.inventoryPath ?? INVENTORY_PATH;
  const stateFile = options.stateFile ?? DEFAULT_STATE_FILE;
  const dryRun = Boolean(options.dryRun);
  const inventory = options.inventory
    ? (assertValidInventory(options.inventory), options.inventory)
    : await loadInventory(inventoryPath);
  const state = options.state ?? await loadState(stateFile);
  const entryByName = new Map(inventory.files.map((f) => [f.name, f]));
  const targets = options.files ?? [...entryByName.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const result = { migrated: [], skipped: [], errors: [], rolledBack: [], status: [], dryRun };
  const nextFiles = { ...state.files };

  for (const name of targets) {
    const entry = entryByName.get(name);
    if (!entry) {
      result.errors.push({ name, message: 'not present in inventory' });
      continue;
    }
    const source = path.join(root, name);
    const destination = path.join(legacyDir, name);
    const sourceErr = await verifyFile(source, entry.sha256, entry.size);
    const destinationErr = await verifyFile(destination, entry.sha256, entry.size);
    const prior = nextFiles[name];

    if (!sourceErr && destinationErr === '文件不存在') {
      const info = await stat(source);
      const conflict = prior && prior.sha256 !== entry.sha256;
      if (conflict) {
        result.errors.push({ name, message: 'migration state conflicts with inventory hash' });
        continue;
      }
      result.migrated.push({ name, sha256: entry.sha256, destination });
      nextFiles[name] = {
        originalPath: entry.path,
        sha256: entry.sha256,
        size: entry.size,
        destination: `data/legacy/articles/${name}`,
        migratedAt: prior?.migratedAt ?? null,
      };
      result.status.push({ name, state: 'pending' });
    } else if (destinationErr === null && sourceErr === '文件不存在') {
      result.skipped.push({ name, reason: 'already migrated with matching hash' });
      nextFiles[name] = prior ?? {
        originalPath: entry.path,
        sha256: entry.sha256,
        size: entry.size,
        destination: `data/legacy/articles/${name}`,
        migratedAt: null,
      };
      result.status.push({ name, state: 'migrated' });
    } else if (destinationErr === null && sourceErr === null) {
      result.skipped.push({ name, reason: 'identical copy at source and destination; manual resolution required' });
      result.errors.push({ name, message: 'duplicate source and destination with matching hash' });
      result.status.push({ name, state: 'ambiguous' });
    } else {
      result.errors.push({
        name,
        message: `rollback protection: source (${sourceErr ?? 'ok'}), destination (${destinationErr ?? 'ok'})`,
      });
      result.status.push({ name, state: 'blocked' });
    }
  }

  result.status.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  if (!dryRun && result.errors.length === 0) {
    const now = new Date().toISOString();
    for (const item of result.migrated) {
      nextFiles[item.name].migratedAt = now;
    }
    const savedState = await saveState({ ...state, command: 'migrate', updatedAt: now, files: nextFiles }, stateFile);
    result.stateSaved = savedState.changed;
    if (result.migrated.length > 0) {
      result.migration = await migrateLegacy({ root, legacyDir, inventoryPath, inventory, files: result.migrated.map((m) => m.name) });
      result.errors.push(...result.migration.errors);
    }
    if (result.errors.length === 0 && targets.length === inventory.files.length) {
      result.finalized = await finalizeInventory({ root, legacyDir, inventoryPath });
    }
  }
  return result;
}

/**
 * Roll back migrated files only when destination hashes still match the ledger.
 * Files modified after migration are never overwritten or deleted.
 */
export async function rollbackMigration(options = {}) {
  const root = options.root ?? ROOT;
  const legacyDir = options.legacyDir ?? LEGACY_DIR;
  const stateFile = options.stateFile ?? DEFAULT_STATE_FILE;
  const dryRun = Boolean(options.dryRun);
  const state = options.state ?? await loadState(stateFile);
  const names = options.files ?? Object.keys(state.files).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const result = { rolledBack: [], skipped: [], errors: [], dryRun };
  const nextFiles = { ...state.files };

  for (const name of names) {
    const entry = nextFiles[name];
    if (!entry) {
      result.errors.push({ name, message: 'not present in migration state' });
      continue;
    }
    const source = path.join(root, name);
    const destination = path.join(legacyDir, name);
    const srcErr = await verifyFile(source, entry.sha256, entry.size);
    const dstErr = await verifyFile(destination, entry.sha256, entry.size);
    if (dstErr !== null) {
      result.errors.push({ name, message: `rollback blocked: destination ${dstErr}` });
      continue;
    }
    if (srcErr === null) {
      result.skipped.push({ name, reason: 'source already restored' });
      delete nextFiles[name];
      continue;
    }
    if (srcErr !== '文件不存在') {
      result.errors.push({ name, message: `rollback blocked: source ${srcErr}` });
      continue;
    }
    if (dryRun) {
      result.rolledBack.push({ name, destination });
      continue;
    }
    await rename(destination, source);
    const restored = await verifyFile(source, entry.sha256, entry.size);
    if (restored) {
      result.errors.push({ name, message: `post-rollback verification failed: ${restored}` });
      continue;
    }
    delete nextFiles[name];
    result.rolledBack.push({ name, destination });
  }

  if (!dryRun && result.errors.length === 0) {
    const savedState = await saveState({ ...state, command: 'rollback', updatedAt: new Date().toISOString(), files: nextFiles }, stateFile);
    result.stateSaved = savedState.changed;
  }
  return result;
}

/** Inspect migration state, inventory, and root cleanliness without mutating anything. */

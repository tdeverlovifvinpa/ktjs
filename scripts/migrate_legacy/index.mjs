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

/**
 * Quarantine publishing-blocked articles with auditable decision evidence.
 *
 * Design guarantees:
 *  - Legacy article files under data/legacy/articles/ are NEVER modified, moved,
 *    or deleted. Quarantine records are additive JSON files under
 *    data/quarantined/ and reference the original path + SHA-256.
 *  - Repeated quarantine of the same original file is idempotent (same record
 *    is returned unless force is requested); conflicting records are rejected.
 *  - Blocked articles that only need human review are recorded separately as
 *    manual-review state, never written as quarantined.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentError } from '../errors.mjs';
import { classifyRiskSync } from '../risk_classifier/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_QUARANTINE_DIR = path.join(ROOT, 'data', 'quarantined');
export const QUARANTINE_RECORD_VERSION = 1;

/** Enforce a safe POSIX relative original path within data/legacy/articles/. */
export function assertOriginalPath(originalPath) {
  if (typeof originalPath !== 'string' || !/^data\/legacy\/articles\/[^/\\]+\.md$/.test(originalPath)) {
    throw new ContentError({
      code: 'INVALID_QUARANTINE_ENTRY',
      stage: 'quarantine',
      message: `无效的原始文章路径: ${String(originalPath)}`,
      hint: '原始路径必须为 data/legacy/articles/<文件名>.md',
    });
  }
  return originalPath;
}

/** Build a deterministic record ID from the original article path. */
export function quarantineRecordId(originalPath, suffix = '') {
  assertOriginalPath(originalPath);
  const hash = createHash('sha256').update(originalPath, 'utf8').digest('hex').slice(0, 12);
  const stem = path.basename(originalPath, '.md').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
  return `quarantine-${stem || 'article'}-${hash}${suffix ? `-${suffix}` : ''}`;
}

/** Build a complete quarantine / manual-review evidence record from a verdict. */

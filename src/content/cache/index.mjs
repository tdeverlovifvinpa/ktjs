/**
 * Deterministic scan cache for content validation.
 *
 * Caches per-file validation fingerprints keyed by file name + content SHA-256
 * + configuration versions. Entries are persisted as sorted JSON with atomic
 * replacement, and unchanged cache files are never rewritten. The cache is a
 * performance aid only: validation results are still computed from the same
 * deterministic pipeline and cache writes never touch legacy articles.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const CACHE_VERSION = 1;
export const DEFAULT_CACHE_DIR = path.join(ROOT, 'data', 'cache');
export const DEFAULT_CACHE_FILE = path.join(DEFAULT_CACHE_DIR, 'scan-cache.json');
export const DEFAULT_MAX_ENTRIES = 2000;

/** Stringify any JSON value with lexicographically sorted object keys. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Build a collision-resistant cache key from a file fingerprint and config versions. */
export function cacheKeyFor({
  file,
  sha256,
  mode = 'lenient',
  rulesVersion = 1,
  riskKeywordsVersion = 1,
} = {}) {
  if (typeof file !== 'string' || !file) throw new TypeError('cacheKeyFor requires a non-empty file');
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new TypeError('cacheKeyFor requires a lowercase hex SHA-256');
  }
  const payload = stableStringify({ file, sha256, mode, rulesVersion, riskKeywordsVersion });
  return createHash('sha256').update(payload).digest('hex');
}

/** Return a canonical, sorted cache document. */
export function createCacheDocument(entries = {}) {
  const sorted = {};
  for (const key of Object.keys(entries).sort((a, b) => a.localeCompare(b, 'en'))) {
    sorted[key] = entries[key];
  }
  return {
    schemaVersion: CACHE_VERSION,
    entries: sorted,
  };
}

/** Cache of per-file validation summaries with atomic, change-aware persistence. */

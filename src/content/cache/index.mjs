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
export class ScanCache {
  constructor({ file = DEFAULT_CACHE_FILE, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.file = file;
    this.maxEntries = maxEntries;
    this.entries = Object.create(null);
    this.loaded = false;
    this.dirty = false;
  }

  /** Load persisted entries; corrupt or incompatible caches are discarded safely. */
  async load() {
    try {
      const raw = await readFile(this.file, 'utf8');
      const doc = JSON.parse(raw);
      if (doc && doc.schemaVersion === CACHE_VERSION && doc.entries && typeof doc.entries === 'object'
        && !Array.isArray(doc.entries)) {
        for (const [key, entry] of Object.entries(doc.entries)) {
          if (entry && typeof entry === 'object' && typeof entry.sha256 === 'string'
            && typeof entry.file === 'string') {
            this.entries[key] = entry;
          }
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') this.entries = Object.create(null);
    }
    this.loaded = true;
    this.dirty = false;
    return this;
  }

  /** Retrieve a cached entry by key. */
  get(key) {
    return Object.prototype.hasOwnProperty.call(this.entries, key) ? this.entries[key] : null;
  }

  /** Store an entry; returns the stored key. */
  set(key, value) {
    if (typeof key !== 'string' || !key) throw new TypeError('cache key must be a non-empty string');
    if (!value || typeof value !== 'object') throw new TypeError('cache entry must be an object');
    this.entries[key] = { ...value };
    this.dirty = true;
    return key;
  }

  /** Remove stale entries beyond maxEntries, ordered by cachedAt then key. */
  prune(maxEntries = this.maxEntries) {
    const keys = Object.keys(this.entries);
    if (keys.length <= maxEntries) return 0;
    const ranked = keys.sort((a, b) => {
      const ta = String(this.entries[a].cachedAt ?? '');
      const tb = String(this.entries[b].cachedAt ?? '');
      return ta === tb ? a.localeCompare(b, 'en') : ta.localeCompare(tb, 'en');
    });
    const removeCount = keys.length - maxEntries;
    for (const key of ranked.slice(0, removeCount)) delete this.entries[key];
    this.dirty = true;
    return removeCount;
  }

  /** Clear all entries in memory. */
  clear() {
    this.entries = Object.create(null);
    this.dirty = true;
  }

  /** Write the cache atomically only when the serialized content changed. */
  async save() {
    this.prune();
    const content = `${JSON.stringify(createCacheDocument(this.entries), null, 2)}\n`;
    await mkdir(path.dirname(this.file), { recursive: true });
    let existing = null;
    try {
      existing = await readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (existing === content) {
      this.dirty = false;
      return { file: this.file, changed: false, count: Object.keys(this.entries).length };
    }
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, content, 'utf8');
      await rename(tmp, this.file);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
    this.dirty = false;
    return { file: this.file, changed: true, count: Object.keys(this.entries).length };
  }

  /** Return deterministic cache statistics. */
  stats() {
    const keys = Object.keys(this.entries);
    return {
      schemaVersion: CACHE_VERSION,
      file: this.file,
      count: keys.length,
      keys,
      dirty: this.dirty,
    };
  }
}

/** Derive compact cache entries from a validation report's results. */
export function buildCacheEntries(report, { mode = report.mode ?? 'lenient' } = {}) {
  const entries = {};
  for (const result of [...(report.results ?? [])].sort((a, b) => a.file.localeCompare(b.file, 'zh-CN'))) {
    const sha256 = result.article?.sha256;
    if (!sha256) continue;
    const key = cacheKeyFor({ file: result.file, sha256, mode });
    entries[key] = {
      file: result.file,
      sha256,
      status: result.status,
      decision: result.verdict?.decision ?? null,
      matchedRules: [...(result.verdict?.matchedRules ?? [])].sort((a, b) => a.localeCompare(b, 'en')),
      diagnosticCodes: [...new Set((result.diagnostics ?? []).map((d) => d.code))].sort((a, b) => a.localeCompare(b, 'en')),
      cachedAt: report.checkedAt ?? new Date(0).toISOString(),
    };
  }
  return entries;
}

/** Cache validation results for a report without modifying the report itself. */
export async function updateScanCache(report, options = {}) {
  const cache = options.cache instanceof ScanCache ? options.cache : new ScanCache(options);
  if (!cache.loaded) await cache.load();
  for (const [key, entry] of Object.entries(buildCacheEntries(report, options))) {
    cache.set(key, entry);
  }
  const saved = await cache.save();
  return { cache, ...saved };
}

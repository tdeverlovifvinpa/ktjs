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
export function buildQuarantineRecord({ originalPath, originalSha256, verdict, options = {} }) {
  assertOriginalPath(originalPath);
  if (typeof originalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(originalSha256)) {
    throw new ContentError({
      code: 'INVALID_QUARANTINE_ENTRY',
      stage: 'quarantine',
      file: originalPath,
      message: 'originalSha256 必须是 64 位小写十六进制字符串',
      hint: '使用原始文件字节计算 SHA-256，不得修改文章后重新计算',
    });
  }
  if (!verdict || typeof verdict !== 'object' || !['quarantine', 'manual-review', 'allow'].includes(verdict.decision)) {
    throw new ContentError({
      code: 'INVALID_QUARANTINE_ENTRY',
      stage: 'quarantine',
      file: originalPath,
      message: '判定结果缺少有效 decision',
    });
  }
  const decision = verdict.decision;
  const suffix = decision === 'manual-review' ? 'review' : 'block';
  return {
    schemaVersion: QUARANTINE_RECORD_VERSION,
    id: options.id ?? quarantineRecordId(originalPath, suffix),
    decision,
    publishBlocked: Boolean(verdict.publishBlocked),
    reviewStatus: verdict.reviewStatus,
    originalPath,
    originalSha256,
    title: options.title ?? path.basename(originalPath, '.md'),
    category: verdict.category ?? 'other',
    severity: verdict.severity ?? 'none',
    riskTags: [...(verdict.riskTags ?? [])],
    matchedRules: [...(verdict.matchedRules ?? [])],
    reasons: [...(verdict.reasons ?? [])],
    evidence: verdict.evidence ?? [],
    promotionSignalCount: verdict.promotionSignalCount ?? 0,
    warningCues: [...(verdict.warningCues ?? [])],
    subjectToManualReview: decision === 'manual-review' || Boolean(verdict.manualReviewRequired),
    quarantinedAt: options.quarantinedAt ?? new Date().toISOString().slice(0, 10),
    ...(options.notes ? { notes: options.notes } : {}),
  };
}

/** Validate the shape of an on-disk quarantine record. */
export function assertValidQuarantineRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new ContentError({ code: 'INVALID_QUARANTINE_ENTRY', stage: 'quarantine', message: '隔离记录必须是 JSON 对象' });
  }
  if (record.schemaVersion !== QUARANTINE_RECORD_VERSION) {
    throw new ContentError({ code: 'INVALID_QUARANTINE_ENTRY', stage: 'quarantine', message: '隔离记录 schemaVersion 必须为 1' });
  }
  assertOriginalPath(record.originalPath);
  if (!['quarantine', 'manual-review', 'allow'].includes(record.decision)) {
    throw new ContentError({ code: 'INVALID_QUARANTINE_ENTRY', stage: 'quarantine', message: `无效的隔离决定: ${String(record.decision)}` });
  }
  if (!/^[a-f0-9]{64}$/.test(String(record.originalSha256))) {
    throw new ContentError({ code: 'INVALID_QUARANTINE_ENTRY', stage: 'quarantine', message: '隔离记录缺少有效 originalSha256' });
  }
  for (const field of ['riskTags', 'matchedRules', 'reasons', 'evidence']) {
    if (!Array.isArray(record[field])) {
      throw new ContentError({ code: 'INVALID_QUARANTINE_ENTRY', stage: 'quarantine', message: `隔离记录 ${field} 必须是数组` });
    }
  }
  return record;
}

/**
 * Classify an in-memory article and write its evidence record when publishing
 * is blocked. For manual-review verdicts, `writeManualReview` controls whether
 * a review record is also persisted (default true for auditability).
 */
export function quarantineArticle({ originalPath, originalSha256, title, body, config, dir = DEFAULT_QUARANTINE_DIR, quarantinedAt, notes }) {
  const verdict = classifyRiskSync({ title, body }, { config, file: originalPath, decidedAt: quarantinedAt });
  const shouldPersist = verdict.decision === 'quarantine' || verdict.decision === 'manual-review';
  if (!shouldPersist) {
    return { verdict, record: null, persisted: false, filePath: null };
  }
  const record = buildQuarantineRecord({
    originalPath,
    originalSha256,
    verdict,
    options: { title, quarantinedAt, notes },
  });
  return {
    verdict,
    record,
    persisted: true,
    filePath: path.join(dir, `${record.id}.json`),
  };
}

/** Atomically write a single evidence record (temp file + rename). */
async function writeJsonAtomic(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(temp, filePath);
  } catch (err) {
    throw new ContentError({
      code: 'QUARANTINE_FAILED',
      stage: 'quarantine',
      file: path.basename(filePath),
      message: `写入隔离记录失败: ${err.message}`,
      hint: '检查目标目录权限与磁盘空间',
      details: { filePath, cause: err.code ?? err.name },
    });
  }
}

/**
 * Persist an evidence record for a blocked article without touching the article.
 * Idempotent for identical existing records; rejects conflicting decisions.
 */
export async function persistQuarantineRecord(record, options = {}) {
  assertValidQuarantineRecord(record);
  const dir = options.dir ?? DEFAULT_QUARANTINE_DIR;
  const filePath = options.filePath ?? path.join(dir, `${record.id}.json`);
  let existing = null;
  try {
    existing = JSON.parse(await readFile(filePath, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw new ContentError({
        code: 'QUARANTINE_FAILED',
        stage: 'quarantine',
        file: path.basename(filePath),
        message: `读取已有隔离记录失败: ${err.message}`,
        details: { filePath },
      });
    }
  }
  if (existing && !options.force) {
    assertValidQuarantineRecord(existing);
    if (
      existing.decision === record.decision &&
      existing.originalSha256 === record.originalSha256 &&
      existing.reviewStatus === record.reviewStatus
    ) {
      return { filePath, record: existing, created: false };
    }
    throw new ContentError({
      code: 'QUARANTINE_CONFLICT',
      stage: 'quarantine',
      file: path.basename(filePath),
      message: `隔离记录冲突: ${record.originalPath} 已存在不同的判定记录`,
      hint: '确认原文或规则未变化，必要时使用 --force 覆盖记录',
      details: { existingDecision: existing.decision, newDecision: record.decision },
    });
  }
  await writeJsonAtomic(filePath, record);
  return { filePath, record, created: true };
}

/**
 * High-level entrypoint: load an article from disk (read-only), classify it,
 * and persist the resulting evidence record when publishing is blocked.
 */
export async function quarantineFile(absPath, options = {}) {
  const { loadFile } = await import('../loader/index.mjs');
  const { parseContent } = await import('../parser/index.mjs');
  const loaded = await loadFile(absPath, options);
  const originalPath = `data/legacy/articles/${loaded.name}`;
  const parsed = parseContent(loaded, options);
  const staged = quarantineArticle({
    originalPath,
    originalSha256: loaded.sha256,
    title: parsed.title || parsed.heading || path.basename(loaded.name, '.md'),
    body: [parsed.heading, parsed.body].filter(Boolean).join('\n'),
    config: options.config,
    dir: options.dir ?? DEFAULT_QUARANTINE_DIR,
    quarantinedAt: options.quarantinedAt,
    notes: options.notes,
  });
  if (!staged.persisted) {
    return { ...staged, filePath: null, created: false };
  }
  const saved = await persistQuarantineRecord(staged.record, { dir: options.dir, force: options.force });
  return { ...staged, ...saved };
}

export default quarantineArticle;

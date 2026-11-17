/**
 * Unified validation core.
 *
 * Combines loading, parsing, normalization, risk classification, and
 * quarantine-record auditing into one deterministic pipeline that produces
 * structured diagnostics with stable error codes, file paths, and line/column
 * locations. No legacy article is ever mutated.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContentRules } from '../schema/index.mjs';
import { loadRiskKeywords, classifyRiskSync } from '../risk_classifier/index.mjs';
export { DEFAULT_QUARANTINE_DIR } from '../quarantine/index.mjs';
import { assertValidQuarantineRecord, DEFAULT_QUARANTINE_DIR } from '../quarantine/index.mjs';
import { processFile } from '../index.mjs';
import {
  createDiagnostic,
  diagnosticFromError,
  isBlockingIssue,
  ERROR_CODES,
} from '../../errors/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_ARTICLES_DIR = path.join(ROOT, 'data', 'legacy', 'articles');
export const DEFAULT_REPORTS_DIR = path.join(ROOT, 'data', 'reports');
export const VALIDATOR_VERSION = 1;

export const VALIDATION_MODES = Object.freeze(['lenient', 'strict']);

/** Normalize mode aliases so both --strict and --mode=strict work. */
export function resolveMode(options = {}) {
  if (options.strict === true) return 'strict';
  if (options.mode === 'strict') return 'strict';
  if (options.mode === undefined || options.mode === 'lenient') return 'lenient';
  throw new Error(`不支持的校验模式: ${options.mode}（仅支持 lenient 或 strict）`);
}

/** Find the 1-based line and column of the first evidence match in article text. */
export function locateEvidence(text, needle) {
  if (typeof text !== 'string' || typeof needle !== 'string' || !needle) return null;
  const normalizedText = text.normalize('NFKC');
  const normalizedNeedle = needle.normalize('NFKC');
  const index = normalizedText.indexOf(normalizedNeedle);
  if (index < 0) return null;
  const before = normalizedText.slice(0, index);
  const lines = before.split(/\r\n|\n|\r/);
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/** Find the first locatable evidence position for a risk verdict in an article. */
export function locateRiskverdict(article, verdict) {
  const text = [article.title, article.heading, article.body].filter(Boolean).join('\n');
  for (const category of verdict.evidence ?? []) {
    for (const item of category.evidence?.keywords ?? []) {
      const found = locateEvidence(text, item.term);
      if (found) return found;
    }
    for (const item of category.evidence?.combinations ?? []) {
      const terms = item.terms ?? [];
      const first = terms.map((term) => locateEvidence(text, term)).find(Boolean);
      if (first) return first;
    }
  }
  return { line: 1, column: 1 };
}

/** Collect .md files in deterministic order. */
export async function listArticleFiles(dir = DEFAULT_ARTICLES_DIR) {
  const info = await stat(dir).catch(() => null);
  if (!info || !info.isDirectory()) {
    throw new Error(`目标目录不存在或不是目录: ${dir}`);
  }
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** Read on-disk quarantine records and validate their structural integrity. */
export async function inspectQuarantineRecords(dir = DEFAULT_QUARANTINE_DIR, options = {}) {
  const records = [];
  const diagnostics = [];
  const info = await stat(dir).catch(() => null);
  if (!info || !info.isDirectory()) return { records, diagnostics };

  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const shaByPath = options.shaByPath ?? new Map();

  for (const name of files) {
    const abs = path.join(dir, name);
    let raw;
    try {
      raw = await readFile(abs, 'utf8');
    } catch (err) {
      diagnostics.push(diagnosticFromError(err, { file: name, stage: 'quarantine', code: 'QUARANTINE_RECORD_INVALID' }));
      continue;
    }
    try {
      const record = JSON.parse(raw);
      assertValidQuarantineRecord(record);
      records.push({ file: name, ...record });
      const expected = shaByPath.get(record.originalPath);
      if (expected && expected !== record.originalSha256) {
        diagnostics.push(createDiagnostic({
          code: 'QUARANTINE_RECORD_STALE',
          stage: 'quarantine',
          message: `隔离记录 SHA-256 与当前原文不一致: ${record.originalPath}`,
          file: name,
          hint: '原文可能已变更，请重新执行风险判定并生成隔离记录',
          details: { originalPath: record.originalPath, expected, actual: record.originalSha256 },
        }));
      }
    } catch (err) {
      const message = err instanceof SyntaxError ? `隔离记录 JSON 无效: ${err.message}` : err.message;
      diagnostics.push(createDiagnostic({
        code: 'QUARANTINE_RECORD_INVALID',
        stage: 'quarantine',
        message,
        file: name,
        hint: '检查隔离记录格式或使用 quarantine 命令重新生成',
        details: { cause: err instanceof SyntaxError ? 'SyntaxError' : err.name },
      }));
    }
  }
  return { records, diagnostics };
}

/**
 * Validate a single article into a structured result plus diagnostics.
 * @param {string} absPath
 * @param {object} context Loaded rules, risk config, mode, and hash map.
 */
export async function validateArticle(absPath, context = {}) {
  const file = path.basename(absPath);
  const diagnostics = [];
  const baseOptions = { rules: context.rules, riskKeywords: { config: context.riskKeywords } };
  let article;
  try {
    article = await processFile(absPath, baseOptions);
  } catch (err) {
    diagnostics.push(diagnosticFromError(err, { file, stage: 'validator' }));
    return {
      file,
      status: 'failed',
      article: null,
      verdict: null,
      diagnostics,
      blocking: diagnostics.some((d) => isBlockingIssue(d, context)),
    };
  }

  if (context.shaByPath instanceof Map) {
    context.shaByPath.set(`data/legacy/articles/${article.fileName}`, article.sha256);
  }

  const verdict = article.risk ?? classifyRiskSync(
    { title: article.title, body: [article.heading, article.body].filter(Boolean).join('\n') },
    { config: context.riskKeywords, file: article.fileName, decidedAt: context.decidedAt },
  );

  const location = locateRiskverdict(article, verdict);
  const riskDiag = (code, message, extra = {}) => createDiagnostic({
    code,
    stage: 'risk-classifier',
    severity: 'error',
    message,
    file,
    line: location.line,
    column: location.column,
    hint: extra.hint ?? null,
    strictOnly: extra.strictOnly ?? false,
    details: {
      decision: verdict.decision,
      severity: verdict.severity,
      category: verdict.category,
      matchedRules: verdict.matchedRules,
      ...(extra.details ?? {}),
    },
  });

  if (verdict.decision === 'quarantine') {
    diagnostics.push(riskDiag(
      'HIGH_RISK_UNRESOLVED',
      `命中高风险发布阻断规则: ${verdict.matchedRules.join('、') || verdict.reasons[0]}`,
      { hint: '高风险内容必须隔离或移除后才允许发布' },
    ));
  } else if (verdict.decision === 'manual-review') {
    diagnostics.push(riskDiag(
      'MANUAL_REVIEW_REQUIRED',
      `需要人工复核: ${verdict.reasons[0]}`,
      { strictOnly: true, hint: '使用 --strict 模式可在 CI 中阻断待人工复核条目' },
    ));
  }

  for (const change of article.changes ?? []) {
    diagnostics.push(createDiagnostic({
      code: 'ARTICLE_INVALID',
      stage: change.stage ?? 'normalizer',
      severity: 'warning',
      message: `内容已归一化: ${change.message ?? change.code ?? '格式调整'}`,
      file,
      hint: '原始文件未修改，仅输出规范化描述符',
      details: { change },
    }));
  }

  const status = verdict.decision === 'quarantine'
    ? 'quarantined'
    : verdict.decision === 'manual-review'
      ? 'manual-review'
      : 'valid';

  return {
    file,
    status,
    article,
    verdict,
    diagnostics,
    blocking: diagnostics.some((d) => isBlockingIssue(d, context)),
  };
}

/**
 * Run the unified validation core over an article directory or explicit file list.
 * @param {object} [options]
 * @param {string} [options.dir] Article directory
 * @param {string[]} [options.files] Explicit filenames or absolute paths
 * @param {number|null} [options.limit] Maximum number of files to check
 * @param {boolean} [options.strict] Strict mode (unresolved manual-review blocks)
 * @param {'lenient'|'strict'} [options.mode] Mode alias
 * @param {boolean} [options.includeQuarantine] Audit quarantine records too
 * @param {string} [options.quarantineDir] Quarantine record directory
 * @param {object} [options.rules] Preloaded content rules
 * @param {object} [options.riskKeywords] Preloaded risk keyword config
 */
export async function validateContent(options = {}) {
  const mode = resolveMode(options);
  const strict = mode === 'strict';
  const context = {
    rules: options.rules ?? await loadContentRules(),
    riskKeywords: options.riskKeywords ?? await loadRiskKeywords(),
    strict,
    mode,
    decidedAt: options.decidedAt,
    shaByPath: new Map(),
  };
  const dir = options.dir ?? DEFAULT_ARTICLES_DIR;
  const targets = options.files ?? await listArticleFiles(dir);
  const selected = options.limit === null || options.limit === undefined
    ? targets
    : targets.slice(0, options.limit);

  const results = [];
  const diagnostics = [];
  for (const name of selected) {
    const abs = path.isAbsolute(name) ? name : path.join(dir, name);
    const result = await validateArticle(abs, context);
    results.push(result);
    diagnostics.push(...result.diagnostics);
  }

  let quarantineRecords = [];
  if (options.includeQuarantine !== false) {
    const audit = await inspectQuarantineRecords(
      options.quarantineDir ?? DEFAULT_QUARANTINE_DIR,
      { shaByPath: context.shaByPath },
    );
    quarantineRecords = audit.records;
    diagnostics.push(...audit.diagnostics);
  }

  const blocking = diagnostics.filter((d) => isBlockingIssue(d, context));
  const summary = {
    total: results.length,
    valid: results.filter((r) => r.status === 'valid').length,
    quarantined: results.filter((r) => r.status === 'quarantined').length,
    manualReview: results.filter((r) => r.status === 'manual-review').length,
    failed: results.filter((r) => r.status === 'failed').length,
    normalized: results.filter((r) => (r.article?.changes?.length ?? 0) > 0).length,
    errors: diagnostics.filter((d) => d.severity === 'error').length,
    warnings: diagnostics.filter((d) => d.severity === 'warning').length,
    blocking: blocking.length,
    quarantineRecords: quarantineRecords.length,
  };

  return {
    schemaVersion: VALIDATOR_VERSION,
    command: 'check',
    mode,
    strict,
    checkedAt: new Date().toISOString(),
    directory: dir,
    summary,
    passed: blocking.length === 0,
    results,
    diagnostics,
    quarantineRecords,
    errorCodes: Object.keys(ERROR_CODES),
  };
}

export default validateContent;

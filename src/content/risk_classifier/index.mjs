/**
 * High-risk publishing classifier.
 *
 * Detects illegal lottery promotion, mentor guaranteed-profit schemes, platform
 * registration / withdrawal-failure lures, and external-link promotion from
 * article title + body text. Warning / anti-fraud educational articles are
 * separated out for manual review instead of automatic quarantine.
 *
 * Every verdict carries a stable decision, publishBlocked flag, reviewStatus,
 * riskTags, and human-readable reasons (matched rules, keyword evidence, and
 * override notices). The classifier is pure: no filesystem writes, no article
 * mutation.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentError } from '../errors.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_RISK_KEYWORDS_PATH = path.join(ROOT, 'config', 'risk-keywords.json');

const ACTION_FALLBACK = Object.freeze({
  quarantine: { publishBlocked: true, reviewStatus: 'quarantined', manualReviewRequired: false },
  'manual-review': { publishBlocked: true, reviewStatus: 'in-review', manualReviewRequired: true },
  allow: { publishBlocked: false, reviewStatus: 'pending', manualReviewRequired: false },
});

const DEFAULT_NORMALIZATION = Object.freeze({
  caseInsensitive: true,
  stripZeroWidth: true,
  foldFullWidth: true,
  collapseWhitespace: true,
  maxTextChars: 200000,
});

/** Deep-freeze a plain JSON value to keep loaded keyword rules immutable. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Validate the structure of a risk keyword configuration document. */
export function assertValidRiskKeywords(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new ContentError({
      code: 'INVALID_RISK_KEYWORDS',
      stage: 'risk-classifier',
      message: '风险关键词配置必须是 JSON 对象',
      hint: '检查 config/risk-keywords.json 的顶层结构',
    });
  }
  if (config.schemaVersion !== 1) {
    throw new ContentError({
      code: 'INVALID_RISK_KEYWORDS',
      stage: 'risk-classifier',
      message: '风险关键词配置 schemaVersion 必须为 1',
    });
  }
  if (!Array.isArray(config.categories) || config.categories.length === 0) {
    throw new ContentError({
      code: 'INVALID_RISK_KEYWORDS',
      stage: 'risk-classifier',
      message: '风险关键词配置缺少非空 categories 数组',
    });
  }
  const ids = new Set();
  const allowedActions = new Set(['quarantine', 'manual-review', 'allow']);
  for (const [index, category] of config.categories.entries()) {
    const label = `categories[${index}]`;
    if (!category || typeof category !== 'object' || Array.isArray(category)) {
      throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label} 必须是对象` });
    }
    if (typeof category.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(category.id) || ids.has(category.id)) {
      throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.id 无效或重复` });
    }
    ids.add(category.id);
    if (!allowedActions.has(category.action)) {
      throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.action 无效: ${String(category.action)}` });
    }
    if (!Number.isFinite(category.priority)) {
      throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.priority 必须是数字` });
    }
    for (const field of ['keywords', 'combinations', 'riskTags']) {
      if (!Array.isArray(category[field])) {
        throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.${field} 必须是数组` });
      }
    }
    for (const kw of category.keywords) {
      if (typeof kw !== 'string' || !kw.trim()) {
        throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.keywords 只能包含非空字符串` });
      }
    }
    for (const combo of category.combinations) {
      if (!Array.isArray(combo) || combo.length < 2 || combo.some((t) => typeof t !== 'string' || !t.trim())) {
        throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.combinations 必须为至少 2 个非空词的数组` });
      }
    }
    if (category.riskTags.some((tag) => typeof tag !== 'string' || !tag.trim())) {
      throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: `${label}.riskTags 只能包含非空字符串` });
    }
  }
  if (config.promotionSignals !== undefined && !Array.isArray(config.promotionSignals)) {
    throw new ContentError({ code: 'INVALID_RISK_KEYWORDS', stage: 'risk-classifier', message: 'promotionSignals 必须是数组' });
  }
  return config;
}

/** Load and validate the risk keyword rules from disk. */
export async function loadRiskKeywords(filePath = DEFAULT_RISK_KEYWORDS_PATH) {
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    throw new ContentError({
      code: 'INVALID_RISK_KEYWORDS',
      stage: 'risk-classifier',
      message: `无法读取风险关键词配置: ${err.message}`,
      hint: `确认 ${filePath} 存在且可读`,
      details: { filePath, cause: err.code ?? err.name },
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ContentError({
      code: 'INVALID_RISK_KEYWORDS',
      stage: 'risk-classifier',
      message: `风险关键词配置 JSON 无效: ${err.message}`,
      details: { filePath },
    });
  }
  return deepFreeze(assertValidRiskKeywords(parsed));
}

/**
 * Normalize text so obfuscated keywords (full-width characters, zero-width
 * separators, mixed case, unusual whitespace) are still matched reliably.
 */
export function normalizeRiskText(text, options = {}) {
  const cfg = { ...DEFAULT_NORMALIZATION, ...(options.normalization ?? {}) };
  if (typeof text !== 'string') return '';
  let out = text.normalize('NFKC');
  if (cfg.stripZeroWidth) {
    // U+200B..U+200F, U+FEFF, U+2060..U+206F, U+00AD soft hyphen
    out = out.replace(/[\u00ad\u200b-\u200f\u2060-\u206f\ufeff]/g, '');
  }
  if (!cfg.foldFullWidth) {
    // Caller opted out of NFKC width folding: restore full-width ASCII range.
    out = out.replace(/[\x21-\x7e]/g, (ch) => String.fromCodePoint(ch.codePointAt(0) + 0xfee0));
  }
  if (cfg.collapseWhitespace) out = out.replace(/\s+/g, ' ');
  if (cfg.caseInsensitive) out = out.toLowerCase();
  return out;
}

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

/** Combine title and body into a single text field with optional weighting. */
export function combineArticleText(input) {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const title = typeof input.title === 'string' ? input.title : '';
  const body = typeof input.body === 'string' ? input.body
    : typeof input.content === 'string' ? input.content
      : typeof input.text === 'string' ? input.text : '';
  return title && body ? `${title}\n${body}` : title || body;
}

/** Build a short, single-line snippet around the first occurrence of a needle. */
export function makeSnippet(text, needle, maxChars = 80) {
  const limit = Math.max(16, Math.min(400, Number(maxChars) || 80));
  const at = text.indexOf(needle);
  if (at < 0) return text.slice(0, limit).replace(/\s+/g, ' ').trim();
  const start = Math.max(0, at - Math.floor((limit - needle.length) / 2));
  return text.slice(start, start + limit).replace(/\s+/g, ' ').trim();
}

function uniqueStrings(values) {
  return [...new Set(values.filter((v) => typeof v === 'string' && v))];
}

/**
 * Evaluate a single category against normalized text and return matched
 * evidence (keywords and AND-combinations).
 */
export function matchCategory(category, normalizedText, options = {}) {
  const snippetChars = options.maxSnippetChars ?? options.quarantine?.maxSnippetChars ?? 80;
  const maxEvidence = options.maxEvidencePerCategory ?? options.quarantine?.maxEvidencePerCategory ?? 3;
  const keywords = [];
  for (const rawKeyword of category.keywords ?? []) {
    const needle = normalizeRiskText(rawKeyword, options);
    if (needle && normalizedText.includes(needle) && keywords.length < maxEvidence) {
      keywords.push({ term: rawKeyword, snippet: makeSnippet(normalizedText, needle, snippetChars) });
    }
  }
  const combinations = [];
  for (const combo of category.combinations ?? []) {
    const terms = combo.map((t) => normalizeRiskText(t, options));
    if (terms.every((needle) => needle && normalizedText.includes(needle))) {
      combinations.push({
        terms: [...combo],
        snippet: makeSnippet(normalizedText, terms[0], snippetChars),
      });
      if (combinations.length >= maxEvidence) break;
    }
  }
  const matched = keywords.length > 0 || combinations.length > 0;
  return {
    id: category.id,
    label: category.label ?? category.id,
    action: category.action,
    severity: category.severity ?? 'medium',
    priority: category.priority ?? 0,
    category: category.category ?? 'other',
    riskTags: [...(category.riskTags ?? [])],
    matched,
    evidence: {
      keywords,
      combinations,
      keywordCount: keywords.length,
      combinationCount: combinations.length,
    },
    // Used internally to assess warning-article override.
    _allTerms: {
      keywords: (category.keywords ?? []).map((k) => normalizeRiskText(k, options)),
      combinations: (category.combinations ?? []).map((c) => c.map((t) => normalizeRiskText(t, options))),
    },
  };
}

/** Count how many distinct promotion signals are present in the text. */
export function countPromotionSignals(config, normalizedText, options = {}) {
  const signals = config.promotionSignals ?? [];
  let count = 0;
  for (const signal of signals) {
    const needle = normalizeRiskText(signal, options);
    if (needle && normalizedText.includes(needle)) count += 1;
  }
  return count;
}

/**
 * Detect whether the text is an anti-fraud warning / educational article.
 * Warning articles must contain a clear warning cue and must not be dominated
 * by promotional call-to-action language.
 */
export function looksLikeWarning(config, normalizedText, options = {}) {
  const warningCategory = (config.categories ?? []).find((c) => c.id === 'fraud-warning');
  const warningCues = uniqueStrings([
    ...(warningCategory?.keywords ?? []),
    ...(warningCategory?.combinations ?? []).flat(),
  ]).map((cue) => normalizeRiskText(cue, options));
  const hitCues = warningCues.filter((cue) => cue && normalizedText.includes(cue));
  if (hitCues.length === 0) return { isWarning: false, cues: [], promotionSignalCount: 0 };
  const promotionSignalCount = countPromotionSignals(config, normalizedText, options);
  return {
    isWarning: promotionSignalCount < 2,
    cues: hitCues.slice(0, 5),
    promotionSignalCount,
  };
}

/**
 * Classify article text and produce a publish decision with full rationale.
 *
 * @param {object|string} input Article text or `{ title, body }`.
 * @param {object} [options]
 * @param {object} [options.config] Preloaded risk keyword configuration.
 * @param {string} [options.configPath] Path to load configuration from.
 * @param {string} [options.file] Article filename/path for diagnostics.
 * @returns {Promise<object>}
 */
export async function classifyRisk(input, options = {}) {
  const config = options.config
    ? assertValidRiskKeywords(options.config)
    : await loadRiskKeywords(options.configPath ?? DEFAULT_RISK_KEYWORDS_PATH);
  return classifyRiskSync(input, { ...options, config });
}

/** Synchronous variant for callers holding an already-loaded configuration. */
export function classifyRiskSync(input, options = {}) {
  const config = assertValidRiskKeywords(options.config);
  const normalization = { ...DEFAULT_NORMALIZATION, ...(config.normalization ?? {}), ...(options.normalization ?? {}) };
  const limits = { ...config.quarantine, ...(options.quarantine ?? {}) };
  const maxTextChars = normalization.maxTextChars;
  const rawText = combineArticleText(input);
  const normalizedText = normalizeRiskText(rawText, { normalization });
  if (!normalizedText.trim()) {
    throw new ContentError({
      code: 'RISK_TEXT_EMPTY',
      stage: 'risk-classifier',
      file: options.file ?? null,
      message: '风险判定文本为空',
      hint: '需要提供非空标题或正文',
    });
  }
  if (typeof maxTextChars === 'number' && normalizedText.length > maxTextChars) {
    throw new ContentError({
      code: 'RISK_TEXT_TOO_LARGE',
      stage: 'risk-classifier',
      file: options.file ?? null,
      message: `风险判定文本超过上限: ${normalizedText.length} > ${maxTextChars} 字符`,
      hint: '拆分文章后重新判定',
      details: { length: normalizedText.length, maxTextChars },
    });
  }

  const evalOptions = { normalization, quarantine: limits };
  const matched = (config.categories ?? [])
    .map((category) => matchCategory(category, normalizedText, evalOptions))
    .filter((result) => result.matched)
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  const quarantineMatches = matched.filter((m) => m.action === 'quarantine');
  const warning = looksLikeWarning(config, normalizedText, evalOptions);
  const promotionSignalCount = warning.promotionSignalCount;
  const riskTags = uniqueStrings(matched.flatMap((m) => m.riskTags));
  const reasons = [];
  let decision;
  let action;

  if (quarantineMatches.length > 0) {
    if (warning.isWarning && promotionSignalCount < 2) {
      decision = 'manual-review';
      action = 'manual-review';
      reasons.push(`命中风险类别 ${quarantineMatches.map((m) => `${m.id}(${m.label})`).join('、')}，但检测到欺诈风险提示词 ${warning.cues.join('、')} 且推广信号数 ${promotionSignalCount} < 2，保留人工复核而非直接隔离`);
    } else {
      decision = 'quarantine';
      action = 'quarantine';
      reasons.push(`命中发布阻断风险类别: ${quarantineMatches.map((m) => `${m.id}(${m.label})`).join('、')}`);
      if (warning.cues.length > 0) {
        reasons.push(`同时出现提示类词 ${warning.cues.join('、')}，但推广信号数达到 ${promotionSignalCount}，判定为伪装警示的推广内容`);
      }
    }
  } else if (warning.isWarning) {
    decision = 'manual-review';
    action = 'manual-review';
    reasons.push(`检测到欺诈风险提示词 ${warning.cues.join('、')}，保留为人工复核并记录判定依据`);
  } else {
    decision = 'allow';
    action = 'allow';
    reasons.push('未命中高风险关键词或组合规则');
  }

  for (const match of matched.slice(0, 5)) {
    const kw = match.evidence.keywords.map((e) => e.term).join('、');
    const combo = match.evidence.combinations.map((e) => e.terms.join('+')).join('、');
    const parts = [kw && `关键词[${kw}]`, combo && `组合[${combo}]`].filter(Boolean).join('；');
    if (parts) reasons.push(`${match.id}: ${parts}`);
  }

  const decisionRule = ACTION_FALLBACK[action];
  const decisionConfig = { ...decisionRule, ...(config.decisions?.[action] ?? {}) };
  const evidence = matched.map(({ _allTerms, ...rest }) => rest);

  return {
    schemaVersion: 1,
    decidedAt: options.decidedAt ?? new Date().toISOString().slice(0, 10),
    file: options.file ?? null,
    decision,
    action,
    publishBlocked: decisionConfig.publishBlocked,
    reviewStatus: decisionConfig.reviewStatus,
    manualReviewRequired: decisionConfig.manualReviewRequired,
    category: quarantineMatches[0]?.category ?? (decision === 'manual-review' ? 'informational' : 'other'),
    riskTags,
    severity: quarantineMatches[0]?.severity ?? (decision === 'manual-review' ? 'low' : 'none'),
    promotionSignalCount,
    warningCues: warning.cues,
    matchedRules: matched.map((m) => m.id),
    evidence,
    reasons,
  };
}

export default classifyRisk;

/**
 * Load and access configurable content classification / source rules.
 *
 * The rules file is the single source of truth for allowed enum values,
 * field limits, and heuristic classification hints. Metadata validation
 * never mutates legacy article content.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_RULES_PATH = path.join(ROOT, 'config', 'content-rules.json');
export const DEFAULT_SCHEMA_PATH = path.join(ROOT, 'schemas', 'article.schema.json');

/** Fields that must be present and non-empty in every sidecar record. */
export const REQUIRED_FIELDS = Object.freeze([
  'schemaVersion',
  'id',
  'title',
  'source',
  'category',
  'riskTags',
  'reviewStatus',
  'originalPath',
  'originalSha256',
  'capturedAt',
]);

/** All permitted top-level properties of a sidecar record. */
export const ALLOWED_FIELDS = Object.freeze([
  ...REQUIRED_FIELDS,
  'reviewedAt',
  'notes',
]);

/** Deep-freeze a plain JSON value so loaded rules cannot be mutated accidentally. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Validate the shape of a loaded rules document. */
export function assertValidRules(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    throw new TypeError('content rules must be an object');
  }
  if (rules.schemaVersion !== 1) {
    throw new Error('content rules schemaVersion must be 1');
  }
  if (!rules.enums || typeof rules.enums !== 'object') {
    throw new Error('content rules missing enums');
  }
  for (const key of ['sources', 'categories', 'riskTags', 'reviewStatuses']) {
    const values = rules.enums[key];
    if (!Array.isArray(values) || values.length === 0 || values.some((v) => typeof v !== 'string' || !v.trim())) {
      throw new Error(`content rules enums.${key} must be a non-empty string array`);
    }
    if (new Set(values).size !== values.length) {
      throw new Error(`content rules enums.${key} contains duplicates`);
    }
  }
  for (const key of ['sourceRules', 'classificationRules']) {
    if (!Array.isArray(rules[key])) throw new Error(`content rules ${key} must be an array`);
  }
  return rules;
}

/** Load and validate rules from disk. */
export async function loadContentRules(filePath = DEFAULT_RULES_PATH) {
  const raw = await readFile(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`invalid content rules JSON at ${filePath}: ${err.message}`, { cause: err });
  }
  return deepFreeze(assertValidRules(parsed));
}

/** Synchronous variant for callers that already hold a parsed rules object. */
export function resolveRules(rules) {
  return rules ? assertValidRules(rules) : null;
}

/** Build a Set-based enum lookup from rules, falling back to JSON Schema enums. */
export function enumSets(rules) {
  if (rules) {
    return {
      sources: new Set(rules.enums.sources),
      categories: new Set(rules.enums.categories),
      riskTags: new Set(rules.enums.riskTags),
      reviewStatuses: new Set(rules.enums.reviewStatuses),
    };
  }
  return null;
}

/** Find the source rule matching a given source value, if any. */
export function findSourceRule(rules, source) {
  return rules?.sourceRules?.find((r) => r.source === source) ?? null;
}

/**
 * Suggest a category, risk tags, and review status from article text.
 * Used only to propose sidecar values; never rewrites the article file.
 */
export function classifyText(rules, text) {
  const body = typeof text === 'string' ? text : '';
  for (const rule of rules?.classificationRules ?? []) {
    if (rule.patterns.some((pattern) => body.includes(pattern))) {
      return {
        ruleId: rule.id,
        category: rule.category,
        riskTags: [...rule.riskTags],
        reviewStatus: rule.reviewStatus,
      };
    }
  }
  return null;
}

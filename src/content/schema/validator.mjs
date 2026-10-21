/**
 * Strict validation for sidecar article metadata.
 *
 * Design guarantees:
 *  - Validates only JSON metadata objects; never opens, writes, or deletes legacy articles.
 *  - Enforces required fields, allowed keys, enum values from config/content-rules.json,
 *    duplicate IDs, duplicate original paths, hash format, and real calendar dates.
 *  - Collects all issues with stable codes and JSON paths instead of throwing on the first error.
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ALLOWED_FIELDS,
  REQUIRED_FIELDS,
  DEFAULT_RULES_PATH,
  DEFAULT_SCHEMA_PATH,
  enumSets,
  loadContentRules,
  resolveRules,
} from './rules.mjs';

export const SCHEMA_VERSION = 1;
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
export const ORIGINAL_PATH_PATTERN = /^data\/legacy\/articles\/[^/\\]+\.md$/;
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
export const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse a strict YYYY-MM-DD calendar date; rejects impossible dates like 2026-02-30. */
export function parseCalendarDate(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/** Validate an ISO-8601 instant or date string as used by inventory.generatedAt. */
export function isIsoDateLike(value) {
  if (typeof value !== 'string') return false;
  if (parseCalendarDate(value)) return true;
  return !Number.isNaN(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T/.test(value);
}

function makeIssue(code, fieldPath, message, extra = {}) {
  return { code, path: fieldPath, message, ...extra };
}

/** Validate a single sidecar metadata object against the rules/schema. */
export function validateMetadata(record, options = {}) {
  const rules = resolveRules(options.rules);
  const sets = enumSets(rules);
  const limits = rules?.limits ?? {};
  const titleMax = limits.titleMaxLength ?? 200;
  const notesMax = limits.notesMaxLength ?? 2000;
  const maxRiskTags = limits.maxRiskTags ?? 10;
  const issues = [];

  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return {
      valid: false,
      issues: [makeIssue('NOT_AN_OBJECT', '$', 'metadata record must be a JSON object')],
    };
  }

  for (const field of Object.keys(record)) {
    if (!ALLOWED_FIELDS.includes(field)) {
      issues.push(makeIssue('UNKNOWN_FIELD', field, `unknown field: ${field}`));
    }
  }
  for (const field of REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field) || record[field] === undefined || record[field] === null) {
      issues.push(makeIssue('MISSING_METADATA', field, `missing required field: ${field}`));
    }
  }
  // Continue checking present fields so callers receive a complete issue report.

  if (record.schemaVersion !== undefined && record.schemaVersion !== null) {
    if (!Number.isInteger(record.schemaVersion) || record.schemaVersion !== SCHEMA_VERSION) {
      issues.push(makeIssue('INVALID_SCHEMA_VERSION', 'schemaVersion', `schemaVersion must be ${SCHEMA_VERSION}`));
    }
  }

  if (record.id !== undefined && record.id !== null) {
    if (typeof record.id !== 'string' || !ID_PATTERN.test(record.id)) {
      issues.push(makeIssue('INVALID_ID', 'id', 'id must match ^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$'));
    }
  }

  if (record.title !== undefined && record.title !== null) {
    if (typeof record.title !== 'string' || record.title.trim().length === 0) {
      issues.push(makeIssue('INVALID_TITLE', 'title', 'title must be a non-empty string'));
    } else if (record.title.length > titleMax) {
      issues.push(makeIssue('INVALID_TITLE', 'title', `title must be at most ${titleMax} characters`));
    }
  }

  const enumChecks = [
    ['source', 'sources', 'INVALID_ENUM'],
    ['category', 'categories', 'INVALID_ENUM'],
    ['reviewStatus', 'reviewStatuses', 'INVALID_ENUM'],
  ];
  for (const [field, setKey, code] of enumChecks) {
    const value = record[field];
    if (value === undefined || value === null) continue;
    const allowed = sets ? sets[setKey] : new Set(loadSchemaEnums()[`${field}Enums`]);
    if (typeof value !== 'string' || !allowed.has(value)) {
      issues.push(makeIssue(code, field, `invalid ${field}: ${String(value)}`, { allowed: [...allowed] }));
    }
  }

  if (record.riskTags !== undefined && record.riskTags !== null) {
    if (!Array.isArray(record.riskTags)) {
      issues.push(makeIssue('INVALID_RISK_TAGS', 'riskTags', 'riskTags must be an array'));
    } else {
      const allowedTags = sets ? sets.riskTags : new Set(loadSchemaEnums().riskTags);
      const seen = new Set();
      if (record.riskTags.length > maxRiskTags) {
        issues.push(makeIssue('INVALID_RISK_TAGS', 'riskTags', `riskTags must contain at most ${maxRiskTags} entries`));
      }
      record.riskTags.forEach((tag, index) => {
        const fieldPath = `riskTags[${index}]`;
        if (typeof tag !== 'string' || !allowedTags.has(tag)) {
          issues.push(makeIssue('INVALID_ENUM', fieldPath, `invalid risk tag: ${String(tag)}`, { allowed: [...allowedTags] }));
        } else if (seen.has(tag)) {
          issues.push(makeIssue('DUPLICATE_RISK_TAG', fieldPath, `duplicate risk tag: ${tag}`));
        }
        seen.add(tag);
      });
    }
  }

  if (record.originalPath !== undefined && record.originalPath !== null) {
    if (typeof record.originalPath !== 'string' || !ORIGINAL_PATH_PATTERN.test(record.originalPath)) {
      issues.push(makeIssue('INVALID_ORIGINAL_PATH', 'originalPath', 'originalPath must be data/legacy/articles/<name>.md'));
    }
  }

  if (record.originalSha256 !== undefined && record.originalSha256 !== null) {
    if (typeof record.originalSha256 !== 'string' || !SHA256_PATTERN.test(record.originalSha256)) {
      issues.push(makeIssue('INVALID_SHA256', 'originalSha256', 'originalSha256 must be a lowercase 64-char hex SHA-256'));
    }
  }

  const captured = parseCalendarDate(record.capturedAt);
  if (record.capturedAt !== undefined && record.capturedAt !== null && !captured) {
    issues.push(makeIssue('INVALID_DATE', 'capturedAt', `invalid date: ${String(record.capturedAt)} (expected valid YYYY-MM-DD)`));
  }
  if (record.reviewedAt !== undefined && record.reviewedAt !== null) {
    const reviewed = parseCalendarDate(record.reviewedAt);
    if (!reviewed) {
      issues.push(makeIssue('INVALID_DATE', 'reviewedAt', `invalid date: ${String(record.reviewedAt)} (expected valid YYYY-MM-DD)`));
    } else if (captured && reviewed.getTime() < captured.getTime()) {
      issues.push(makeIssue('INVALID_DATE', 'reviewedAt', 'reviewedAt must not precede capturedAt'));
    }
  }

  if (record.notes !== undefined && record.notes !== null) {
    if (typeof record.notes !== 'string') {
      issues.push(makeIssue('INVALID_NOTES', 'notes', 'notes must be a string'));
    } else if (record.notes.length > notesMax) {
      issues.push(makeIssue('INVALID_NOTES', 'notes', `notes must be at most ${notesMax} characters`));
    }
  }

  return { valid: issues.length === 0, issues };
}

let cachedSchemaEnums = null;
function loadSchemaEnums() {
  if (cachedSchemaEnums) return cachedSchemaEnums;
  const schema = JSON.parse(requireRead(DEFAULT_SCHEMA_PATH));
  cachedSchemaEnums = {
    sourceEnums: schema.properties.source.enum,
    categoryEnums: schema.properties.category.enum,
    reviewStatusEnums: schema.properties.reviewStatus.enum,
    riskTags: schema.properties.riskTags.items.enum,
  };
  return cachedSchemaEnums;
}

// Minimal synchronous read used only when no rules file is supplied.
function requireRead(file) {
  return readFileSync(file, 'utf8');
}

/**
 * Validate a collection of sidecar metadata records, including cross-record
 * duplicate ID and duplicate originalPath checks.
 */
export function validateMetadataCollection(records, options = {}) {
  if (!Array.isArray(records)) {
    return {
      valid: false,
      issues: [makeIssue('NOT_AN_ARRAY', '$', 'metadata collection must be an array')],
    };
  }
  const issues = [];
  const seenIds = new Map();
  const seenPaths = new Map();
  const entries = [];

  records.forEach((record, index) => {
    const fieldPath = `[${index}]`;
    const result = validateMetadata(record, options);
    for (const issue of result.issues) {
      issues.push({ ...issue, path: issue.path === '$' ? fieldPath : `${fieldPath}.${issue.path}` });
    }
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      if (typeof record.id === 'string') {
        if (seenIds.has(record.id)) {
          issues.push(makeIssue('DUPLICATE_ID', `${fieldPath}.id`, `duplicate id: ${record.id}`, { firstIndex: seenIds.get(record.id) }));
        } else {
          seenIds.set(record.id, index);
        }
      }
      if (typeof record.originalPath === 'string') {
        if (seenPaths.has(record.originalPath)) {
          issues.push(makeIssue('DUPLICATE_PATH', `${fieldPath}.originalPath`, `duplicate originalPath: ${record.originalPath}`, { firstIndex: seenPaths.get(record.originalPath) }));
        } else {
          seenPaths.set(record.originalPath, index);
        }
      }
    }
    entries.push({ index, valid: result.valid, issues: result.issues });
  });

  return { valid: issues.length === 0, issues, entries };
}

/**
 * Load a JSON sidecar file and validate it against rules loaded from disk.
 * Returns a structured result; I/O or JSON errors are reported as issues.
 */
export async function validateSidecarFile(filePath, options = {}) {
  try {
    const raw = await readFile(filePath, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        valid: false,
        issues: [makeIssue('INVALID_JSON', '$', `invalid JSON: ${err.message}`)],
      };
    }
    const rules = options.rules ?? (await loadContentRules(options.rulesPath ?? DEFAULT_RULES_PATH));
    return validateMetadata(parsed, { ...options, rules });
  } catch (err) {
    return {
      valid: false,
      issues: [makeIssue('IO_ERROR', '$', err instanceof Error ? err.message : String(err))],
    };
  }
}

/** Build a valid sidecar record from an inventory entry without touching the article. */
export function buildSidecarFromInventory(entry, overrides = {}, options = {}) {
  const rules = resolveRules(options.rules);
  const name = entry?.name;
  if (typeof name !== 'string' || !name.toLowerCase().endsWith('.md')) {
    throw new TypeError('inventory entry must have a .md name');
  }
  const stem = path.basename(name, '.md');
  const id = overrides.id ?? `legacy-${stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'article'}`;
  const now = options.capturedAt ?? (rules?.updatedAt ?? new Date().toISOString().slice(0, 10));
  const record = {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: entry.title ?? stem,
    source: 'unknown',
    category: 'other',
    riskTags: [],
    reviewStatus: 'pending',
    originalPath: `data/legacy/articles/${name}`,
    originalSha256: entry.sha256,
    capturedAt: now,
    ...overrides,
  };
  return record;
}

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

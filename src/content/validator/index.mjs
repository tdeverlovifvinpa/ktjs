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

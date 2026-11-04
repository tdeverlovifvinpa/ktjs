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

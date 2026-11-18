/**
 * Unified structured error and diagnostic catalog.
 *
 * All pipeline layers (loader, parser, normalizer, risk-classifier, quarantine,
 * validator, report, cli) emit diagnostics with stable machine-readable codes,
 * severity, stage, file, and 1-based line/column plus byte offset. This module
 * is the canonical place for codes and formatting shared across the CLI and
 * audit reports.
 */
import {
  ContentError,
  CONTENT_ERROR_CODES,
  CONTENT_STAGES,
  isContentError,
  toContentError,
} from '../content/errors.mjs';

export { ContentError, CONTENT_ERROR_CODES, CONTENT_STAGES, isContentError, toContentError };

/** Complete set of stable diagnostic codes. */
export const ERROR_CODES = Object.freeze({
  ...CONTENT_ERROR_CODES,
  // CLI / option validation
  INVALID_OPTION: 'INVALID_OPTION',
  UNKNOWN_COMMAND: 'UNKNOWN_COMMAND',
  INVALID_TARGET_DIRECTORY: 'INVALID_TARGET_DIRECTORY',
  NO_TARGETS: 'NO_TARGETS',
  // validator
  ARTICLE_INVALID: 'ARTICLE_INVALID',
  METADATA_INVALID: 'METADATA_INVALID',
  HIGH_RISK_UNRESOLVED: 'HIGH_RISK_UNRESOLVED',
  MANUAL_REVIEW_REQUIRED: 'MANUAL_REVIEW_REQUIRED',
  QUARANTINE_RECORD_STALE: 'QUARANTINE_RECORD_STALE',
  QUARANTINE_RECORD_INVALID: 'QUARANTINE_RECORD_INVALID',
  // reporting
  REPORT_WRITE_FAILED: 'REPORT_WRITE_FAILED',
});

export const ISSUE_SEVERITIES = Object.freeze(['error', 'warning', 'info']);

/** Format a diagnostic location as "line 3, column 12" or "byte 42". */
export function formatLocation({ line = null, column = null, offset = null } = {}) {
  if (line === null && offset === null) return null;
  const parts = [];
  if (line !== null) {
    parts.push(`line ${line}`);
    if (column !== null) parts.push(`column ${column}`);
  }
  if (offset !== null) parts.push(`byte ${offset}`);
  return parts.join(', ');
}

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

/**
 * Build a JSON-serializable diagnostic.
 * `strictOnly` marks issues that block CI only in strict mode (unresolved risk).
 */
export function createDiagnostic({
  code,
  stage = 'validator',
  severity = 'error',
  message,
  file = null,
  line = null,
  column = null,
  offset = null,
  hint = null,
  strictOnly = false,
  details = {},
}) {
  if (!ERROR_CODES[code]) {
    throw new ContentError({ code: 'INVALID_OPTION', stage: 'cli', message: `未知诊断错误码: ${String(code)}` });
  }
  return {
    code,
    stage,
    severity,
    blocking: severity === 'error' && !strictOnly,
    strictOnly: Boolean(strictOnly),
    message,
    file,
    line,
    column,
    offset,
    location: formatLocation({ line, column, offset }),
    hint,
    details: { ...details },
  };
}

/** Convert any ContentError-like value into a diagnostic tied to a file. */
export function diagnosticFromError(err, { file = null, stage = null, severity = 'error', strictOnly = false } = {}) {
  const e = isContentError(err)
    ? err
    : toContentError(err, { stage: stage ?? 'loader', file, code: 'ARTICLE_INVALID' });
  const code = ERROR_CODES[e.code] ? e.code : 'ARTICLE_INVALID';
  return createDiagnostic({
    code,
    stage: stage ?? e.stage ?? 'validator',
    severity,
    message: e.message,
    file: file ?? e.file ?? null,
    line: e.line ?? null,
    column: e.column ?? null,
    offset: e.offset ?? null,
    hint: e.hint ?? null,
    strictOnly,
    details: e.details ?? {},
  });
}

/** True when a diagnostic causes a non-zero exit in the requested mode. */
export function isBlockingIssue(issue, { strict = false } = {}) {
  return issue.blocking === true || (strict === true && issue.strictOnly === true);
}

/** Human-readable single-line rendering of a diagnostic. */
export function formatDiagnostic(issue) {
  const parts = [`[${issue.severity}] [${issue.stage}/${issue.code}]`];
  if (issue.file) parts.push(issue.file);
  if (issue.location) parts.push(`(${issue.location})`);
  parts.push(issue.message);
  if (issue.hint) parts.push(`提示: ${issue.hint}`);
  return parts.join(' ');
}

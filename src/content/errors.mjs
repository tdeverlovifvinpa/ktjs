/**
 * Structured error model shared by the loader, parser, and normalizer layers.
 *
 * Every failure carries a stable machine-readable code, the pipeline stage,
 * the offending file (when known), and precise location information so callers
 * can build actionable diagnostics without parsing free-form messages.
 */

export const CONTENT_STAGES = Object.freeze([
  'loader', 'parser', 'normalizer', 'risk-classifier', 'quarantine', 'validator', 'report', 'cli',
]);

export const CONTENT_ERROR_CODES = Object.freeze({
  // loader
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  NOT_A_FILE: 'NOT_A_FILE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  EMPTY_FILE: 'EMPTY_FILE',
  WHITESPACE_ONLY_FILE: 'WHITESPACE_ONLY_FILE',
  INVALID_UTF8: 'INVALID_UTF8',
  UNSUPPORTED_ENCODING: 'UNSUPPORTED_ENCODING',
  READ_FAILED: 'READ_FAILED',
  // parser
  INVALID_EXTENSION: 'INVALID_EXTENSION',
  FILENAME_TOO_LONG: 'FILENAME_TOO_LONG',
  INVALID_FILENAME_CHARS: 'INVALID_FILENAME_CHARS',
  MISSING_SEPARATOR: 'MISSING_SEPARATOR',
  AMBIGUOUS_SEPARATOR: 'AMBIGUOUS_SEPARATOR',
  EMPTY_SEGMENT: 'EMPTY_SEGMENT',
  INVALID_DATE_PREFIX: 'INVALID_DATE_PREFIX',
  UNKNOWN_SOURCE: 'UNKNOWN_SOURCE',
  EMPTY_TITLE: 'EMPTY_TITLE',
  TITLE_TOO_LONG: 'TITLE_TOO_LONG',
  // normalizer
  BOM_REMOVED: 'BOM_REMOVED',
  FORBIDDEN_CONTROL_CHAR: 'FORBIDDEN_CONTROL_CHAR',
  NORMALIZATION_LIMIT_EXCEEDED: 'NORMALIZATION_LIMIT_EXCEEDED',
  // risk-classifier
  INVALID_RISK_KEYWORDS: 'INVALID_RISK_KEYWORDS',
  RISK_TEXT_TOO_LARGE: 'RISK_TEXT_TOO_LARGE',
  RISK_TEXT_EMPTY: 'RISK_TEXT_EMPTY',
  // quarantine
  QUARANTINE_FAILED: 'QUARANTINE_FAILED',
  QUARANTINE_CONFLICT: 'QUARANTINE_CONFLICT',
  INVALID_QUARANTINE_ENTRY: 'INVALID_QUARANTINE_ENTRY',
});

const DEFAULT_LIMITS = Object.freeze({
  maxFilenameChars: 180,
  maxFilenameBytes: 512,
  maxFileBytes: 8 * 1024 * 1024,
  titleMaxLength: 200,
});

/** Read parsing limits from content rules or fall back to safe defaults. */
export function resolveParsingLimits(rules) {
  const parsing = rules?.parsing ?? {};
  return {
    maxFilenameChars: parsing.maxFilenameChars ?? DEFAULT_LIMITS.maxFilenameChars,
    maxFilenameBytes: parsing.maxFilenameBytes ?? DEFAULT_LIMITS.maxFilenameBytes,
    maxFileBytes: parsing.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes,
    titleMaxLength: rules?.limits?.titleMaxLength ?? parsing.titleMaxLength ?? DEFAULT_LIMITS.titleMaxLength,
  };
}

/**
 * Error raised by any pipeline layer. Diagnostic metadata is always present
 * and JSON-serializable.
 */
export class ContentError extends Error {
  /**
   * @param {object} options
   * @param {string} options.code One of CONTENT_ERROR_CODES
   * @param {'loader'|'parser'|'normalizer'|'risk-classifier'|'quarantine'} options.stage
   * @param {string} options.message Human-readable description
   * @param {object} [options.details]
   */
  constructor({ code, stage, message, file = null, offset = null, line = null, column = null, hint = null, details = {} }) {
    super(message);
    this.name = 'ContentError';
    this.code = code;
    this.stage = stage;
    this.file = file;
    this.offset = offset;
    this.line = line;
    this.column = column;
    this.hint = hint;
    this.details = { ...details };
  }

  /** Position label such as "line 3, column 12" when location is known. */
  get location() {
    if (this.line === null && this.offset === null) return null;
    const parts = [];
    if (this.line !== null) {
      parts.push(`line ${this.line}`);
      if (this.column !== null) parts.push(`column ${this.column}`);
    }
    if (this.offset !== null) parts.push(`byte ${this.offset}`);
    return parts.join(', ');
  }

  /** Stable JSON representation for CLI reports and tests. */
  toJSON() {
    return {
      code: this.code,
      stage: this.stage,
      message: this.message,
      file: this.file,
      offset: this.offset,
      line: this.line,
      column: this.column,
      location: this.location,
      hint: this.hint,
      details: this.details,
    };
  }
}

/** Type guard for structured content errors. */
export function isContentError(value) {
  return value instanceof ContentError || (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof value.code === 'string' &&
    typeof value.stage === 'string'
  );
}

/** Convert arbitrary thrown values into a structured loader READ_FAILED error. */
export function toContentError(err, { stage = 'loader', file = null, code = 'READ_FAILED' } = {}) {
  if (isContentError(err)) return err;
  return new ContentError({
    code,
    stage,
    file,
    message: err instanceof Error ? err.message : String(err),
    hint: '检查文件权限与磁盘状态后重试',
    details: { cause: err instanceof Error ? err.name : 'unknown' },
  });
}

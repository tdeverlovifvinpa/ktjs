/**
 * Structured error model shared by the loader, parser, and normalizer layers.
 *
 * Every failure carries a stable machine-readable code, the pipeline stage,
 * the offending file (when known), and precise location information so callers
 * can build actionable diagnostics without parsing free-form messages.
 */

export const CONTENT_STAGES = Object.freeze(['loader', 'parser', 'normalizer']);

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

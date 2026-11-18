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

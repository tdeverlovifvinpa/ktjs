/**
 * Normalizer layer: clean decoded text and filename strings into canonical form.
 *
 * Handles BOM, full-width ASCII/digits, NBSP and other Unicode spaces,
 * C0/C1 control characters, line endings, and multi-blank-line collapsing.
 * Every transformation is recorded so diagnostics can explain what changed.
 */
import { ContentError } from '../errors.mjs';

/** Zero-width / format characters that silently corrupt titles and hashes. */
const ZERO_WIDTH_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

/** C0 control characters (excluding tab, LF, CR) plus C1 controls and DEL. */
const CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

/** Unicode space-like characters normalized to a single ASCII space. */
const SPACE_PATTERN = /[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/g;

/** Full-width ASCII range U+FF01..U+FF5E maps to U+0021..U+007E. */
export function toHalfWidthAscii(input) {
  return String(input).replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.codePointAt(0) - 0xfee0));
}

/** Replace NBSP, ideographic space, and other whitespace variants with ASCII space. */
export function normalizeSpaces(input) {
  return String(input)
    .replace(SPACE_PATTERN, ' ')
    .replace(/[ \t]+/g, ' ');
}

/** Strip zero-width and bidirectional format characters. */
export function stripZeroWidth(input) {
  return String(input).replace(ZERO_WIDTH_PATTERN, '');
}

/** Strip Unicode control characters other than tab / LF / CR. */
export function stripControlChars(input) {
  return String(input).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
}

/**
 * Canonicalize a filename stem or title fragment.
 * Returns the cleaned string plus a list of transformation names.
 */

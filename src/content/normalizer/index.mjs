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
export function normalizeText(input, options = {}) {
  if (typeof input !== 'string') {
    throw new ContentError({
      code: 'INVALID_FILENAME_CHARS',
      stage: 'normalizer',
      message: '归一化输入必须是字符串',
      details: { type: typeof input },
    });
  }
  const rejectControl = options.rejectControl !== false;
  if (rejectControl && CONTROL_PATTERN.test(input)) {
    const match = CONTROL_PATTERN.exec(input);
    throw new ContentError({
      code: 'FORBIDDEN_CONTROL_CHAR',
      stage: 'normalizer',
      offset: match.index,
      line: 1,
      column: match.index + 1,
      message: `包含非法控制字符 U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
      hint: '移除控制字符后重新保存文件',
      details: { char: match[0], codePoint: match[0].codePointAt(0) },
    });
  }

  const changes = [];
  let out = input;
  if (out.startsWith('\uFEFF')) {
    changes.push('bom');
    out = out.slice(1);
  }
  if (ZERO_WIDTH_PATTERN.test(out)) {
    changes.push('zero-width');
    out = stripZeroWidth(out);
  }
  if (/[\uFF01-\uFF5E]/.test(out)) {
    changes.push('full-width-ascii');
    out = toHalfWidthAscii(out);
  }
  if (SPACE_PATTERN.test(out) || /[ \t]{2,}/.test(out)) {
    changes.push('whitespace');
    out = normalizeSpaces(out);
  }
  if (rejectControl && CONTROL_PATTERN.test(out)) {
    changes.push('control');
    out = stripControlChars(out);
  }
  out = out.trim();
  return { text: out, changes: [...new Set(changes)] };
}

/** Normalize Markdown body text into LF line endings with stable whitespace. */
export function normalizeBody(text, options = {}) {
  const { text: cleaned, changes } = normalizeText(text, options);
  const changesOut = [...changes];
  let body = cleaned.replace(/\r\n?/g, '\n');
  if (body.includes('\r')) changesOut.push('line-endings');
  body = body.replace(/[ \t]+\n/g, '\n');
  body = body.replace(/\n{3,}/g, '\n\n').trim();
  return { body, changes: [...new Set(changesOut)] };
}

/** Normalize a parsed descriptor in place-free manner, merging diagnostics. */
export function normalizeParsed(parsed, options = {}) {
  const title = normalizeText(parsed.title ?? '', options);
  const body = normalizeBody(parsed.body ?? '', options);
  const source = normalizeText(parsed.source ?? '', options);
  const publisher = normalizeText(parsed.publisher ?? '', options);
  const prefix = normalizeText(parsed.datePrefix ?? '', options);
  return {
    ...parsed,
    title: title.text,
    body: body.body,
    datePrefix: prefix.text,
    source: source.text,
    publisher: publisher.text,
    changes: [...new Set([
      ...(parsed.changes ?? []),
      ...title.changes.map((c) => `title:${c}`),
      ...body.changes.map((c) => `body:${c}`),
      ...source.changes.map((c) => `source:${c}`),
      ...publisher.changes.map((c) => `publisher:${c}`),
    ])],
  };
}

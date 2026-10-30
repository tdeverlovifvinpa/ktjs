/**
 * Loader layer: read raw article bytes with strict encoding and boundary checks.
 *
 * Responsibilities are limited to filesystem access and byte-to-text decoding.
 * Filename parsing and text cleanup live in parser/ and normalizer/.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ContentError, resolveParsingLimits, toContentError } from '../errors.mjs';

export const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
export const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
export const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);
export const UTF32LE_BOM = Buffer.from([0xff, 0xfe, 0x00, 0x00]);
export const UTF32BE_BOM = Buffer.from([0x00, 0x00, 0xfe, 0xff]);

const ALLOWED_ENCODINGS = new Set(['utf-8', 'utf-8-bom', 'utf-16le-bom', 'utf-16be-bom']);

/** Convert a byte offset in a UTF-8 buffer into 1-based line/column numbers. */
export function offsetToLineColumn(buf, offset) {
  let line = 1;
  let column = 1;
  const end = Math.min(offset, buf.length);
  for (let i = 0; i < end; i += 1) {
    if (buf[i] === 0x0a) {
      line += 1;
      column = 1;
    } else if (buf[i] === 0x0d) {
      if (buf[i + 1] === 0x0a) i += 1;
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

/**
 * Strictly validate UTF-8 bytes and report the first invalid byte offset.
 * Uses a state machine so overlong encodings, lone surrogates, and truncated
 * sequences are all detected with exact positions.
 * @param {Buffer} buf
 * @returns {{ valid: true } | { valid: false, offset: number, reason: string }}
 */
export function validateUtf8(buf) {
  let i = 0;
  while (i < buf.length) {
    const b0 = buf[i];
    if (b0 < 0x80) {
      i += 1;
      continue;
    }
    let length = 0;
    let min = 0x80;
    let max = 0xbf;
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      length = 2;
      min = 0x80;
      max = 0xbf;
    } else if (b0 === 0xe0) {
      length = 3;
      min = 0xa0;
      max = 0xbf;
    } else if (b0 >= 0xe1 && b0 <= 0xec) {
      length = 3;
    } else if (b0 === 0xed) {
      length = 3;
      max = 0x9f; // exclude UTF-16 surrogate code points
    } else if (b0 >= 0xee && b0 <= 0xef) {
      length = 3;
    } else if (b0 === 0xf0) {
      length = 4;
      min = 0x90;
    } else if (b0 >= 0xf1 && b0 <= 0xf3) {
      length = 4;
    } else if (b0 === 0xf4) {
      length = 4;
      max = 0x8f;
    } else {
      return { valid: false, offset: i, reason: b0 === 0xc0 || b0 === 0xc1 ? 'overlong sequence' : 'invalid leading byte' };
    }
    if (i + length > buf.length) {
      return { valid: false, offset: i, reason: 'truncated sequence' };
    }
    const b1 = buf[i + 1];
    if (b1 < min || b1 > max) {
      return { valid: false, offset: i + 1, reason: 'invalid continuation byte' };
    }
    for (let j = 2; j < length; j += 1) {
      const bj = buf[i + j];
      if (bj < 0x80 || bj > 0xbf) {
        return { valid: false, offset: i + j, reason: 'invalid continuation byte' };
      }
    }
    i += length;
  }
  return { valid: true };
}

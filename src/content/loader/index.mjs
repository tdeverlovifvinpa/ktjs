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

/** Detect BOM-based encoding signatures. */
export function detectBom(buf) {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(UTF32LE_BOM)) return 'utf-32le-bom';
  if (buf.length >= 4 && buf.subarray(0, 4).equals(UTF32BE_BOM)) return 'utf-32be-bom';
  if (buf.length >= 3 && buf.subarray(0, 3).equals(UTF8_BOM)) return 'utf-8-bom';
  if (buf.length >= 2 && buf.subarray(0, 2).equals(UTF16LE_BOM)) return 'utf-16le-bom';
  if (buf.length >= 2 && buf.subarray(0, 2).equals(UTF16BE_BOM)) return 'utf-16be-bom';
  return null;
}

/**
 * Decode a validated buffer according to its detected encoding.
 * BOM is preserved in text so the normalizer can report and strip it.
 */
export function decodeBuffer(buf, encoding) {
  switch (encoding) {
    case 'utf-8-bom':
    case 'utf-8':
      return buf.toString('utf8');
    case 'utf-16le-bom':
      return buf.subarray(2).toString('utf16le');
    case 'utf-16be-bom': {
      const body = Buffer.from(buf.subarray(2));
      if (body.length % 2 !== 0) {
        throw new ContentError({
          code: 'INVALID_UTF8',
          stage: 'loader',
          message: 'UTF-16BE payload has an odd byte length',
          offset: buf.length - 1,
          hint: '文件可能被截断，请重新导出 UTF-8 文本',
        });
      }
      body.swap16();
      return body.toString('utf16le');
    }
    default:
      throw new ContentError({
        code: 'UNSUPPORTED_ENCODING',
        stage: 'loader',
        message: `不支持的编码: ${String(encoding)}`,
        hint: '仅支持 UTF-8 / UTF-16LE(BOM) / UTF-16BE(BOM)',
        details: { encoding },
      });
  }
}

/** Validate filename extension and boundary constraints before reading bytes. */
export function assertLoadableFileName(fileName, options = {}) {
  const limits = resolveParsingLimits(options.rules);
  const file = String(fileName ?? '');
  if (!file) {
    throw new ContentError({
      code: 'INVALID_EXTENSION',
      stage: 'loader',
      message: '文件名为空',
      hint: '需要提供 .md 文件名',
    });
  }
  if (path.extname(file).toLowerCase() !== '.md') {
    throw new ContentError({
      code: 'INVALID_EXTENSION',
      stage: 'loader',
      file,
      message: `仅支持 Markdown (.md) 文件: ${file}`,
      hint: '请确认文件扩展名为 .md',
      details: { extension: path.extname(file) },
    });
  }
  if (file.length > limits.maxFilenameChars || Buffer.byteLength(file, 'utf8') > limits.maxFilenameBytes) {
    throw new ContentError({
      code: 'FILENAME_TOO_LONG',
      stage: 'parser',
      file,
      message: `文件名过长: ${file.length} 字符 / ${Buffer.byteLength(file, 'utf8')} 字节`,
      hint: `文件名最多 ${limits.maxFilenameChars} 字符且不超过 ${limits.maxFilenameBytes} 字节`,
      details: { maxFilenameChars: limits.maxFilenameChars, maxFilenameBytes: limits.maxFilenameBytes },
    });
  }
  return file;
}

/**
 * Load one Markdown file from disk into a raw descriptor.
 * @param {string} absPath
 * @param {object} [options]
 * @returns {Promise<{path:string,name:string,bytes:number,encoding:string,bom:string|null,sha256:string,text:string,limits:object}>}
 */
export async function loadFile(absPath, options = {}) {
  const name = path.basename(String(absPath ?? ''));
  assertLoadableFileName(name, options);
  const limits = resolveParsingLimits(options.rules);
  let fileStat;
  try {
    fileStat = await stat(absPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ContentError({
        code: 'FILE_NOT_FOUND',
        stage: 'loader',
        file: name,
        message: `文件不存在: ${name}`,
        hint: '确认文件路径是否正确',
        details: { path: absPath },
      });
    }
    throw toContentError(err, { file: name });
  }
  if (!fileStat.isFile()) {
    throw new ContentError({
      code: 'NOT_A_FILE',
      stage: 'loader',
      file: name,
      message: `目标不是普通文件: ${name}`,
      hint: '仅处理常规 Markdown 文件',
    });
  }
  if (fileStat.size > limits.maxFileBytes) {
    throw new ContentError({
      code: 'FILE_TOO_LARGE',
      stage: 'loader',
      file: name,
      message: `文件超过大小上限: ${fileStat.size} > ${limits.maxFileBytes} 字节`,
      hint: `单个文件不得超过 ${limits.maxFileBytes} 字节`,
      details: { size: fileStat.size, maxFileBytes: limits.maxFileBytes },
    });
  }

  let buf;
  try {
    buf = await readFile(absPath);
  } catch (err) {
    throw toContentError(err, { file: name });
  }
  return loadBuffer(buf, { ...options, path: absPath, name });
}

/**
 * Validate and decode an in-memory buffer using the same rules as loadFile.
 * Useful for tests and non-filesystem sources.
 */
export function loadBuffer(buf, options = {}) {
  if (!Buffer.isBuffer(buf)) {
    throw new ContentError({
      code: 'READ_FAILED',
      stage: 'loader',
      file: options.name ?? null,
      message: '文件内容必须为 Buffer',
      hint: '传入原始字节 Buffer 以进行编码校验',
    });
  }
  const name = options.name ? path.basename(options.name) : null;
  if (name) assertLoadableFileName(name, options);
  const limits = resolveParsingLimits(options.rules);
  if (buf.length > limits.maxFileBytes) {
    throw new ContentError({
      code: 'FILE_TOO_LARGE',
      stage: 'loader',
      file: name,
      message: `文件超过大小上限: ${buf.length} > ${limits.maxFileBytes} 字节`,
      details: { size: buf.length, maxFileBytes: limits.maxFileBytes },
    });
  }
  if (buf.length === 0) {
    throw new ContentError({
      code: 'EMPTY_FILE',
      stage: 'loader',
      file: name,
      offset: 0,
      line: 1,
      column: 1,
      message: '文件为空 (0 字节)',
      hint: '跳过空文件或补充正文内容后重试',
    });
  }

  const bom = detectBom(buf);
  let encoding = bom;
  let payload = buf;
  if (bom === 'utf-32le-bom' || bom === 'utf-32be-bom') {
    throw new ContentError({
      code: 'UNSUPPORTED_ENCODING',
      stage: 'loader',
      file: name,
      offset: 0,
      line: 1,
      column: 1,
      message: `不支持的编码: ${bom}`,
      hint: '请将文件转存为 UTF-8',
      details: { encoding: bom },
    });
  }
  if (bom === 'utf-16le-bom' || bom === 'utf-16be-bom') {
    payload = buf.subarray(2);
    if (payload.length === 0) {
      throw new ContentError({
        code: 'EMPTY_FILE',
        stage: 'loader',
        file: name,
        offset: 0,
        line: 1,
        column: 1,
        message: 'BOM 之后没有任何内容',
      });
    }
    if (payload.length % 2 !== 0) {
      const pos = offsetToLineColumn(buf, buf.length - 1);
      throw new ContentError({
        code: 'INVALID_UTF8',
        stage: 'loader',
        file: name,
        offset: buf.length - 1,
        line: pos.line,
        column: pos.column,
        message: 'UTF-16 载荷字节数为奇数，文件可能被截断',
        hint: '重新导出为 UTF-8 后重试',
        details: { encoding: bom },
      });
    }
    encoding = bom;
  } else {
    encoding = 'utf-8';
    const check = validateUtf8(buf);
    if (!check.valid) {
      const pos = offsetToLineColumn(buf, check.offset);
      throw new ContentError({
        code: 'INVALID_UTF8',
        stage: 'loader',
        file: name,
        offset: check.offset,
        line: pos.line,
        column: pos.column,
        message: `非法 UTF-8 字节序列: ${check.reason}`,
        hint: '将文件重新保存为 UTF-8 编码',
        details: { reason: check.reason, byte: buf[check.offset] },
      });
    }
  }

  const text = decodeBuffer(buf, encoding);
  if (text.replace(/^\uFEFF/, '').trim().length === 0) {
    const pos = offsetToLineColumn(buf, 0);
    throw new ContentError({
      code: 'WHITESPACE_ONLY_FILE',
      stage: 'loader',
      file: name,
      offset: 0,
      line: pos.line,
      column: pos.column,
      message: '文件仅包含空白字符或 BOM',
      hint: '跳过空白文件或补充正文内容',
      details: { encoding },
    });
  }
  if (!ALLOWED_ENCODINGS.has(encoding)) {
    throw new ContentError({
      code: 'UNSUPPORTED_ENCODING',
      stage: 'loader',
      file: name,
      message: `不支持的编码: ${encoding}`,
      details: { encoding },
    });
  }

  return {
    path: options.path ?? name,
    name,
    bytes: buf.length,
    encoding,
    bom,
    sha256: createHash('sha256').update(buf).digest('hex'),
    text,
    limits,
  };
}

/**
 * Parser layer: split legacy filenames into date prefix, title, publisher,
 * and source; split article body into heading and text.
 *
 * Filename grammar (strict):
 *   <date prefix>?<title><separator><publisher>.md
 * where <separator> is exactly one of `--` (canonical) or `——` / `–` / `—`
 * (tolerated legacy variants). The source is inferred from the date prefix or
 * title leading token (e.g. "2026 抖音经验辑要...").
 */
import path from 'node:path';
import { ContentError, resolveParsingLimits } from '../errors.mjs';
import { normalizeText, normalizeBody } from '../normalizer/index.mjs';

export const SEPARATOR_PATTERN = /(?:\s*(?:--|——|–|—)\s*)/;
const ALL_SEPARATOR_GLOBAL = /(?:\s*(?:--|——|–|—)\s*)/g;
const FULLWIDTH_DASH = /[－﹣—–]/g;
const DATE_PREFIX_PATTERN = /^(\d{4})\s*(?:[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?)?)?/;
const SOURCE_KEYWORDS = Object.freeze([
  ['douyin', ['抖音']],
  ['baidu', ['百度', '百科']],
  ['weixin', ['微信', '公众号']],
  ['forum', ['论坛', '贴吧', '知乎']],
  ['manual', ['人工', '手工']],
]);

/** List canonical and tolerated separators with their byte offsets in a stem. */
export function findSeparators(stem) {
  const found = [];
  for (const match of stem.matchAll(ALL_SEPARATOR_GLOBAL)) {
    found.push({
      value: match[0],
      raw: match[0].replace(/\s/g, ''),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return found;
}

/** Infer source value from leading tokens of a normalized title/prefix. */
export function inferSource(title, datePrefix = '') {
  const head = `${datePrefix} ${title}`.slice(0, 40);
  for (const [source, keywords] of SOURCE_KEYWORDS) {
    if (keywords.some((kw) => head.includes(kw))) return source;
  }
  return 'unknown';
}

/** Extract the first ATX heading from Markdown text, if present. */
export function extractHeading(body) {
  const match = /^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(body);
  if (!match || !match[1].trim()) return null;
  const text = match[1].replace(/[*_`~[\]()]/g, '').trim();
  return text.length > 0 ? text : null;
}

/**
 * Parse a filename into structured components without touching the filesystem.
 * @param {string} fileName
 * @param {object} [options]
 * @returns {{fileName:string,stem:string,datePrefix:string|null,title:string,publisher:string,source:string,separator:string,separatorOffset:number,changes:string[]}}
 */
export function parseFileName(fileName, options = {}) {
  const limits = resolveParsingLimits(options.rules);
  const name = typeof fileName === 'string' ? path.basename(fileName) : '';
  if (!name) {
    throw new ContentError({
      code: 'INVALID_EXTENSION',
      stage: 'parser',
      message: '文件名为空',
      hint: '传入包含 .md 扩展名的文件名',
    });
  }
  if (path.extname(name).toLowerCase() !== '.md') {
    throw new ContentError({
      code: 'INVALID_EXTENSION',
      stage: 'parser',
      file: name,
      message: `仅支持 .md 文件: ${name}`,
      details: { extension: path.extname(name) },
    });
  }
  if (name.length > limits.maxFilenameChars || Buffer.byteLength(name, 'utf8') > limits.maxFilenameBytes) {
    throw new ContentError({
      code: 'FILENAME_TOO_LONG',
      stage: 'parser',
      file: name,
      message: `文件名过长: ${name.length} 字符 / ${Buffer.byteLength(name, 'utf8')} 字节`,
      hint: `文件名最多 ${limits.maxFilenameChars} 字符且不超过 ${limits.maxFilenameBytes} 字节`,
      details: { maxFilenameChars: limits.maxFilenameChars, maxFilenameBytes: limits.maxFilenameBytes, length: name.length, bytes: Buffer.byteLength(name, 'utf8') },
    });
  }
  if (/[\\/:*?"<>|\u0000-\u001F]/.test(name)) {
    const match = /[\\/:*?"<>|\u0000-\u001F]/.exec(name);
    throw new ContentError({
      code: 'INVALID_FILENAME_CHARS',
      stage: 'parser',
      file: name,
      offset: match.index,
      line: 1,
      column: match.index + 1,
      message: `文件名包含非法字符: ${JSON.stringify(match[0])}`,
      details: { char: match[0] },
    });
  }

  const stem = name.slice(0, -3);
  const normalizedStem = normalizeText(stem, options);
  const changes = [...normalizedStem.changes];
  const clean = normalizedStem.text;
  if (!clean) {
    throw new ContentError({
      code: 'EMPTY_SEGMENT',
      stage: 'parser',
      file: name,
      offset: 0,
      line: 1,
      column: 1,
      message: '文件名主干为空',
    });
  }
  // Full-width dashes in the separator position are treated as separator spelling.
  const dashFixed = clean.replace(FULLWIDTH_DASH, (ch) => ch === '－' ? '--' : '—');
  if (dashFixed !== clean) changes.push('full-width-separator');

  // Trailing dots before the canonical separator are title ellipses, not separators.
  const doubleDash = dashFixed.indexOf('--');
  const ellipsisTrimmed = doubleDash > 0
    ? dashFixed.slice(0, doubleDash).replace(/\.{2,}$/, '') + dashFixed.slice(doubleDash)
    : dashFixed.replace(/\.{2,}\s*$/, '');
  if (ellipsisTrimmed !== dashFixed) changes.push('trailing-ellipsis');

  const separators = findSeparators(ellipsisTrimmed);
  if (separators.length === 0) {
    throw new ContentError({
      code: 'MISSING_SEPARATOR',
      stage: 'parser',
      file: name,
      offset: clean.length,
      line: 1,
      column: clean.length + 1,
      message: `缺少标题/发布方分隔符 (--): ${clean}`,
      hint: '文件名格式应为 "<日期> <标题>--<发布方>.md"',
    });
  }
  if (separators.length > 1) {
    const second = separators[1];
    throw new ContentError({
      code: 'AMBIGUOUS_SEPARATOR',
      stage: 'parser',
      file: name,
      offset: second.start,
      line: 1,
      column: second.start + 1,
      message: `检测到 ${separators.length} 个分隔符，无法确定标题与发布方边界`,
      hint: '文件名中只允许出现一个 "--" 分隔符',
      details: { separators: separators.map((s) => s.start) },
    });
  }
  const separator = separators[0];
  const left = ellipsisTrimmed.slice(0, separator.start).trim();
  const right = ellipsisTrimmed.slice(separator.end).trim();
  if (!left || !right) {
    throw new ContentError({
      code: 'EMPTY_SEGMENT',
      stage: 'parser',
      file: name,
      offset: left ? separator.end : 0,
      line: 1,
      column: (left ? separator.end : 0) + 1,
      message: !left ? '分隔符前缺少标题' : '分隔符后缺少发布方',
      hint: '分隔两侧都必须有非空内容',
      details: { missing: !left ? 'title' : 'publisher' },
    });
  }

  const dateMatch = DATE_PREFIX_PATTERN.exec(left);
  let datePrefix = null;
  let titleText = left;
  if (dateMatch && dateMatch[0].length <= 16 && dateMatch[0].length < left.length) {
    const year = Number(dateMatch[1]);
    const month = dateMatch[2] ? Number(dateMatch[2]) : null;
    const day = dateMatch[3] ? Number(dateMatch[3]) : null;
    if ((month !== null && (month < 1 || month > 12)) || (day !== null && (day < 1 || day > 31))) {
      throw new ContentError({
        code: 'INVALID_DATE_PREFIX',
        stage: 'parser',
        file: name,
        offset: 0,
        line: 1,
        column: 1,
        message: `文件名日期前缀非法: ${dateMatch[0]}`,
        details: { prefix: dateMatch[0] },
      });
    }
    datePrefix = dateMatch[0].trim();
    titleText = left.slice(dateMatch[0].length).trim();
  }
  if (!titleText) {
    throw new ContentError({
      code: 'EMPTY_TITLE',
      stage: 'parser',
      file: name,
      offset: datePrefix ? datePrefix.length : 0,
      line: 1,
      column: (datePrefix ? datePrefix.length : 0) + 1,
      message: '日期前缀后缺少标题',
    });
  }
  const title = normalizeText(titleText, options);
  const publisher = normalizeText(right, options);
  if (!title.text) {
    throw new ContentError({
      code: 'EMPTY_TITLE',
      stage: 'parser',
      file: name,
      message: '标题归一化后为空',
    });
  }
  if (!publisher.text) {
    throw new ContentError({
      code: 'EMPTY_SEGMENT',
      stage: 'parser',
      file: name,
      message: '发布方归一化后为空',
      details: { missing: 'publisher' },
    });
  }
  if (title.text.length > limits.titleMaxLength) {
    throw new ContentError({
      code: 'TITLE_TOO_LONG',
      stage: 'parser',
      file: name,
      message: `标题超过 ${limits.titleMaxLength} 字符上限: ${title.text.length}`,
      details: { titleLength: title.text.length, titleMaxLength: limits.titleMaxLength },
    });
  }
  const source = inferSource(`${datePrefix ?? ''} ${title.text}`);
  return {
    fileName: name,
    stem,
    datePrefix,
    title: title.text,
    publisher: publisher.text,
    source,
    separator: separator.raw,
    separatorOffset: separator.start,
    changes: [...new Set([...changes, ...title.changes.map((c) => `title:${c}`), ...publisher.changes.map((c) => `publisher:${c}`)])],
  };
}

/**
 * Split raw Markdown body into heading and normalized text.
 */
export function parseBody(text, options = {}) {
  const normalized = normalizeBody(text, options);
  const heading = extractHeading(normalized.body);
  return {
    heading,
    body: normalized.body,
    lines: normalized.body.length === 0 ? 0 : normalized.body.split('\n').length,
    changes: normalized.changes,
  };
}

/**
 * Parse both filename and body from a loader descriptor (or raw arguments).
 */
export function parseContent(input, options = {}) {
  const fileName = typeof input === 'string' ? input : input?.name;
  const text = typeof input === 'string' ? '' : (input?.text ?? '');
  const parsedName = parseFileName(fileName, options);
  const parsedBody = parseBody(text, options);
  return {
    ...parsedName,
    heading: parsedBody.heading,
    body: parsedBody.body,
    lines: parsedBody.lines,
    changes: [...new Set([...parsedName.changes, ...parsedBody.changes])],
  };
}

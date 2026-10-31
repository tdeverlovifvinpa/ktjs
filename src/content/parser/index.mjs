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

/**
 * Content processing pipeline: loader -> parser -> normalizer -> risk classification -> quarantine.
 *
 * Public entrypoints expose both individual layers and the combined pipeline.
 * All failures are reported as structured ContentError objects.
 */
export * from './errors.mjs';
export * from './loader/index.mjs';
export * from './parser/index.mjs';
export * from './normalizer/index.mjs';
export * from './risk_classifier/index.mjs';
export * from './quarantine/index.mjs';
export { loadContentRules, DEFAULT_RULES_PATH } from './schema/index.mjs';

import { loadFile, loadBuffer } from './loader/index.mjs';
import { parseFileName, parseBody, parseContent } from './parser/index.mjs';
import { normalizeParsed } from './normalizer/index.mjs';
import { classifyRiskSync } from './risk_classifier/index.mjs';
import { toContentError } from './errors.mjs';

/** Normalize a pure descriptor into the shared article output shape. */
function describeArticle(loaded, normalized) {
  return {
    path: loaded.path,
    fileName: loaded.name,
    bytes: loaded.bytes,
    encoding: loaded.encoding,
    bom: loaded.bom,
    sha256: loaded.sha256,
    datePrefix: normalized.datePrefix,
    title: normalized.title,
    publisher: normalized.publisher,
    source: normalized.source,
    separator: normalized.separator,
    separatorOffset: normalized.separatorOffset,
    heading: normalized.heading,
    body: normalized.body,
    lines: normalized.lines,
    changes: normalized.changes,
  };
}

/**
 * Load and parse one Markdown file into a normalized article descriptor,
 * optionally attaching a high-risk publishing verdict.
 * @param {string} absPath
 * @param {object} [options]
 */
export async function processFile(absPath, options = {}) {
  const loaded = await loadFile(absPath, options);
  const parsed = parseContent(loaded, options);
  const normalized = normalizeParsed(parsed, options);
  const article = describeArticle(loaded, normalized);
  if (options.riskKeywords) {
    const config = options.riskKeywords.config ?? options.riskKeywords;
    article.risk = classifyRiskSync(
      { title: article.title, body: [article.heading, article.body].filter(Boolean).join('\n') },
      { config, file: loaded.name },
    );
  }
  return article;
}

/** Pure in-memory variant of processFile for buffers. */
export function processBuffer(buf, options = {}) {
  const loaded = loadBuffer(buf, options);
  const parsed = parseContent(loaded, options);
  const normalized = normalizeParsed(parsed, options);
  return {
    fileName: loaded.name,
    bytes: loaded.bytes,
    encoding: loaded.encoding,
    bom: loaded.bom,
    sha256: loaded.sha256,
    datePrefix: normalized.datePrefix,
    title: normalized.title,
    publisher: normalized.publisher,
    source: normalized.source,
    separator: normalized.separator,
    separatorOffset: normalized.separatorOffset,
    heading: normalized.heading,
    body: normalized.body,
    lines: normalized.lines,
    changes: normalized.changes,
  };
}

/** Format a ContentError for CLI output with location and remediation hint. */
export function formatContentError(err) {
  const e = toContentError(err);
  const parts = [`[${e.stage}/${e.code}]`];
  if (e.file) parts.push(e.file);
  if (e.location) parts.push(`(${e.location})`);
  parts.push(e.message);
  if (e.hint) parts.push(`提示: ${e.hint}`);
  return parts.join(' ');
}

/**
 * Content processing pipeline: loader -> parser -> normalizer.
 *
 * Public entrypoints expose both individual layers and the combined pipeline.
 * All failures are reported as structured ContentError objects.
 */
export * from './errors.mjs';
export * from './loader/index.mjs';
export * from './parser/index.mjs';
export * from './normalizer/index.mjs';
export { loadContentRules, DEFAULT_RULES_PATH } from './schema/index.mjs';

import { loadFile, loadBuffer } from './loader/index.mjs';
import { parseFileName, parseBody, parseContent } from './parser/index.mjs';
import { normalizeParsed } from './normalizer/index.mjs';
import { toContentError } from './errors.mjs';

/**
 * Load and parse one Markdown file into a normalized article descriptor.
 * @param {string} absPath
 * @param {object} [options]
 */

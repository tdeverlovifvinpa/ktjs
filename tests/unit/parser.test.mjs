import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractHeading,
  findSeparators,
  inferSource,
  parseBody,
  parseContent,
  parseFileName,
} from '../../src/content/parser/index.mjs';
import {
  normalizeBody,
  normalizeParsed,
  normalizeText,
  stripControlChars,
  stripZeroWidth,
  toHalfWidthAscii,
} from '../../src/content/normalizer/index.mjs';
import { ContentError } from '../../src/content/errors.mjs';
import {
  BODIES,
  CORPUS_CASES,
  FILENAME_ERROR_CASES,
  REAL_FILENAMES,
  SEPARATOR_VARIANTS,
  utf8Bom,
} from '../fixtures/index.mjs';

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ContentError, `expected ContentError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

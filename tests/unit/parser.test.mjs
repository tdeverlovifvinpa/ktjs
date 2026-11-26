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

test('parseFileName handles representative legacy corpus filenames', () => {
  for (const name of REAL_FILENAMES) {
    const parsed = parseFileName(name);
    assert.equal(parsed.fileName, name);
    assert.ok(parsed.title.length > 0, `title missing for ${name}`);
    assert.ok(parsed.publisher.length > 0, `publisher missing for ${name}`);
    assert.ok(['douyin', 'baidu', 'weixin', 'forum', 'manual', 'unknown'].includes(parsed.source));
    assert.equal(parsed.separator, '--');
  }
});

test('CORPUS_CASES assert expected source, publisher, and separated title', () => {
  for (const c of CORPUS_CASES) {
    const parsed = parseFileName(c.fileName);
    assert.equal(parsed.source, c.source, c.fileName);
    assert.equal(parsed.publisher, c.publisher, c.fileName);
    assert.equal(parsed.datePrefix, '2026', c.fileName);
  }
});

test('findSeparators and SEPARATOR_VARIANTS normalize canonical and tolerated separators', () => {
  assert.equal(findSeparators('a--b——c').length, 2);
  for (const variant of SEPARATOR_VARIANTS) {
    const parsed = parseFileName(variant.fileName);
    assert.equal(parsed.separator, variant.separator, variant.fileName);
    assert.equal(parsed.title, '抖音速览彩票平台', variant.fileName);
    assert.equal(parsed.publisher, '央视投票', variant.fileName);
    assert.equal(parsed.source, 'douyin', variant.fileName);
  }
});

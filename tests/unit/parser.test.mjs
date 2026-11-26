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

test('inferSource classifies leading tokens and falls back to unknown', () => {
  assert.equal(inferSource('抖音经验辑要', '2026'), 'douyin');
  assert.equal(inferSource('百科汇总', '2026'), 'baidu');
  assert.equal(inferSource('百度小说', '2026'), 'baidu');
  assert.equal(inferSource('微信推送', ''), 'weixin');
  assert.equal(inferSource('论坛热帖', ''), 'forum');
  assert.equal(inferSource('人工整理', ''), 'manual');
  assert.equal(inferSource('彩民辰策', '2026'), 'unknown');
});

test('FILENAME_ERROR_CASES assert stable parser codes and locations', () => {
  for (const c of FILENAME_ERROR_CASES) {
    expectCode(() => parseFileName(c.fileName), c.code);
  }
  const ambiguous = assert.throws(() => parseFileName(FILENAME_ERROR_CASES[1].fileName), ContentError);
  assert.equal(ambiguous.line, 1);
  assert.ok(ambiguous.column > 1);
  assert.equal(ambiguous.details.separators.length, 2);
  const empty = assert.throws(() => parseFileName('2026 分隔符后为空--.md'), ContentError);
  assert.equal(empty.details.missing, 'publisher');
});

test('parseFileName enforces titleMaxLength and normalizes full-width / zero-width characters', () => {
  const longTitle = `${'标'.repeat(201)}--财经.md`;
  expectCode(() => parseFileName(longTitle), 'TITLE_TOO_LONG');
  const limit = 200;
  const exact = parseFileName(`${'标'.repeat(limit)}--财经.md`);
  assert.equal(exact.title.length, limit);

  const parsed = parseFileName('2026\u200B 抖音ＡＢＣ\u00A0测试--财经.md');
  assert.equal(parsed.title, '抖音ABC测试');
  assert.ok(parsed.changes.includes('title:zero-width'));
  assert.ok(parsed.changes.includes('title:full-width-ascii'));
  assert.ok(parsed.changes.includes('title:whitespace'));
});

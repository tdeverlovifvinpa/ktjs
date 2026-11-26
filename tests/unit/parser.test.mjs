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

test('parseFileName rejects control characters and full-width separators ambiguity', () => {
  expectCode(() => parseFileName('2026 测试\u0007标题--财经.md'), 'FORBIDDEN_CONTROL_CHAR');
  expectCode(() => parseFileName('2026 标题--财经--额外.md'), 'AMBIGUOUS_SEPARATOR');
  expectCode(() => parseFileName('2026 标题——财经——额外.md'), 'AMBIGUOUS_SEPARATOR');
  expectCode(() => parseFileName('2026 标题...--财经.md'), 'MISSING_SEPARATOR');
});

test('extractHeading and parseBody handle duplicate headings, long headings, and normalization', () => {
  assert.equal(extractHeading('# 标题一\n正文\n# 标题二'), '标题一');
  assert.equal(extractHeading('没有标题'), null);
  assert.equal(extractHeading('###### 六级标题'), '六级标题');
  assert.equal(extractHeading('####### 不是标题'), null);
  assert.equal(extractHeading('# **加粗** `代码` 标题'), '加粗 代码 标题');

  const dup = parseBody(BODIES.duplicateHeading);
  assert.equal(dup.heading, '重复标题');
  assert.ok(dup.body.split('重复标题').length >= 3, 'duplicate headings remain in body');

  const long = parseBody(BODIES.longTitle);
  assert.equal(long.heading.length, 240);
  assert.ok(long.lines > 0);
  assert.equal(parseBody('').lines, 0);
});

test('normalizer helpers clean BOM, full-width ASCII, zero-width, NBSP, CRLF and reject controls', () => {
  assert.equal(toHalfWidthAscii('ＡＢＣ１２３'), 'ABC123');
  assert.equal(stripZeroWidth('a\u200Bb\uFEFFc'), 'abc');
  assert.equal(stripControlChars('a\u0000b\u009Fc'), 'abc');

  const result = normalizeText(utf8Bom('﻿Ａ\u200B　\u00A0测试').toString('utf8'));
  assert.equal(result.text, 'A 测试');
  assert.ok(result.changes.includes('bom'));
  assert.ok(result.changes.includes('zero-width'));
  assert.ok(result.changes.includes('full-width-ascii'));
  assert.ok(result.changes.includes('whitespace'));

  const body = normalizeBody('# 标题\r\n\r\n\r\n内容  \r\n');
  assert.equal(body.body, '# 标题\n\n内容');
  assert.ok(body.changes.includes('whitespace'));
  expectCode(() => normalizeText('bad\u0001char'), 'FORBIDDEN_CONTROL_CHAR');
  expectCode(() => normalizeText(123), 'INVALID_FILENAME_CHARS');
});

test('parseContent and normalizeParsed merge filename/body changes without mutating input', () => {
  const parsed = parseContent({
    name: '2026 抖音ＡＢＣ--财经.md',
    text: '\uFEFF# 标题\r\n\n正文\r\n',
  });
  assert.equal(parsed.title, '抖音ABC');
  assert.equal(parsed.heading, '标题');
  assert.equal(parsed.body, '# 标题\n\n正文');
  assert.ok(parsed.changes.includes('title:full-width-ascii'));

  const normalized = normalizeParsed(parsed);
  assert.equal(normalized.title, parsed.title);
  assert.equal(normalized.body, parsed.body);
  assert.ok(normalized.changes.includes('title:full-width-ascii'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  UTF8_BOM,
  UTF16LE_BOM,
  UTF16BE_BOM,
  UTF32LE_BOM,
  UTF32BE_BOM,
  assertLoadableFileName,
  decodeBuffer,
  detectBom,
  loadBuffer,
  loadFile,
  offsetToLineColumn,
  validateUtf8,
} from '../../src/content/loader/index.mjs';
import { ContentError, resolveParsingLimits } from '../../src/content/errors.mjs';
import {
  BODIES,
  REAL_FILENAMES,
  invalidUtf8,
  utf16BeBom,
  utf16LeBom,
  utf8Bom,
  writeFixture,
} from '../fixtures/index.mjs';

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-loader-'));
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ContentError, `expected ContentError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('validateUtf8 accepts valid ASCII/Chinese/emoji and pinpoints invalid sequences', () => {
  assert.deepEqual(validateUtf8(Buffer.from('中文😀', 'utf8')), { valid: true });
  assert.equal(validateUtf8(Buffer.from([0xc0, 0xaf])).valid, false); // overlong
  assert.equal(validateUtf8(Buffer.from([0xed, 0xa0, 0x80])).valid, false); // surrogate
  assert.equal(validateUtf8(Buffer.from([0xf4, 0x90, 0x80, 0x80])).valid, false); // > U+10FFFF
  assert.equal(validateUtf8(Buffer.from([0xe4, 0xb8])).valid, false); // truncated
  const bad = invalidUtf8('# 标题\n');
  const result = validateUtf8(bad);
  assert.equal(result.valid, false);
  assert.equal(result.offset, Buffer.from('# 标题\n', 'utf8').length);
  assert.deepEqual(offsetToLineColumn(bad, result.offset), { line: 2, column: 1 });
});

test('detectBom and decodeBuffer handle supported encodings and reject UTF-32 / odd UTF-16', () => {
  assert.equal(detectBom(utf8Bom('hi')), 'utf-8-bom');
  assert.equal(detectBom(utf16LeBom('hi')), 'utf-16le-bom');
  assert.equal(detectBom(utf16BeBom('hi')), 'utf-16be-bom');
  assert.equal(detectBom(Buffer.concat([UTF32LE_BOM, Buffer.alloc(4)])), 'utf-32le-bom');
  assert.equal(detectBom(Buffer.concat([UTF32BE_BOM, Buffer.alloc(4)])), 'utf-32be-bom');
  assert.equal(detectBom(Buffer.from('plain')), null);

  assert.equal(decodeBuffer(utf8Bom('# 标题'), 'utf-8-bom'), '\uFEFF# 标题');
  assert.equal(decodeBuffer(utf16LeBom('# 标题'), 'utf-16le-bom'), '# 标题');
  assert.equal(decodeBuffer(utf16BeBom('# 标题'), 'utf-16be-bom'), '# 标题');
  expectCode(() => decodeBuffer(utf16BeBom('abc').subarray(0, 5), 'utf-16be-bom'), 'INVALID_UTF8');
  expectCode(() => decodeBuffer(Buffer.from('abc'), 'utf-32le-bom'), 'UNSUPPORTED_ENCODING');
});

test('assertLoadableFileName enforces extension and length limits', async () => {
  const rules = await import('../../src/content/schema/index.mjs').then((m) => m.loadContentRules());
  const limits = resolveParsingLimits(rules);
  assert.equal(assertLoadableFileName(REAL_FILENAMES[0], { rules }), REAL_FILENAMES[0]);
  expectCode(() => assertLoadableFileName('article.txt', { rules }), 'INVALID_EXTENSION');
  expectCode(() => assertLoadableFileName('', { rules }), 'INVALID_EXTENSION');
  expectCode(() => assertLoadableFileName(`${'长'.repeat(limits.maxFilenameChars)}.md`, { rules }), 'FILENAME_TOO_LONG');
  expectCode(() => assertLoadableFileName(`${'a'.repeat(limits.maxFilenameBytes)}.md`, { rules }), 'FILENAME_TOO_LONG');
});

test('loadBuffer reports empty, whitespace-only, and encoding errors with locations', () => {
  const name = REAL_FILENAMES[0];
  expectCode(() => loadBuffer(Buffer.alloc(0), { name }), 'EMPTY_FILE');
  expectCode(() => loadBuffer(Buffer.from('  \r\n\t '), { name }), 'WHITESPACE_ONLY_FILE');
  expectCode(() => loadBuffer(utf8Bom(' \uFEFF '), { name }), 'WHITESPACE_ONLY_FILE');
  expectCode(() => loadBuffer(invalidUtf8('# 标题\n'), { name }), 'INVALID_UTF8');
  expectCode(() => loadBuffer(Buffer.concat([UTF32LE_BOM, Buffer.from('ab\0\0', 'utf8')]), { name }), 'UNSUPPORTED_ENCODING');
  expectCode(() => loadBuffer(utf16LeBom('').subarray(0, 2), { name }), 'EMPTY_FILE');
  expectCode(() => loadBuffer(Buffer.concat([UTF16LE_BOM, Buffer.from([0x41])]), { name }), 'INVALID_UTF8');
  expectCode(() => loadBuffer(Buffer.alloc(8 * 1024 * 1024 + 1, 0x61), { name }), 'FILE_TOO_LARGE');
  expectCode(() => loadBuffer('not a buffer', { name }), 'READ_FAILED');

  const err = assert.throws(() => loadBuffer(invalidUtf8('# 标题\n'), { name }), ContentError);
  assert.equal(err.stage, 'loader');
  assert.equal(err.line, 2);
  assert.equal(err.column, 1);
  assert.equal(typeof err.offset, 'number');
  assert.equal(err.location, `line ${err.line}, column ${err.column}, byte ${err.offset}`);
  assert.deepEqual(err.toJSON().code, 'INVALID_UTF8');
});

test('loadBuffer decodes BOM and UTF-16 payloads and computes sha256', () => {
  const name = REAL_FILENAMES[0];
  for (const [buf, encoding] of [
    [Buffer.from(BODIES.informational, 'utf8'), 'utf-8'],
    [utf8Bom(BODIES.informational), 'utf-8-bom'],
    [utf16LeBom(BODIES.informational), 'utf-16le-bom'],
    [utf16BeBom(BODIES.informational), 'utf-16be-bom'],
  ]) {
    const loaded = loadBuffer(buf, { name });
    assert.equal(loaded.encoding, encoding);
    assert.equal(loaded.bytes, buf.length);
    assert.match(loaded.sha256, /^[a-f0-9]{64}$/);
    assert.ok(loaded.text.includes('阅读笔记'));
  }
});

test('loadFile checks missing files, directories, and oversized files', async () => {
  const dir = await tmp();
  try {
    const missing = path.join(dir, REAL_FILENAMES[0]);
    expectCode(() => loadFile(missing), 'FILE_NOT_FOUND');
    expectCode(() => loadFile(dir), 'INVALID_EXTENSION');

    const subdir = path.join(dir, 'folder.md');
    await import('node:fs/promises').then((fs) => fs.mkdir(subdir));
    expectCode(() => loadFile(subdir), 'NOT_A_FILE');

    const smallName = '2026 测试.md';
    const tinyRules = { parsing: { maxFileBytes: 4 }, limits: { titleMaxLength: 200 } };
    const file = await writeFixture(dir, smallName, Buffer.from('12345'));
    expectCode(() => loadFile(file, { rules: tinyRules }), 'FILE_TOO_LARGE');

    const good = await writeFixture(dir, smallName, Buffer.from('# 标题\n正文'));
    const loaded = await loadFile(good);
    assert.equal(loaded.name, smallName);
    assert.equal(loaded.path, good);
    assert.equal((await stat(good)).size, loaded.bytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

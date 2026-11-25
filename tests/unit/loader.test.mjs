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

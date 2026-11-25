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

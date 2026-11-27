import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RULES_PATH,
  assertValidRules,
  findSourceRule,
  loadContentRules,
  resolveRules,
  enumSets,
  classifyText,
} from '../../src/content/schema/rules.mjs';
import {
  ID_PATTERN,
  SHA256_PATTERN,
  buildSidecarFromInventory,
  isIsoDateLike,
  parseCalendarDate,
  validateMetadata,
  validateMetadataCollection,
  validateSidecarFile,
} from '../../src/content/schema/validator.mjs';
import {
  CONTENT_ERROR_CODES,
  ContentError,
  resolveParsingLimits,
  toContentError,
} from '../../src/content/errors.mjs';
import {
  ERROR_CODES,
  createDiagnostic,
  diagnosticFromError,
  formatDiagnostic,
  formatLocation,
  isBlockingIssue,
} from '../../src/errors/index.mjs';
import { formatContentError, processBuffer, processFile } from '../../src/content/index.mjs';
import { BODIES, CORPUS_CASES, utf8Bom, writeFixture } from '../fixtures/index.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-schema-unit-'));
}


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

function sampleRecord(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'legacy-article-0001',
    title: '2026 抖音经验辑要',
    source: 'douyin',
    category: 'gambling-promo',
    riskTags: ['illegal-lottery', 'spam'],
    reviewStatus: 'quarantined',
    originalPath: 'data/legacy/articles/2026 抖音经验辑要.md',
    originalSha256: SHA_A,
    capturedAt: '2026-10-24',
    ...overrides,
  };
}

test('loadContentRules, assertValidRules, resolveRules and enumSets enforce config invariants', async () => {
  const rules = await loadContentRules(DEFAULT_RULES_PATH);
  assert.equal(rules.schemaVersion, 1);
  assert.equal(rules.updatedAt, '2026-11-10');
  assert.equal(Object.isFrozen(rules), true);
  assert.equal(resolveRules(rules), rules);
  assert.equal(resolveRules(null).schemaVersion, 1);
  const sets = enumSets(rules);
  assert.equal(sets.sources.has('douyin'), true);
  assert.equal(sets.categories.has('gambling-promo'), true);
  assert.equal(sets.riskTags.has('spam'), true);
  assert.equal(sets.reviewStatuses.has('quarantined'), true);

  assert.throws(() => assertValidRules(null), TypeError);
  assert.throws(() => assertValidRules({ ...rules, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => assertValidRules({ ...rules, enums: { ...rules.enums, sources: ['douyin', 'douyin'] } }), /duplicates/);
  assert.throws(() => assertValidRules({ ...rules, sourceRules: 'bad' }), /sourceRules/);
  assert.throws(() => assertValidRules({ ...rules, classificationRules: [] }), /classificationRules/);
  assert.deepEqual(resolveParsingLimits(rules), {
    maxFilenameChars: 180,
    maxFilenameBytes: 512,
    maxFileBytes: 8388608,
    titleMaxLength: 200,
  });
});

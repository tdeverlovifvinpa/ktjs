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

test('findSourceRule and classifyText map rules to categories and unknown sources', async () => {
  const rules = await loadContentRules();
  assert.equal(findSourceRule(rules, 'douyin').defaultReviewStatus, 'quarantined');
  assert.equal(findSourceRule(rules, 'manual').manualReviewRequired, false);
  assert.equal(findSourceRule(rules, 'unknown').manualReviewRequired, true);
  assert.equal(findSourceRule(rules, 'nonexistent'), null);

  const promo = classifyText(rules, '导师带赚，两期必中，点击注册领取首存');
  assert.equal(promo.ruleId, 'illegal-lottery-promotion');
  assert.equal(promo.category, 'gambling-promo');
  assert.equal(promo.reviewStatus, 'quarantined');
  const warning = classifyText(rules, '网络彩票大小单双骗局风险提示');
  assert.equal(warning.ruleId, 'fraud-warning-manual-review');
  assert.equal(warning.reviewStatus, 'in-review');
  assert.equal(classifyText(rules, '普通阅读笔记整理方法'), null);
});

test('parseCalendarDate, isIsoDateLike and pattern constants enforce date and ID formats', () => {
  assert.ok(parseCalendarDate('2026-10-24') instanceof Date);
  assert.ok(parseCalendarDate('2024-02-29') instanceof Date);
  for (const bad of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-1-01', '2026/10/24', 123]) {
    assert.equal(parseCalendarDate(bad), null, String(bad));
  }
  assert.equal(isIsoDateLike('2026-10-24'), true);
  assert.equal(isIsoDateLike('2026-12-26T07:40:23.145Z'), true);
  assert.equal(isIsoDateLike('2026-02-30'), false);
  assert.equal(ID_PATTERN.test('legacy-article-0001'), true);
  assert.equal(ID_PATTERN.test('!bad'), false);
  assert.equal(SHA256_PATTERN.test(SHA_A), true);
  assert.equal(SHA256_PATTERN.test('ABCDEF'), false);
});

test('validateMetadata enforces enums, lengths, dates, paths, hashes and duplicate tags', async () => {
  const rules = await loadContentRules();
  assert.deepEqual(validateMetadata(sampleRecord(), { rules }), { valid: true, issues: [] });

  const result = validateMetadata(sampleRecord({
    schemaVersion: 2,
    id: '!bad',
    source: 'weibo',
    category: 'gambling',
    reviewStatus: 'done',
    riskTags: ['illegal-lottery', 'made-up-tag', 'illegal-lottery'],
    originalPath: '../outside.md',
    originalSha256: 'ABCDEF',
    capturedAt: '2026-02-30',
    reviewedAt: '2026-01-01',
    notes: 'x'.repeat(2001),
    extra: true,
  }), { rules });
  assert.equal(result.valid, false);
  const codes = result.issues.map((i) => i.code);
  for (const expected of [
    'INVALID_SCHEMA_VERSION', 'INVALID_ID', 'INVALID_ENUM', 'DUPLICATE_RISK_TAG',
    'INVALID_ORIGINAL_PATH', 'INVALID_SHA256', 'INVALID_DATE', 'INVALID_NOTES', 'UNKNOWN_FIELD',
  ]) {
    assert.ok(codes.includes(expected), `missing ${expected}`);
  }
  assert.equal(validateMetadata(sampleRecord(), { rules: { ...rules, enums: { ...rules.enums, sources: ['douyin'] } } }).issues[0].code, 'INVALID_ENUM');
  assert.deepEqual(validateMetadata(sampleRecord({ riskTags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) }), { rules }).issues.map((i) => i.code), ['INVALID_RISK_TAGS']);
});

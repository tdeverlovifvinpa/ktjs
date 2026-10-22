import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RULES_PATH,
  DEFAULT_SCHEMA_PATH,
  REQUIRED_FIELDS,
  ALLOWED_FIELDS,
  assertValidRules,
  loadContentRules,
  findSourceRule,
  classifyText,
  parseCalendarDate,
  isIsoDateLike,
  validateMetadata,
  validateMetadataCollection,
  validateSidecarFile,
  buildSidecarFromInventory,
} from './index.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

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

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-schema-'));
}

test('schema and rules files declare matching enums and required fields', async () => {
  const [schema, rules] = await Promise.all([
    readFile(DEFAULT_SCHEMA_PATH, 'utf8').then((s) => JSON.parse(s)),
    loadContentRules(DEFAULT_RULES_PATH),
  ]);
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(schema.required, [...REQUIRED_FIELDS]);
  assert.deepEqual(Object.keys(schema.properties), [...ALLOWED_FIELDS]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(rules.enums.sources, schema.properties.source.enum);
  assert.deepEqual(rules.enums.categories, schema.properties.category.enum);
  assert.deepEqual(rules.enums.reviewStatuses, schema.properties.reviewStatus.enum);
  assert.deepEqual(rules.enums.riskTags, schema.properties.riskTags.items.enum);
  assert.equal(rules.updatedAt, '2026-10-24');
});

test('loadContentRules validates structure and rejects malformed rules', async () => {
  const rules = await loadContentRules();
  assert.equal(Object.isFrozen(rules), true);
  assert.equal(Object.isFrozen(rules.enums.sources), true);
  assert.throws(() => assertValidRules(null), TypeError);
  assert.throws(() => assertValidRules({ ...rules, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => assertValidRules({ ...rules, enums: { ...rules.enums, sources: ['douyin', 'douyin'] } }), /duplicates/);
  assert.throws(() => assertValidRules({ ...rules, sourceRules: 'bad' }), /sourceRules/);
});

test('findSourceRule and classifyText use configurable rules', async () => {
  const rules = await loadContentRules();
  assert.equal(findSourceRule(rules, 'douyin').manualReviewRequired, true);
  assert.equal(findSourceRule(rules, 'nonexistent'), null);
  const guess = classifyText(rules, '导师带赚，两期必中，点击注册领取首存');
  assert.equal(guess.ruleId, 'illegal-lottery-promotion');
  assert.equal(guess.category, 'gambling-promo');
  assert.deepEqual(guess.riskTags, ['illegal-lottery', 'gambling', 'spam']);
  assert.equal(classifyText(rules, '普通科普文章'), null);
});

test('parseCalendarDate and isIsoDateLike reject impossible calendar dates', () => {
  assert.ok(parseCalendarDate('2026-10-24') instanceof Date);
  assert.ok(parseCalendarDate('2024-02-29') instanceof Date);
  assert.equal(parseCalendarDate('2026-02-29'), null);
  assert.equal(parseCalendarDate('2026-02-30'), null);
  assert.equal(parseCalendarDate('2026-13-01'), null);
  assert.equal(parseCalendarDate('2026-00-10'), null);
  assert.equal(parseCalendarDate('2026-1-01'), null);
  assert.equal(parseCalendarDate('2026/10/24'), null);
  assert.equal(parseCalendarDate(123), null);
  assert.equal(isIsoDateLike('2026-10-24'), true);
  assert.equal(isIsoDateLike('2026-12-26T07:40:23.145Z'), true);
  assert.equal(isIsoDateLike('2026-02-30'), false);
  assert.equal(isIsoDateLike('not-a-date'), false);
});

test('validateMetadata accepts a complete valid sidecar', async () => {
  const rules = await loadContentRules();
  const result = validateMetadata(sampleRecord(), { rules });
  assert.deepEqual(result, { valid: true, issues: [] });
});

test('validateMetadata reports every missing required field and unknown field', async () => {
  const rules = await loadContentRules();
  const result = validateMetadata({ title: '仅有标题', extra: true }, { rules });
  assert.equal(result.valid, false);
  const codes = result.issues.map((i) => i.code);
  for (const field of REQUIRED_FIELDS) {
    if (field === 'title') continue;
    assert.ok(codes.includes('MISSING_METADATA'), 'missing metadata code expected');
    assert.ok(result.issues.some((i) => i.code === 'MISSING_METADATA' && i.path === field), `missing ${field}`);
  }
  assert.ok(result.issues.some((i) => i.code === 'UNKNOWN_FIELD' && i.path === 'extra'));
});

test('validateMetadata rejects invalid enums, duplicate tags, and unknown fields', async () => {
  const rules = await loadContentRules();
  const result = validateMetadata(sampleRecord({
    source: 'weibo',
    category: 'gambling',
    reviewStatus: 'done',
    riskTags: ['illegal-lottery', 'made-up-tag', 'illegal-lottery'],
    notes: 'x'.repeat(2001),
  }), { rules });
  assert.equal(result.valid, false);
  const byPath = (p) => result.issues.filter((i) => i.path === p).map((i) => i.code);
  assert.deepEqual(byPath('source'), ['INVALID_ENUM']);
  assert.deepEqual(byPath('category'), ['INVALID_ENUM']);
  assert.deepEqual(byPath('reviewStatus'), ['INVALID_ENUM']);
  assert.deepEqual(byPath('riskTags[1]'), ['INVALID_ENUM']);
  assert.deepEqual(byPath('riskTags[2]'), ['DUPLICATE_RISK_TAG']);
  assert.deepEqual(byPath('notes'), ['INVALID_NOTES']);
});

test('validateMetadata enforces id, path, hash, and date constraints', async () => {
  const rules = await loadContentRules();
  const result = validateMetadata(sampleRecord({
    schemaVersion: 2,
    id: '!bad',
    originalPath: '../outside.md',
    originalSha256: 'ABCDEF',
    capturedAt: '2026-02-30',
    reviewedAt: '2026-01-01',
  }), { rules });
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues.map((i) => i.code), [
    'INVALID_SCHEMA_VERSION',
    'INVALID_ID',
    'INVALID_ORIGINAL_PATH',
    'INVALID_SHA256',
    'INVALID_DATE',
  ]);
  assert.equal(result.issues[4].path, 'capturedAt');

  const reversed = validateMetadata(sampleRecord({
    capturedAt: '2026-10-24',
    reviewedAt: '2026-01-01',
  }), { rules });
  assert.equal(reversed.valid, false);
  assert.deepEqual(reversed.issues.map((i) => [i.code, i.path]), [['INVALID_DATE', 'reviewedAt']]);
});

test('validateMetadata works without explicit rules by falling back to JSON Schema enums', () => {
  assert.equal(validateMetadata(sampleRecord()).valid, true);
  assert.ok(validateMetadata(sampleRecord({ source: 'weibo' })).issues.some((i) => i.code === 'INVALID_ENUM'));
});

test('validateMetadataCollection detects duplicate IDs and duplicate original paths', async () => {
  const rules = await loadContentRules();
  const a = sampleRecord();
  const b = sampleRecord({ id: 'legacy-article-0002', originalSha256: SHA_B });
  const result = validateMetadataCollection([a, b, { ...a }, { ...b, id: 'legacy-article-0003' }], { rules });
  assert.equal(result.valid, false);
  const dupIds = result.issues.filter((i) => i.code === 'DUPLICATE_ID');
  const dupPaths = result.issues.filter((i) => i.code === 'DUPLICATE_PATH');
  assert.equal(dupIds.length, 1);
  assert.equal(dupIds[0].firstIndex, 0);
  assert.equal(dupPaths.length, 2);
  assert.equal(result.entries.length, 4);
  assert.equal(validateMetadataCollection('not-array').valid, false);
});

test('validateSidecarFile reports invalid JSON and validates file content', async () => {
  const dir = await tmp();
  try {
    const badJson = path.join(dir, 'bad.json');
    await writeFile(badJson, '{oops', 'utf8');
    const bad = await validateSidecarFile(badJson);
    assert.equal(bad.valid, false);
    assert.equal(bad.issues[0].code, 'INVALID_JSON');

    const validFile = path.join(dir, 'good.json');
    await writeFile(validFile, JSON.stringify(sampleRecord()), 'utf8');
    assert.equal((await validateSidecarFile(validFile)).valid, true);

    const missing = await validateSidecarFile(path.join(dir, 'missing.json'));
    assert.equal(missing.issues[0].code, 'IO_ERROR');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildSidecarFromInventory creates a valid sidecar without modifying the article', async () => {
  const rules = await loadContentRules();
  const sidecar = buildSidecarFromInventory({
    name: '2026 抖音经验辑要.md',
    title: '2026 抖音经验辑要',
    sha256: SHA_A,
  }, { source: 'douyin', category: 'gambling-promo', riskTags: ['spam'], reviewStatus: 'quarantined' }, {
    rules,
    capturedAt: '2026-10-24',
  });
  assert.equal(sidecar.originalPath, 'data/legacy/articles/2026 抖音经验辑要.md');
  assert.equal(sidecar.originalSha256, SHA_A);
  assert.equal(sidecar.capturedAt, '2026-10-24');
  assert.equal(validateMetadata(sidecar, { rules }).valid, true);
  assert.throws(() => buildSidecarFromInventory({ name: 'notes.txt' }), TypeError);
});

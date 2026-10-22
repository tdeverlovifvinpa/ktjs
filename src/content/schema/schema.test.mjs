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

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

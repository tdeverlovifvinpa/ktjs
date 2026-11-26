import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertOriginalPath,
  assertValidQuarantineRecord,
  buildQuarantineRecord,
  persistQuarantineRecord,
  quarantineArticle,
  quarantineFile,
  quarantineRecordId,
} from '../../src/content/quarantine/index.mjs';
import { inspectQuarantineRecords, validateArticle, validateContent } from '../../src/content/validator/index.mjs';
import { loadRiskKeywords } from '../../src/content/risk_classifier/index.mjs';
import { loadContentRules } from '../../src/content/schema/index.mjs';
import { ContentError } from '../../src/content/errors.mjs';
import { BODIES, CORPUS_CASES, utf8Bom, writeFixture } from '../fixtures/index.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-quarantine-'));
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ContentError, `expected ContentError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('assertOriginalPath, quarantineRecordId and assertValidQuarantineRecord guard path and structure', () => {
  assert.equal(assertOriginalPath('data/legacy/articles/2026 测试.md'), 'data/legacy/articles/2026 测试.md');
  for (const bad of ['../outside.md', 'data/legacy/articles/sub/a.md', 'C:\\temp\\a.md', '', 42]) {
    expectCode(() => assertOriginalPath(bad), 'INVALID_QUARANTINE_ENTRY');
  }
  const originalPath = 'data/legacy/articles/2026 抖音经验辑要--美股财经.md';
  const id = quarantineRecordId(originalPath, 'block');
  assert.match(id, /^quarantine-.*-block$/);
  assert.equal(quarantineRecordId(originalPath, 'block'), id);

  const verdict = { decision: 'quarantine', publishBlocked: true, reviewStatus: 'quarantined', category: 'gambling-promo', severity: 'high', riskTags: ['spam'], matchedRules: ['illegal-lottery-promotion'], reasons: ['blocked'], evidence: [] };
  const record = buildQuarantineRecord({ originalPath, originalSha256: SHA_A, verdict, options: { quarantinedAt: '2026-12-03', notes: '人工确认' } });
  assert.equal(assertValidQuarantineRecord(record), record);
  assert.equal(record.quarantinedAt, '2026-12-03');
  assert.equal(record.notes, '人工确认');
  assert.equal(record.subjectToManualReview, false);

  expectCode(() => buildQuarantineRecord({ originalPath, originalSha256: 'BAD', verdict }), 'INVALID_QUARANTINE_ENTRY');
  expectCode(() => buildQuarantineRecord({ originalPath, originalSha256: SHA_A, verdict: { decision: 'unknown' } }), 'INVALID_QUARANTINE_ENTRY');
  expectCode(() => assertValidQuarantineRecord({ ...record, schemaVersion: 2 }), 'INVALID_QUARANTINE_ENTRY');
  expectCode(() => assertValidQuarantineRecord({ ...record, evidence: 'bad' }), 'INVALID_QUARANTINE_ENTRY');
  expectCode(() => assertValidQuarantineRecord(null), 'INVALID_QUARANTINE_ENTRY');
});

test('quarantineArticle separates quarantine from manual-review and allow decisions', async () => {
  const config = await loadRiskKeywords();
  const originalPath = `data/legacy/articles/${CORPUS_CASES[0].fileName}`;
  const blocked = quarantineArticle({
    originalPath,
    originalSha256: SHA_A,
    title: CORPUS_CASES[0].fileName,
    body: BODIES.promo,
    config,
    dir: '/tmp/unused',
    quarantinedAt: '2026-12-03',
  });
  assert.equal(blocked.persisted, true);
  assert.equal(blocked.verdict.decision, 'quarantine');
  assert.equal(blocked.record.decision, 'quarantine');
  assert.equal(blocked.record.id, quarantineRecordId(originalPath, 'block'));
  assert.match(blocked.filePath, /quarantine-.*-block\.json$/);

  const review = quarantineArticle({
    originalPath: `data/legacy/articles/${CORPUS_CASES[1].fileName}`,
    originalSha256: SHA_B,
    title: CORPUS_CASES[1].fileName,
    body: BODIES.warning,
    config,
  });
  assert.equal(review.verdict.decision, 'manual-review');
  assert.equal(review.record.id, quarantineRecordId(`data/legacy/articles/${CORPUS_CASES[1].fileName}`, 'review'));
  assert.equal(review.record.subjectToManualReview, true);

  const allowed = quarantineArticle({
    originalPath,
    originalSha256: SHA_A,
    title: '阅读笔记',
    body: BODIES.informational,
    config,
  });
  assert.equal(allowed.persisted, false);
  assert.equal(allowed.record, null);
  assert.equal(allowed.filePath, null);
});

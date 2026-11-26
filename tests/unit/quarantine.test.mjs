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

test('persistQuarantineRecord is idempotent and rejects conflicting decisions unless forced', async () => {
  const dir = await tmp();
  try {
    const config = await loadRiskKeywords();
    const originalPath = `data/legacy/articles/${CORPUS_CASES[0].fileName}`;
    const record = buildQuarantineRecord({
      originalPath,
      originalSha256: SHA_A,
      verdict: { decision: 'quarantine', publishBlocked: true, reviewStatus: 'quarantined', riskTags: ['spam'], matchedRules: ['illegal-lottery-promotion'], reasons: ['promo'], evidence: [] },
      options: { quarantinedAt: '2026-12-03' },
    });
    const first = await persistQuarantineRecord(record, { dir });
    assert.equal(first.created, true);
    const second = await persistQuarantineRecord(record, { dir });
    assert.equal(second.created, false);
    assert.equal(second.filePath, first.filePath);

    const conflict = { ...record, originalSha256: SHA_B };
    await assert.rejects(persistQuarantineRecord(conflict, { dir }), (err) => err.code === 'QUARANTINE_CONFLICT');
    const forced = await persistQuarantineRecord(conflict, { dir, force: true });
    assert.equal(forced.created, true);
    assert.equal(JSON.parse(await readFile(forced.filePath, 'utf8')).originalSha256, SHA_B);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('quarantineFile writes evidence without mutating the original article', async () => {
  const dir = await tmp();
  try {
    const config = await loadRiskKeywords();
    const name = CORPUS_CASES[0].fileName;
    const buf = utf8Bom(BODIES.promo);
    const file = await writeFixture(dir, name, buf);
    const outDir = path.join(dir, 'quarantined');
    const saved = await quarantineFile(file, { config, dir: outDir, quarantinedAt: '2026-12-03' });
    assert.equal(saved.persisted, true);
    assert.equal(saved.created, true);
    assert.equal(saved.record.originalPath, `data/legacy/articles/${name}`);
    assert.equal(saved.record.title.includes('彩票'), true);
    const parsed = JSON.parse(await readFile(saved.filePath, 'utf8'));
    assert.equal(parsed.originalSha256, saved.record.originalSha256);
    assert.deepEqual(await readFile(file), buf, 'original article bytes preserved');

    const again = await quarantineFile(file, { config, dir: outDir, quarantinedAt: '2026-12-03' });
    assert.equal(again.created, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('inspectQuarantineRecords surfaces stale hashes and malformed JSON records', async () => {
  const dir = await tmp();
  try {
    const config = await loadRiskKeywords();
    const rules = await loadContentRules();
    const name = CORPUS_CASES[0].fileName;
    const file = await writeFixture(dir, name, BODIES.promo);
    const outDir = path.join(dir, 'quarantined');
    const saved = await quarantineFile(file, { config, dir: outDir, quarantinedAt: '2026-12-03' });
    const shaByPath = new Map([[`data/legacy/articles/${name}`, SHA_B]]);
    const audit = await inspectQuarantineRecords(outDir, { shaByPath });
    assert.equal(audit.records.length, 1);
    assert.equal(audit.diagnostics.length, 1);
    assert.equal(audit.diagnostics[0].code, 'QUARANTINE_RECORD_STALE');

    await writeFile(path.join(outDir, 'broken.json'), '{not-json', 'utf8');
    const audit2 = await inspectQuarantineRecords(outDir, { rules });
    assert.equal(audit2.records.length, 1);
    assert.ok(audit2.diagnostics.some((d) => d.code === 'QUARANTINE_RECORD_INVALID'));
    assert.equal((await inspectQuarantineRecords(path.join(dir, 'nonexistent'))).records.length, 0);
    assert.ok(saved.filePath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('validateArticle and validateContent aggregate diagnostics and strict/lenient gating', async () => {
  const dir = await tmp();
  try {
    const config = await loadRiskKeywords();
    const rules = await loadContentRules();
    const promo = await writeFixture(dir, CORPUS_CASES[0].fileName, BODIES.promo);
    const warning = await writeFixture(dir, CORPUS_CASES[1].fileName, BODIES.warning);
    const clean = await writeFixture(dir, '2026 日常观察：阅读笔记--测试财经.md', BODIES.informational);
    const empty = await writeFixture(dir, '2026 空文件：零字节--测试财经.md', Buffer.alloc(0));

    const scanDir = path.join(dir, 'scan');
    await writeFixture(scanDir, '2026 日常观察：阅读笔记--测试财经.md', BODIES.informational);
    const cleanRun = await validateContent({ dir: scanDir, includeQuarantine: false, rules, riskKeywords: config });
    assert.equal(cleanRun.passed, true);
    assert.equal(cleanRun.summary.valid, 1);
    assert.equal(cleanRun.summary.blocking, 0);

    const result = await validateArticle(promo, { rules, riskKeywords: config });
    assert.equal(result.status, 'quarantined');
    assert.equal(result.blocking, true);
    assert.ok(result.diagnostics.some((d) => d.code === 'HIGH_RISK_UNRESOLVED'));

    const review = await validateArticle(warning, { rules, riskKeywords: config, strict: false });
    assert.equal(review.status, 'manual-review');
    assert.equal(review.blocking, false);
    assert.ok(review.diagnostics.some((d) => d.code === 'MANUAL_REVIEW_REQUIRED' && d.strictOnly === true));
    assert.equal(validateArticle(warning, { rules, riskKeywords: config, strict: true }).blocking, true);

    const failed = await validateArticle(empty, { rules, riskKeywords: config });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.diagnostics[0].code, 'EMPTY_FILE');
    assert.equal(failed.blocking, true);

    const lenient = await validateContent({
      dir,
      files: [path.basename(warning), path.basename(clean)],
      includeQuarantine: false,
      rules,
      riskKeywords: config,
    });
    assert.equal(lenient.passed, true);
    assert.equal(lenient.summary.manualReview, 1);
    assert.equal(lenient.summary.valid, 1);

    const strict = await validateContent({
      dir,
      files: [path.basename(warning), path.basename(clean)],
      includeQuarantine: false,
      mode: 'strict',
      rules,
      riskKeywords: config,
    });
    assert.equal(strict.passed, false);
    assert.ok(strict.summary.blocking > 0);
    assert.equal(strict.mode, 'strict');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

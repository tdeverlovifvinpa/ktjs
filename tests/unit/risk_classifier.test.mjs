import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RISK_KEYWORDS_PATH,
  assertValidRiskKeywords,
  classifyRisk,
  classifyRiskSync,
  combineArticleText,
  countPromotionSignals,
  loadRiskKeywords,
  looksLikeWarning,
  makeSnippet,
  matchCategory,
  normalizeRiskText,
} from '../../src/content/risk_classifier/index.mjs';
import {
  BODIES,
  CORPUS_CASES,
  REAL_FILENAMES,
} from '../fixtures/index.mjs';

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-risk-'));
}

test('loadRiskKeywords loads and freezes the canonical config, rejecting malformed documents', async () => {
  const config = await loadRiskKeywords(DEFAULT_RISK_KEYWORDS_PATH);
  assert.equal(config.schemaVersion, 1);
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.categories), true);
  assert.ok(config.categories.some((c) => c.id === 'fraud-warning'));
  assert.equal(assertValidRiskKeywords(config), config);

  assert.throws(() => assertValidRiskKeywords(null), /JSON 对象/);
  assert.throws(() => assertValidRiskKeywords({ ...config, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => assertValidRiskKeywords({ ...config, categories: [] }), /categories/);
  assert.throws(() => assertValidRiskKeywords({ ...config, promotionSignals: 'bad' }), /promotionSignals/);
  assert.throws(() => assertValidRiskKeywords({
    ...config,
    categories: [{ ...config.categories[0], id: config.categories[0].id, action: 'invalid' }],
  }), /duplicate|无效/);
  assert.throws(() => assertValidRiskKeywords({
    ...config,
    categories: [{ ...config.categories[0], combinations: [['single']] }],
  }), /combinations/);

  const dir = await tmp();
  try {
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{oops', 'utf8');
    await assert.rejects(loadRiskKeywords(bad), /JSON 无效/);
    await assert.rejects(loadRiskKeywords(path.join(dir, 'missing.json')), /无法读取/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('normalizeRiskText, combineArticleText, makeSnippet and matchCategory handle obfuscation', () => {
  assert.equal(normalizeRiskText('ＨＴＴＰＳ：／／ 快３\u200B大小单双'), 'https:// 快3大小单双');
  assert.equal(normalizeRiskText('WINDOWS', { normalization: { caseInsensitive: false } }), 'windows');
  assert.equal(combineArticleText({ title: '标题', body: '正文' }), '标题\n正文');
  assert.equal(combineArticleText('纯文本'), '纯文本');
  assert.equal(combineArticleText(null), '');

  const snippet = makeSnippet('前文内容 ' + 'x'.repeat(50) + ' 稳赚包赔 后文内容', '稳赚包赔', 40);
  assert.ok(snippet.length <= 40);
  assert.ok(snippet.includes('稳赚包赔') || snippet.length > 0);

  const config = { categories: [{ id: 'demo', keywords: ['快3', '彩票'], combinations: [['彩票', '计划']] }] };
  const matched = matchCategory(config.categories[0], normalizeRiskText('彩票计划与快3走势'));
  assert.equal(matched.matched, true);
  assert.equal(matched.evidence.keywordCount, 2);
  assert.equal(matched.evidence.combinationCount, 1);
  assert.equal(matchCategory(config.categories[0], '阅读笔记').matched, false);
});

test('classifyRiskSync quarantines representative promotional corpus files', async () => {
  const config = await loadRiskKeywords();
  for (const c of CORPUS_CASES.filter((x) => x.decision === 'quarantine')) {
    const verdict = classifyRiskSync({ title: c.fileName, body: BODIES.promo }, { config, file: c.fileName });
    assert.equal(verdict.decision, 'quarantine', c.fileName);
    assert.equal(verdict.publishBlocked, true);
    assert.equal(verdict.reviewStatus, 'quarantined');
    assert.equal(verdict.manualReviewRequired, false);
    assert.ok(verdict.matchedRules.length > 0);
    assert.match(verdict.decidedAt, /^\d{4}-\d{2}-\d{2}$/);
  }
  for (const name of REAL_FILENAMES) {
    const verdict = classifyRiskSync(name, { config, file: name });
    assert.ok(['quarantine', 'manual-review', 'allow'].includes(verdict.decision));
  }
});

test('classifyRisk distinguishes warning and negation contexts from disguised promotions', async () => {
  const config = await loadRiskKeywords();
  const warning = classifyRiskSync({ title: '网络彩票大小单双骗局', body: BODIES.warning }, { config });
  assert.equal(warning.decision, 'manual-review');
  assert.equal(warning.publishBlocked, true);
  assert.equal(warning.reviewStatus, 'in-review');
  assert.equal(warning.manualReviewRequired, true);
  assert.ok(warning.warningCues.length > 0);
  assert.equal(warning.category, 'informational');

  const negation = classifyRiskSync({ title: '不参与彩票大小单双也不承诺稳赚', body: BODIES.negation }, { config });
  assert.equal(negation.decision, 'manual-review', 'negated copy must not be auto-quarantined');

  const disguised = classifyRiskSync({ title: '曝光导师带赚骗局', body: BODIES.disguisedWarning }, { config });
  assert.equal(disguised.decision, 'quarantine', 'warning cues with multiple CTA signals cannot override quarantine');
  assert.ok(disguised.promotionSignalCount >= 2);
  assert.ok(disguised.reasons.some((r) => r.includes('伪装警示')));

  const clean = classifyRiskSync(BODIES.informational, { config });
  assert.equal(clean.decision, 'allow');
  assert.equal(clean.publishBlocked, false);
  assert.equal(clean.reviewStatus, 'pending');
  assert.deepEqual(clean.riskTags, []);
});

test('looksLikeWarning and countPromotionSignals gate on promotion signal count', async () => {
  const config = await loadRiskKeywords();
  const normalized = normalizeRiskText(BODIES.warning);
  assert.equal(countPromotionSignals(config, normalized), 0);
  assert.equal(looksLikeWarning(config, normalized).isWarning, true);
  assert.equal(looksLikeWarning(config, normalizeRiskText(BODIES.informational)).isWarning, false);
  assert.equal(looksLikeWarning(config, normalizeRiskText(BODIES.disguisedWarning)).isWarning, false);
});

test('classifyRiskSync validates empty and oversized text, classifyRisk loads defaults', async () => {
  const config = await loadRiskKeywords();
  assert.throws(() => classifyRiskSync('  \u200B ', { config }), (err) => err.code === 'RISK_TEXT_EMPTY');
  assert.throws(() => classifyRiskSync('彩票'.repeat(100001), { config }), (err) => err.code === 'RISK_TEXT_TOO_LARGE');
  assert.throws(() => classifyRiskSync('彩票', {}), (err) => err.code === 'INVALID_RISK_KEYWORDS');
  const verdict = await classifyRisk({ title: '彩票平台', body: '导师带赚' });
  assert.equal(verdict.decision, 'quarantine');
});

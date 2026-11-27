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

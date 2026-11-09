#!/usr/bin/env node
/**
 * Unified CLI for content validation, audit reporting, and quarantine listing.
 *
 * Commands:
 *   check            Run the unified validation core (lenient or strict).
 *   report           Generate a JSON or Markdown audit report on disk.
 *   quarantine-list  List persisted quarantine / manual-review records.
 *
 * Both strict and lenient modes emit stable error codes and file/line locations;
 * strict mode additionally blocks unresolved manual-review entries so CI can
 * fail on any unaddressed high-risk or invalid item.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateContent,
  DEFAULT_ARTICLES_DIR,
  DEFAULT_REPORTS_DIR,
  VALIDATION_MODES,
} from '../content/validator/index.mjs';
import {
  renderReport,
  writeReport,
  formatDiagnosticsText,
  ERROR_CODE_DESCRIPTIONS,
} from '../content/report/index.mjs';
import { inspectQuarantineRecords, DEFAULT_QUARANTINE_DIR } from '../content/validator/index.mjs';
import { ERROR_CODES, formatDiagnostic } from '../errors/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const COMMANDS = Object.freeze(['check', 'report', 'quarantine-list']);

const USAGE = `用法: node src/cli/index.mjs <check|report|quarantine-list> [选项]

命令:
  check            执行统一校验，输出 JSON / Markdown / text 诊断
  report           生成 JSON 或 Markdown 审计报告到 data/reports/
  quarantine-list  列出隔离与人工复核记录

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

通用选项:
  --dir <目录>            文章目录（默认 data/legacy/articles）
  --file <文件名>         指定单个文件（可重复）
  --limit <N>             最多检查 N 个文件
  --strict                严格模式：未解决的人工复核条目也会阻断 CI
  --mode <lenient|strict> 校验模式（默认 lenient）
  --format <json|markdown|text>  输出格式（report 默认 markdown，其余默认 json）
  --no-quarantine         跳过隔离记录审计
  --out <路径>            报告输出文件路径（report 命令）
  --report-dir <目录>     报告输出目录（report 命令，默认 data/reports）
  --quarantine-dir <目录> 隔离记录目录（默认 data/quarantined）
  --help, -h              显示帮助

退出码:
  0  无阻断项
  1  存在阻断项或参数/执行错误
`;

/** Parse CLI arguments into a deterministic options object. */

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
export function parseArgs(argv = []) {
  const options = {
    command: null,
    dir: DEFAULT_ARTICLES_DIR,
    files: null,
    limit: null,
    strict: false,
    mode: null,
    format: null,
    includeQuarantine: true,
    out: null,
    reportDir: DEFAULT_REPORTS_DIR,
    quarantineDir: DEFAULT_QUARANTINE_DIR,
    help: false,
    codes: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--no-quarantine') options.includeQuarantine = false;
    else if (arg === '--codes') options.codes = true;
    else if (arg === '--dir') options.dir = path.resolve(argv[++i] ?? DEFAULT_ARTICLES_DIR);
    else if (arg === '--file') {
      options.files = options.files ?? [];
      const value = argv[++i];
      if (!value) throw new Error('--file 需要一个文件名');
      options.files.push(value);
    } else if (arg === '--limit') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 0) throw new Error('--limit 需要非负整数');
      options.limit = value;
    } else if (arg === '--mode') {
      const value = argv[++i];
      if (!VALIDATION_MODES.includes(value)) throw new Error(`不支持的校验模式: ${value}`);
      options.mode = value;
    } else if (arg === '--format') {
      options.format = argv[++i] ?? 'json';
      if (!['json', 'markdown', 'md', 'text'].includes(options.format)) {
        throw new Error(`不支持的输出格式: ${options.format}`);
      }
    } else if (arg === '--out') {
      options.out = argv[++i];
      if (!options.out) throw new Error('--out 需要一个文件路径');
    } else if (arg === '--report-dir') {
      options.reportDir = path.resolve(argv[++i] ?? DEFAULT_REPORTS_DIR);
    } else if (arg === '--quarantine-dir') {
      options.quarantineDir = path.resolve(argv[++i] ?? DEFAULT_QUARANTINE_DIR);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}`);
    } else if (!options.command) {
      if (!COMMANDS.includes(arg)) throw new Error(`未知命令: ${arg}`);
      options.command = arg;
    } else {
      throw new Error(`多余的位置参数: ${arg}`);
    }
  }
  options.format = options.format ?? (options.command === 'report' ? 'markdown' : 'json');
  if (options.command === 'report' && options.format === 'text') {
    throw new Error('report 命令仅支持 json 或 markdown 格式');
  }
  return options;
}

/** Build a deterministic error code catalog payload. */
export function describeErrorCodes() {
  return {
    schemaVersion: 1,
    count: Object.keys(ERROR_CODES).length,
    codes: Object.fromEntries(Object.keys(ERROR_CODES).map((code) => [code, ERROR_CODE_DESCRIPTIONS[code] ?? code])),
  };
}

/** Execute the `check` command. */
export async function runCheck(options = {}) {
  const report = await validateContent(options);
  const format = options.format ?? 'json';
  if (format === 'text') {
    const s = report.summary;
    const lines = [
      `[check] ${report.mode} 模式: ${s.valid}/${s.total} 有效, ${s.quarantined} 隔离, ${s.manualReview} 待复核, ${s.failed} 失败, ${s.blocking} 阻断项`,
      formatDiagnosticsText(report.diagnostics),
    ];
    return { report, output: `${lines.join('\n')}\n` };
  }
  return { report, output: renderReport(report, format) };
}

/** Execute the `report` command and persist the audit report. */
export async function runReport(options = {}) {
  const report = await validateContent(options);
  const format = options.format === 'json' ? 'json' : 'markdown';
  const filePath = await writeReport(report, {
    format,
    dir: options.reportDir ?? DEFAULT_REPORTS_DIR,
    fileName: options.out ?? null,
  });
  const output = format === 'json'
    ? renderReport(report, 'json')
    : JSON.stringify({ reportPath: filePath, passed: report.passed, summary: report.summary }, null, 2) + '\n';
  return { report, filePath, output };
}

/** Execute the `quarantine-list` command. */
export async function runQuarantineList(options = {}) {
  const dir = options.quarantineDir ?? DEFAULT_QUARANTINE_DIR;
  const { records, diagnostics } = await inspectQuarantineRecords(dir);
  const payload = {
    schemaVersion: 1,
    command: 'quarantine-list',
    generatedAt: new Date().toISOString(),
    directory: dir,
    count: records.length,
    invalid: diagnostics.length,
    records,
    diagnostics,
  };
  const format = options.format ?? 'json';
  if (format === 'text') {
    const lines = [`[quarantine-list] ${records.length} 条记录, ${diagnostics.length} 条无效`];
    for (const rec of records) {
      lines.push(`  ${rec.id} [${rec.decision}] ${rec.originalPath} (${rec.severity}) ${formatDiagnostic({
        severity: 'info', stage: 'quarantine', code: rec.decision, file: rec.id, location: null, message: (rec.matchedRules ?? []).join(', '), hint: null,
      })}`);
    }
    for (const d of diagnostics) lines.push(`  ${formatDiagnostic(d)}`);
    return { payload, output: `${lines.join('\n')}\n` };
  }
  return { payload, output: renderReport(payload, format) };
}

/** Dispatch a parsed command, returning `{ exitCode, output }`. */
export async function execute(argv = []) {
  const options = parseArgs(argv);
  if (options.help || options.codes) {
    return { exitCode: 0, output: options.codes ? `${JSON.stringify(describeErrorCodes(), null, 2)}\n` : USAGE };
  }
  try {
    if (options.command === 'check') {
      const { report, output } = await runCheck(options);
      return { exitCode: report.passed ? 0 : 1, output };
    }
    if (options.command === 'report') {
      const { report, output } = await runReport(options);
      return { exitCode: report.passed ? 0 : 1, output };
    }
    if (options.command === 'quarantine-list') {
      const { payload, output } = await runQuarantineList(options);
      return { exitCode: payload.invalid > 0 ? 1 : 0, output };
    }
    return { exitCode: 1, output: `${USAGE}\n` };
  } catch (err) {
    const code = err?.code && ERROR_CODES[err.code] ? err.code : 'INVALID_OPTION';
    return {
      exitCode: 1,
      output: `[error] [cli/${code}] ${err instanceof Error ? err.message : String(err)}\n`,
    };
  }
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { exitCode, output } = await execute(process.argv.slice(2));
  process.stdout.write(output);
  process.exitCode = exitCode;
}

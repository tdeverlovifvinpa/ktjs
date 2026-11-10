/**
 * Audit report rendering and persistence.
 *
 * Converts unified validation results into machine-readable JSON or a
 * CI-friendly Markdown report with summary, structured error codes, and
 * file/line location for every diagnostic.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDiagnostic, isBlockingIssue } from '../../errors/index.mjs';
import { DEFAULT_REPORTS_DIR } from '../validator/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const REPORT_FORMATS = Object.freeze(['json', 'markdown', 'md']);

/** Escape Markdown table cell content. */
function cell(value) {
  return String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Render the unified validation payload as pretty-printed JSON. */
export function renderJsonReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Render a human/CI-readable Markdown audit report. */
export function renderMarkdownReport(report) {
  const s = report.summary;
  const lines = [
    `# 内容校验审计报告`,
    '',
    `- 生成时间: ${report.checkedAt}`,
    `- 校验模式: ${report.mode}${report.strict ? '（严格模式）' : '（宽松模式）'}`,
    `- 目标目录: \`${report.directory}\``,
    `- 结论: ${report.passed ? '✅ 通过' : '❌ 未通过（存在阻断项）'}`,
    '',
    '## 汇总',
    '',
    '| 指标 | 数量 |',
    '| --- | ---: |',
    `| 检查条目 | ${s.total} |`,
    `| 有效条目 | ${s.valid} |`,
    `| 高风险已隔离 | ${s.quarantined} |`,
    `| 待人工复核 | ${s.manualReview} |`,
    `| 解析失败 | ${s.failed} |`,
    `| 归一化条目 | ${s.normalized} |`,
    `| 错误诊断 | ${s.errors} |`,
    `| 警告诊断 | ${s.warnings} |`,
    `| 阻断项 | ${s.blocking} |`,
    `| 隔离记录 | ${s.quarantineRecords} |`,
    '',
  ];

  const blocking = report.diagnostics.filter((d) => isBlockingIssue(d, { strict: report.strict }));
  lines.push('## 阻断项', '');
  if (blocking.length === 0) {
    lines.push('无阻断项。', '');
  } else {
    lines.push('| 严重级别 | 错误码 | 文件 | 定位 | 说明 |', '| --- | --- | --- | --- | --- |');
    for (const d of blocking) {
      lines.push(`| ${cell(d.severity)} | \`${cell(d.code)}\` | ${cell(d.file)} | ${cell(d.location)} | ${cell(d.message)} |`);
    }
    lines.push('');
  }

  lines.push('## 全部诊断', '');
  if (report.diagnostics.length === 0) {
    lines.push('无诊断信息。', '');
  } else {
    lines.push('| 级别 | 阶段 | 错误码 | 文件 | 行/列 | 说明 |', '| --- | --- | --- | --- | --- | --- |');
    for (const d of report.diagnostics) {
      const pos = d.location ?? '—';
      lines.push(`| ${cell(d.severity)} | ${cell(d.stage)} | \`${cell(d.code)}\` | ${cell(d.file)} | ${cell(pos)} | ${cell(d.message)} |`);
    }
    lines.push('');
  }

  lines.push('## 条目判定', '');
  if (report.results.length === 0) {
    lines.push('无检查条目。', '');
  } else {
    lines.push('| 文件 | 状态 | 判定 | 规则 | 摘要 |', '| --- | --- | --- | --- | --- |');
    for (const r of report.results) {
      lines.push(`| ${cell(r.file)} | ${cell(r.status)} | ${cell(r.verdict?.decision)} | ${cell((r.verdict?.matchedRules ?? []).join(', '))} | ${cell(r.verdict?.reasons?.[0] ?? r.diagnostics?.[0]?.message ?? '—')} |`);
    }
    lines.push('');
  }

  lines.push('## 隔离记录清单', '');
  if (report.quarantineRecords.length === 0) {
    lines.push('无隔离记录。', '');
  } else {
    lines.push('| ID | 决定 | 原始文件 | 风险等级 | 规则 |', '| --- | --- | --- | --- | --- |');
    for (const rec of report.quarantineRecords) {
      lines.push(`| \`${cell(rec.id)}\` | ${cell(rec.decision)} | ${cell(rec.originalPath)} | ${cell(rec.severity)} | ${cell((rec.matchedRules ?? []).join(', '))} |`);
    }
    lines.push('');
  }

  lines.push('## 错误码说明', '');
  lines.push('| 错误码 | 含义 |', '| --- | --- |');
  for (const [code, meaning] of Object.entries(ERROR_CODE_DESCRIPTIONS)) {
    lines.push(`| \`${cell(code)}\` | ${cell(meaning)} |`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/** Stable Chinese descriptions for every error code. */
export const ERROR_CODE_DESCRIPTIONS = Object.freeze({
  FILE_NOT_FOUND: '文件不存在',
  NOT_A_FILE: '目标不是普通文件',
  FILE_TOO_LARGE: '文件体积超过上限',
  EMPTY_FILE: '文件为空',
  WHITESPACE_ONLY_FILE: '文件仅含空白字符',
  INVALID_UTF8: 'UTF-8 编码无效',
  UNSUPPORTED_ENCODING: '不支持的字符编码',
  READ_FAILED: '文件读取失败',
  INVALID_EXTENSION: '文件扩展名不是 .md',
  FILENAME_TOO_LONG: '文件名超长',
  INVALID_FILENAME_CHARS: '文件名含非法字符',
  MISSING_SEPARATOR: '文件名缺少标题/发布方分隔符',
  AMBIGUOUS_SEPARATOR: '文件名分隔符存在歧义',
  EMPTY_SEGMENT: '文件名存在空片段',
  INVALID_DATE_PREFIX: '日期前缀格式无效',
  UNKNOWN_SOURCE: '无法识别来源',
  EMPTY_TITLE: '标题为空',
  TITLE_TOO_LONG: '标题超过长度上限',
  BOM_REMOVED: '已移除 BOM',
  FORBIDDEN_CONTROL_CHAR: '包含禁止的控制字符',
  NORMALIZATION_LIMIT_EXCEEDED: '归一化超出限制',
  INVALID_RISK_KEYWORDS: '风险关键词配置无效',
  RISK_TEXT_TOO_LARGE: '风险判定文本过大',
  RISK_TEXT_EMPTY: '风险判定文本为空',
  QUARANTINE_FAILED: '隔离写入失败',
  QUARANTINE_CONFLICT: '隔离记录冲突',
  INVALID_QUARANTINE_ENTRY: '隔离条目无效',
  INVALID_OPTION: '命令行参数无效',
  UNKNOWN_COMMAND: '未知命令',
  INVALID_TARGET_DIRECTORY: '目标目录无效',
  NO_TARGETS: '未找到待检查文件',
  ARTICLE_INVALID: '文章结构或内容无效',
  METADATA_INVALID: '元数据无效',
  HIGH_RISK_UNRESOLVED: '未解决的高风险条目',
  MANUAL_REVIEW_REQUIRED: '需要人工复核的条目',
  QUARANTINE_RECORD_STALE: '隔离记录与原文哈希不一致',
  QUARANTINE_RECORD_INVALID: '隔离记录格式无效',
  REPORT_WRITE_FAILED: '审计报告写入失败',
});

/** Render a report in the requested format. */
export function renderReport(report, format = 'json') {
  if (format === 'json') return renderJsonReport(report);
  if (format === 'markdown' || format === 'md') return renderMarkdownReport(report);
  throw new Error(`不支持的报告格式: ${format}（仅支持 json 或 markdown）`);
}

/** Write a report to disk, creating parent directories as needed. */
export async function writeReport(report, { format = 'json', dir = DEFAULT_REPORTS_DIR, fileName = null } = {}) {
  const ext = format === 'json' ? 'json' : 'md';
  const name = fileName ?? `audit-${report.command ?? 'check'}-${report.mode ?? 'lenient'}-${report.checkedAt.slice(0, 10)}.${ext}`;
  const target = path.isAbsolute(name) ? name : path.join(dir, name);
  const content = renderReport(report, format);
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  } catch (err) {
    throw new Error(`报告写入失败 (${target}): ${err.message}`, { cause: err });
  }
  return target;
}

/** Format diagnostics as compact text lines for CLI stdout. */
export function formatDiagnosticsText(diagnostics) {
  if (diagnostics.length === 0) return '无诊断信息';
  return diagnostics.map((d) => `  ${formatDiagnostic(d)}`).join('\n');
}

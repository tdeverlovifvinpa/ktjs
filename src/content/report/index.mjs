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

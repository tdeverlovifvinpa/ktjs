/**
 * Deterministic report materialization for release verification.
 *
 * Strips volatile fields, sorts every collection by stable keys, and serializes
 * reports in canonical JSON or Markdown so repeated runs on unchanged inputs
 * produce byte-identical output.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODE_DESCRIPTIONS, renderMarkdownReport } from './index.mjs';
import { ROOT } from '../validator/index.mjs';

export const REPORT_SCHEMA_VERSION = 2;
export const DEFAULT_REPORTS_DIR = path.join(ROOT, 'data', 'reports');
export const DEFAULT_STABLE_REPORT_NAME = 'audit-stable.json';

/** Recursively sort object keys and arrays of objects with stable identifiers. */
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(canonicalize).sort((a, b) => {
      const sa = stableOrderKey(a);
      const sb = stableOrderKey(b);
      return sa === sb ? 0 : (sa < sb ? -1 : 1);
    });
  }
  const out = {};
  for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const v = value[key];
    if (v === undefined) continue;
    out[key] = canonicalize(v);
  }
  return out;
}

/** Build a stable string ordering key for diagnostics, results, and records. */
function stableOrderKey(item) {
  if (item === null || typeof item !== 'object') return String(item ?? '');
  const fields = ['file', 'name', 'id', 'code', 'originalPath', 'stage', 'severity', 'message'];
  for (const field of fields) {
    if (typeof item[field] === 'string') return item[field];
  }
  return JSON.stringify(item);
}

/**
 * Normalize a validation report into a release-stable payload.
 * Volatile timestamps (`checkedAt`, `generatedAt`) are removed so that the same
 * article corpus always produces the same bytes.
 */
export function stabilizeReport(report) {
  const { checkedAt, generatedAt, ...rest } = report;
  const base = canonicalize({
    ...rest,
    schemaVersion: REPORT_SCHEMA_VERSION,
    command: rest.command ?? 'check',
  });
  return {
    ...base,
    stable: true,
    errorCodeDescriptions: ERROR_CODE_DESCRIPTIONS,
  };
}

/** Render a report deterministically in JSON or Markdown. */
export function renderStableReport(report, format = 'json') {
  const stable = stabilizeReport(report);
  if (format === 'json') return `${JSON.stringify(stable, null, 2)}\n`;
  if (format === 'markdown' || format === 'md') {
    const lines = [
      '# 稳定审计报告',
      '',
      `- 校验模式: ${stable.mode}`,
      `- 结论: ${stable.passed ? '通过' : '未通过'}`,
      `- 条目数: ${stable.summary?.total ?? 0}`,
      `- 阻断项: ${stable.summary?.blocking ?? 0}`,
      '',
      renderMarkdownReport(stable).replace(/^- 生成时间: .*\n/m, '- 生成时间: 已省略（稳定输出）\n'),
    ];
    return `${lines.join('\n')}\n`;
  }
  throw new Error(`不支持的稳定报告格式: ${format}`);
}

/** Compute the SHA-256 fingerprint of a stable report rendering. */
export function reportFingerprint(report, format = 'json') {
  return createHash('sha256').update(renderStableReport(report, format), 'utf8').digest('hex');
}

/** Write a stable report atomically; unchanged target files are not rewritten. */
export async function writeStableReport(report, {
  format = 'json',
  dir = DEFAULT_REPORTS_DIR,
  fileName = null,
} = {}) {
  const ext = format === 'json' ? 'json' : 'md';
  const name = fileName ?? `audit-stable.${ext}`;
  const target = path.isAbsolute(name) ? name : path.join(dir, name);
  const content = renderStableReport(report, format);
  const sha256 = reportFingerprint(report, format);
  await mkdir(path.dirname(target), { recursive: true });
  const existing = await readFile(target, 'utf8').catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (existing === content) {
    return { filePath: target, changed: false, sha256, content };
  }
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return { filePath: target, changed: true, sha256, content };
}

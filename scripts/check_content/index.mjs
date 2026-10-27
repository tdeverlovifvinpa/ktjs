#!/usr/bin/env node
/**
 * Structured content checker for legacy Markdown files.
 *
 * Orchestrates src/content/ loader -> parser -> normalizer without mutating
 * the source files. Emits JSON (default) or human-readable diagnostics with
 * stable error codes, stage, file, line/column/byte offset, and hints.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  processFile,
  loadContentRules,
  formatContentError,
  isContentError,
  ContentError,
} from '../../src/content/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_TARGET = path.join(ROOT, 'data', 'legacy', 'articles');

/** Parse CLI arguments into a deterministic options object. */
export function parseArgs(argv = []) {
  const options = {
    dir: DEFAULT_TARGET,
    files: null,
    format: 'json',
    limit: null,
    strict: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--format') options.format = argv[++i] ?? 'json';
    else if (arg === '--dir') options.dir = path.resolve(argv[++i] ?? DEFAULT_TARGET);
    else if (arg === '--limit') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 0) {
        throw new ContentError({
          code: 'AMBIGUOUS_SEPARATOR',
          stage: 'parser',
          message: '--limit 需要非负整数',
          hint: '例如 --limit 20',
        });
      }
      options.limit = value;
    } else if (arg === '--strict') options.strict = true;
    else if (arg === '--file') {
      options.files = options.files ?? [];
      options.files.push(argv[++i]);
    } else {
      throw new ContentError({
        code: 'INVALID_FILENAME_CHARS',
        stage: 'parser',
        message: `未知参数: ${arg}`,
        hint: '使用 --help 查看可用参数',
      });
    }
  }
  if (options.format !== 'json' && options.format !== 'text') {
    throw new ContentError({
      code: 'AMBIGUOUS_SEPARATOR',
      stage: 'parser',
      message: `不支持的输出格式: ${options.format}`,
      hint: '仅支持 json 或 text',
    });
  }
  return options;
}

/** Collect target .md filenames in deterministic order. */
export async function listTargets(dir) {
  const info = await stat(dir).catch(() => null);
  if (!info || !info.isDirectory()) {
    throw new ContentError({
      code: 'FILE_NOT_FOUND',
      stage: 'loader',
      file: path.basename(dir),
      message: `目标目录不存在: ${dir}`,
      hint: '使用 --dir 指定包含 .md 文件的目录',
    });
  }
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/**
 * Check every selected file and return a structured report.
 * Diagnostics never throw; each file's failure is captured as a ContentError JSON object.
 */
export async function checkContent(options = {}) {
  const rules = options.rules ?? (await loadContentRules());
  const dir = options.dir ?? DEFAULT_TARGET;
  const targets = options.files ?? (await listTargets(dir));
  const selected = options.limit === null || options.limit === undefined
    ? targets
    : targets.slice(0, options.limit);

  const articles = [];
  const errors = [];
  let normalizedCount = 0;

  for (const name of selected) {
    const abs = path.isAbsolute(name) ? name : path.join(dir, name);
    try {
      const result = await processFile(abs, { rules });
      articles.push(result);
      if (result.changes.length > 0) normalizedCount += 1;
    } catch (err) {
      const e = isContentError(err)
        ? err
        : new ContentError({
            code: 'READ_FAILED',
            stage: 'loader',
            file: path.basename(abs),
            message: err instanceof Error ? err.message : String(err),
          });
      errors.push({ file: path.basename(abs), ...e.toJSON() });
    }
  }

  return {
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    directory: dir,
    total: selected.length,
    valid: articles.length,
    normalized: normalizedCount,
    failed: errors.length,
    articles,
    errors,
  };
}

/** Render a check report as JSON or human-readable lines. */
export function formatReport(report, format = 'json') {
  if (format === 'text') {
    const lines = [
      `[check_content] ${report.valid}/${report.total} 通过, ${report.normalized} 已归一化, ${report.failed} 失败`,
    ];
    for (const issue of report.errors) {
      lines.push(`  ${formatContentError(issue)}`);
    }
    return `${lines.join('\n')}\n`;
  }
  return `${JSON.stringify(report, null, 2)}\n`;
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log('用法: node scripts/check_content/index.mjs [--dir <目录>] [--file <文件名>]... [--limit <N>] [--format json|text] [--strict]');
      process.exit(0);
    }
    const report = await checkContent(options);
    process.stdout.write(formatReport(report, options.format));
    if (options.strict && report.failed > 0) process.exitCode = 1;
  } catch (err) {
    process.stderr.write(`${formatContentError(err)}\n`);
    process.exitCode = 1;
  }
}

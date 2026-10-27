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

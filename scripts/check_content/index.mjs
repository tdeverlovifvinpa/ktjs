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

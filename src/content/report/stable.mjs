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

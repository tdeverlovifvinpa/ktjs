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

/**
 * Load and access configurable content classification / source rules.
 *
 * The rules file is the single source of truth for allowed enum values,
 * field limits, and heuristic classification hints. Metadata validation
 * never mutates legacy article content.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_RULES_PATH = path.join(ROOT, 'config', 'content-rules.json');
export const DEFAULT_SCHEMA_PATH = path.join(ROOT, 'schemas', 'article.schema.json');

/** Fields that must be present and non-empty in every sidecar record. */
export const REQUIRED_FIELDS = Object.freeze([
  'schemaVersion',
  'id',
  'title',
  'source',
  'category',
  'riskTags',
  'reviewStatus',
  'originalPath',
  'originalSha256',
  'capturedAt',
]);

/** All permitted top-level properties of a sidecar record. */
export const ALLOWED_FIELDS = Object.freeze([
  ...REQUIRED_FIELDS,
  'reviewedAt',
  'notes',
]);

/** Deep-freeze a plain JSON value so loaded rules cannot be mutated accidentally. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Validate the shape of a loaded rules document. */

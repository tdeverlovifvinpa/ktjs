/**
 * Public API for article sidecar schema, rules, and strict validation.
 */
export {
  ROOT,
  DEFAULT_RULES_PATH,
  DEFAULT_SCHEMA_PATH,
  REQUIRED_FIELDS,
  ALLOWED_FIELDS,
  assertValidRules,
  loadContentRules,
  resolveRules,
  enumSets,
  findSourceRule,
  classifyText,
} from './rules.mjs';

export {
  SCHEMA_VERSION,
  ID_PATTERN,
  ORIGINAL_PATH_PATTERN,
  SHA256_PATTERN,
  DATE_PATTERN,
  parseCalendarDate,
  isIsoDateLike,
  validateMetadata,
  validateMetadataCollection,
  validateSidecarFile,
  buildSidecarFromInventory,
} from './validator.mjs';

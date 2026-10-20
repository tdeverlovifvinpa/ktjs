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

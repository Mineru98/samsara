import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ACTIONS = ['create', 'start', 'end', 'merge'];
const cache = new Map();

function unavailable(message) {
  const error = new Error(message);
  error.code = 'ONTOLOGY_UNAVAILABLE';
  return error;
}

function ontologyRoot(root) {
  const candidate = path.resolve(root ?? process.env.ISSUE_ONTOLOGY_ROOT ?? HERE);
  if (existsSync(path.join(candidate, 'schemas'))) return candidate;
  return path.join(candidate, 'tools', 'issue-ontology');
}

function schemaError(file, message) {
  const error = new Error('온톨로지 스키마를 읽을 수 없습니다: ' + file + ': ' + message);
  error.code = 'ONTOLOGY_SCHEMA_INVALID';
  return error;
}

function readSchema(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw schemaError(file, error.message);
  }
}

const TYPES = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: Number.isInteger,
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
};
const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description']);

// The action schemas use a small slice of JSON Schema 2020-12. Any keyword outside it is
// rejected at compile time so a schema change can never be silently ignored by the guard.
function compile(schema, file) {
  if (!TYPES.object(schema)) throw schemaError(file, 'schema 는 object 여야 합니다');
  const checks = [];
  for (const [keyword, value] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword) || keyword === 'then') continue;
    if (keyword === 'type') {
      if (!Object.hasOwn(TYPES, value)) throw schemaError(file, '지원하지 않는 type: ' + value);
      checks.push((v, at) => (TYPES[value](v) ? [] : [{ instancePath: at, keyword, message: 'must be ' + value }]));
    } else if (keyword === 'const') {
      checks.push((v, at) => (isDeepStrictEqual(v, value) ? [] : [{ instancePath: at, keyword, message: 'must be equal to constant' }]));
    } else if (keyword === 'required') {
      checks.push((v, at) => (TYPES.object(v)
        ? value.filter((key) => !Object.hasOwn(v, key))
          .map((key) => ({ instancePath: at, keyword, message: "must have required property '" + key + "'" }))
        : []));
    } else if (keyword === 'properties') {
      const props = Object.entries(value).map(([key, sub]) => [key, compile(sub, file)]);
      checks.push((v, at) => (TYPES.object(v)
        ? props.flatMap(([key, check]) => (Object.hasOwn(v, key) ? check(v[key], at + '/' + key) : []))
        : []));
    } else if (keyword === 'additionalProperties') {
      if (value !== false) throw schemaError(file, 'additionalProperties 는 false 만 지원합니다');
      const known = new Set(Object.keys(schema.properties ?? {}));
      checks.push((v, at) => (TYPES.object(v)
        ? Object.keys(v).filter((key) => !known.has(key))
          .map((key) => ({ instancePath: at + '/' + key, keyword, message: 'must NOT have additional properties' }))
        : []));
    } else if (keyword === 'allOf') {
      const subs = value.map((sub) => compile(sub, file));
      checks.push((v, at) => subs.flatMap((check) => check(v, at)));
    } else if (keyword === 'if') {
      const condition = compile(value, file);
      const then = schema.then === undefined ? () => [] : compile(schema.then, file);
      checks.push((v, at) => (condition(v, at).length === 0 ? then(v, at) : []));
    } else {
      throw schemaError(file, '지원하지 않는 키워드: ' + keyword);
    }
  }
  if (Object.hasOwn(schema, 'then') && !Object.hasOwn(schema, 'if')) throw schemaError(file, 'then 에는 if 가 필요합니다');
  return (value, at = '') => checks.flatMap((check) => check(value, at));
}

function validator(file) {
  const check = compile(readSchema(file), file);
  const run = (document) => {
    run.errors = check(document);
    return run.errors.length === 0;
  };
  return run;
}

function validationError(label, errors = []) {
  const details = errors
    .map((error) => (error.instancePath || '/') + ' ' + error.message)
    .join('; ');
  const failure = new Error(
    label + ' schema validation failed' + (details ? ': ' + details : ''),
  );
  failure.code = 'ONTOLOGY_VALIDATION';
  failure.errors = errors;
  return failure;
}

export function loadOntology({ root } = {}) {
  const base = ontologyRoot(root);
  if (!existsSync(base)) throw unavailable('온톨로지 island가 없습니다: ' + base);
  if (cache.has(base)) return cache.get(base);

  const actions = Object.fromEntries(ACTIONS.map((action) => [
    action,
    validator(path.join(base, 'schemas', 'actions', action + '.schema.json')),
  ]));
  const loaded = { root: base, actions };
  cache.set(base, loaded);
  return loaded;
}

export function validateActionDocument(document, { root } = {}) {
  const action = document?.action;
  const validator = loadOntology({ root }).actions[action];
  if (!validator) throw new Error('지원하지 않는 action: ' + action);
  const valid = validator(document);
  return { valid, errors: valid ? [] : (validator.errors ?? []) };
}

export function assertAction(name, observedOrDocument, options = {}) {
  let action = name;
  let document = observedOrDocument;
  if (typeof name === 'object' && name !== null) {
    document = name;
    action = name.action;
    options = observedOrDocument ?? {};
  } else if (!document || document.action !== action) {
    document = { action, observed: observedOrDocument };
  }

  const validator = loadOntology({ root: options.root }).actions[action];
  if (!validator) throw new Error('지원하지 않는 action: ' + action);
  if (!validator(document)) throw validationError(action, validator.errors ?? []);
  return document;
}

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// skills/<skill>/scripts/ sits three levels below the plugin root that ships tools/issue-ontology.
const islandRoot = process.env.ISSUE_ONTOLOGY_ROOT
  ? path.resolve(process.env.ISSUE_ONTOLOGY_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tools', 'issue-ontology');
const entry = path.join(islandRoot, 'validate.mjs');
let ontology = null;
let loadError = null;
if (existsSync(entry)) {
  try {
    ontology = await import(pathToFileURL(entry).href);
  } catch (error) {
    loadError = error;
  }
}

export function ontologyStatus() {
  if (!ontology) {
    return { state: 'missing', available: false, reason: loadError?.message ?? 'island missing: ' + islandRoot };
  }
  return { state: 'available', available: true, reason: null };
}

function blocked(document, reason) {
  const error = '온톨로지 검증기를 쓸 수 없어 막았습니다: ' + reason;
  return { ok: false, document, error, errors: [] };
}

export function gateAction(actionOrDocument, observed, options = {}) {
  const document = typeof actionOrDocument === 'string'
    ? { action: actionOrDocument, observed }
    : actionOrDocument;
  const status = ontologyStatus();
  if (!status.available) return blocked(document, status.reason);
  try {
    ontology.assertAction(document.action, document, { ...options, root: islandRoot });
    return { ok: true, document };
  } catch (error) {
    if (error?.code === 'ONTOLOGY_UNAVAILABLE') return blocked(document, error.message);
    return {
      ok: false,
      document,
      error: error instanceof Error ? error.message : String(error),
      errors: error?.errors ?? [],
    };
  }
}

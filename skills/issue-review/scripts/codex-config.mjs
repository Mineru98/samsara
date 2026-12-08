import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function codexConfig(home) {
  let config;
  try { config = readFileSync(path.join(home, 'config.toml')); }
  catch (error) { if (error.code === 'ENOENT') return { toml: '', protectedValues: [], environment: {}, bindAuth: true }; throw error; }
  const parsed = spawnSync('python3', ['-I', '-c', 'import json,sys,tomllib; print(json.dumps(tomllib.load(sys.stdin.buffer)))'],
    { input: config, maxBuffer: 1024 * 1024, timeout: 10000 });
  if (parsed.status !== 0) throw new Error('Cannot parse Codex configuration');
  const data = JSON.parse(parsed.stdout.toString());
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
  let profile = {};
  if (data.profile !== undefined) {
    if (typeof data.profile !== 'string' || !data.profile || !object(data.profiles) || !object(data.profiles[data.profile])) throw new Error('Invalid Codex profile');
    profile = data.profiles[data.profile];
  }
  if (Object.hasOwn(data, 'oss') || Object.hasOwn(data, 'local_provider') || Object.hasOwn(profile, 'oss') || Object.hasOwn(profile, 'local_provider')) throw new Error('Unsupported Codex provider selection');
  if ([data, profile].some((source) => ['chatgpt_base_url', 'openai_base_url'].some((key) => Object.hasOwn(source, key)))) throw new Error('Unsupported Codex endpoint');
  const fields = {
    model: 'string', model_provider: 'string', model_reasoning_effort: 'string',
    model_reasoning_summary: 'string', model_verbosity: 'string',
    model_context_window: 'integer', model_auto_compact_token_limit: 'integer',
    model_supports_reasoning_summaries: 'boolean',
  };
  for (const source of [data, profile]) {
    for (const key of Object.keys(source)) {
      if ((key === 'model' || key.startsWith('model_')) && key !== 'model_providers' && !Object.hasOwn(fields, key)) throw new Error('Unsupported Codex model setting');
    }
  }
  const values = {};
  for (const [key, type] of Object.entries(fields)) {
    const value = Object.hasOwn(profile, key) ? profile[key] : data[key];
    if (value === undefined) continue;
    if (type === 'integer' ? !Number.isSafeInteger(value) || value < 0 : typeof value !== type || (type === 'string' && !value)) throw new Error('Invalid Codex model setting');
    values[key] = value;
  }
  const allowedEnums = { model_reasoning_effort: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'], model_reasoning_summary: ['auto', 'concise', 'detailed', 'none'], model_verbosity: ['low', 'medium', 'high'] };
  for (const [key, allowed] of Object.entries(allowedEnums)) if (key in values && !allowed.includes(values[key])) throw new Error('Unsupported Codex model setting');
  const provider = values.model_provider ?? 'openai';
  const environment = Object.create(null);
  const protectedValues = [];
  let bindAuth = true;
  if (provider !== undefined) {
    if (!/^[a-zA-Z0-9_-]+$/.test(provider)) throw new Error('Unsupported Codex provider');
    const custom = object(data.model_providers) && Object.hasOwn(data.model_providers, provider) ? data.model_providers[provider] : undefined;
    if (custom === undefined && provider !== 'openai') throw new Error('Provider authentication cannot be bound safely');
    if (custom !== undefined) {
      if (!object(custom) || (custom.requires_openai_auth !== undefined && custom.requires_openai_auth !== false)) throw new Error('Provider authentication cannot be bound safely');
      bindAuth = false;
      const names = [custom.env_key, ...(object(custom.env_http_headers) ? Object.values(custom.env_http_headers) : [])].filter((value) => value !== undefined);
      for (const name of names) {
        if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || /^(?:PATH|HOME|SHELL|TMPDIR|ENV|BASH_ENV|CDPATH|IFS|LANG|LANGUAGE|LC_.*|NODE_.*|LD_.*|DYLD_.*|PYTHON.*|CODEX_.*|OPENAI_BASE_URL|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_.*|CURL_.*|GCONV_PATH|GLIBC_TUNABLES|LOCPATH|NLSPATH|HOSTALIASES|RES_OPTIONS|MALLOC_.*|TZDIR)$/i.test(name)) throw new Error('Provider environment cannot be bound safely');
        if (!Object.hasOwn(process.env, name) || !process.env[name]) {
          if (name === custom.env_key) throw new Error('Provider environment cannot be bound safely');
          continue;
        }
        if (process.env[name].length < 8) throw new Error('Provider environment cannot be bound safely');
        environment[name] = process.env[name];
      }
    }
    if (custom !== undefined) {
      if (!object(custom)) throw new Error('Invalid Codex provider');
      const allowed = { name: 'string', base_url: 'string', env_key: 'string', wire_api: 'string', requires_openai_auth: 'boolean', request_max_retries: 'integer', stream_max_retries: 'integer', stream_idle_timeout_ms: 'integer', supports_websockets: 'boolean', env_http_headers: 'headers' };
      for (const [key, value] of Object.entries(custom)) {
        const type = allowed[key];
        if (!type) throw new Error('Unsupported Codex provider setting');
        if (type === 'headers') {
          if (!object(value)) throw new Error('Invalid Codex provider headers');
          for (const [header, env] of Object.entries(value)) {
            if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header) || typeof env !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(env)) throw new Error('Invalid Codex provider header');
            values[`model_providers.${provider}.env_http_headers.${JSON.stringify(header)}`] = env;
          }
          continue;
        }
        if (type === 'integer' ? !Number.isSafeInteger(value) || value < 0 : typeof value !== type || (type === 'string' && !value)) throw new Error('Invalid Codex provider setting');
        if (key === 'wire_api' && value !== 'responses') throw new Error('Unsupported Codex provider API');
        if (key === 'base_url') {
          const url = new URL(value);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(value)) throw new Error('Unsupported Codex provider URL');
          const rawPath = value.match(/^https?:\/\/[^/]+(\/.*)$/i)?.[1];
          const rawHost = value.match(/^https?:\/\/(\[[^\]]+\]|[^:/]+)(?::\d+)?(?:\/|$)/i)?.[1];
          if (!rawHost || rawHost.length < 8 || url.hostname.length < 8) throw new Error('Provider host cannot be protected safely');
          protectedValues.push(value, rawHost, url.hostname);
          for (const part of [rawPath, url.pathname]) {
            if (part) {
              let decoded;
              try { decoded = decodeURIComponent(part); } catch { throw new Error('Unsupported Codex provider URL'); }
              for (const candidate of [part, decoded]) {
                if (!/^\/(?:v1|api(?:\/v1)?)?\/?$/i.test(candidate)) protectedValues.push(candidate);
              }
            }
          }
        }
        if (key === 'env_key' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error('Invalid Codex provider environment key');
        values[`model_providers.${provider}.${key}`] = value;
      }
    } else if (!['openai', 'ollama', 'lmstudio'].includes(provider)) throw new Error('Codex provider not defined');
  }
  const toml = Object.entries(values).map(([key, value]) => `${key} = ${JSON.stringify(value).replaceAll('\u007f', '\\u007f')}\n`).join('');
  return { toml, protectedValues, environment, bindAuth };
}

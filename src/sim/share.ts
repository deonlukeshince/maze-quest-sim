import { CONFIG_SCHEMA_VERSION, SimConfig, createDefaultConfig, sanitizeConfig } from './types';

export const MAX_IMPORT_JSON_CHARS = 131_072; // 128 KB hard cap before JSON.parse
export const MAX_CFG_QUERY_CHARS = 24_576;    // 24 KB hard cap before base64 decode

export interface ConfigImportResult {
  config: SimConfig;
  warning: string | null;
}

function safeJsonParse(text: string): unknown {
  return JSON.parse(text, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  });
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64: string): string {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function exportConfigJson(config: SimConfig): string {
  return JSON.stringify(config, null, 2);
}

export function importConfigJson(rawText: string): ConfigImportResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('Config JSON is empty.');
  }
  if (rawText.length > MAX_IMPORT_JSON_CHARS) {
    throw new Error(`Config JSON exceeds ${Math.round(MAX_IMPORT_JSON_CHARS / 1024)} KB size limit.`);
  }
  const parsed = safeJsonParse(rawText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Config JSON must be a JSON object.');
  }
  const raw = parsed as Partial<SimConfig>;
  const prevVer = typeof raw.version === 'number' ? raw.version : 1;
  const warning =
    prevVer < CONFIG_SCHEMA_VERSION
      ? `Config schema v${prevVer} migrated automatically to v${CONFIG_SCHEMA_VERSION}.`
      : null;
  return { config: sanitizeConfig(raw), warning };
}

export function encodeConfigToQuery(config: SimConfig): string {
  const payload = JSON.stringify(config);
  return `?cfg=${toBase64Url(payload)}`;
}

export function decodeConfigFromQuery(search: string): ConfigImportResult | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const cfgParam = params.get('cfg');
  if (!cfgParam) return null;
  if (cfgParam.length > MAX_CFG_QUERY_CHARS) {
    return {
      config: createDefaultConfig(),
      warning: `Shared ?cfg= link exceeded ${Math.round(MAX_CFG_QUERY_CHARS / 1024)} KB limit and was ignored; loaded defaults.`,
    };
  }
  try {
    const json = fromBase64Url(cfgParam);
    return importConfigJson(json);
  } catch {
    return {
      config: createDefaultConfig(),
      warning: 'Shared ?cfg= link was malformed and could not be decoded; loaded defaults.',
    };
  }
}
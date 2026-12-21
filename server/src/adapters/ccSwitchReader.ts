import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isRecord, toNonEmptyString } from './types.js';

export interface CcSwitchCredentialEntry {
  name: string;
  apiKey: string;
  baseUrl?: string;
  websiteUrl?: string;
  supportedModels?: string[];
}

export interface CcSwitchCredentials {
  opencodeGo: CcSwitchCredentialEntry | null;
  vexlapi: CcSwitchCredentialEntry | null;
}

interface ProviderRow {
  name: unknown;
  website_url: unknown;
  settings_config: unknown;
}

function getDefaultCcSwitchDbPath(): string {
  return path.join(os.homedir(), '.cc-switch', 'cc-switch.db');
}

function parseSettingsConfig(raw: unknown): Record<string, unknown> | null {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractBaseUrlFromConfigField(configField: unknown): string | undefined {
  if (isRecord(configField)) {
    return (
      toNonEmptyString(configField['base_url']) ??
      toNonEmptyString(configField['baseUrl']) ??
      toNonEmptyString(configField['baseURL'])
    );
  }
  if (typeof configField === 'string') {
    const match = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(configField);
    if (match?.[1]) {
      return toNonEmptyString(match[1]);
    }
  }
  return undefined;
}

function extractBaseUrl(
  settingsConfig: Record<string, unknown> | null,
  websiteUrl?: string,
): string | undefined {
  if (settingsConfig) {
    const options = isRecord(settingsConfig['options'])
      ? settingsConfig['options']
      : null;
    const env = isRecord(settingsConfig['env']) ? settingsConfig['env'] : null;

    const fromOptions =
      toNonEmptyString(options?.['baseURL']) ??
      toNonEmptyString(options?.['baseUrl']) ??
      toNonEmptyString(options?.['base_url']);
    if (fromOptions) {
      return fromOptions;
    }

    const fromEnv =
      toNonEmptyString(env?.['ANTHROPIC_BASE_URL']) ??
      toNonEmptyString(env?.['OPENAI_BASE_URL']) ??
      toNonEmptyString(env?.['BASE_URL']);
    if (fromEnv) {
      return fromEnv;
    }

    const fromConfig = extractBaseUrlFromConfigField(settingsConfig['config']);
    if (fromConfig) {
      return fromConfig;
    }

    const fromTop =
      toNonEmptyString(settingsConfig['baseUrl']) ??
      toNonEmptyString(settingsConfig['baseURL']) ??
      toNonEmptyString(settingsConfig['base_url']);
    if (fromTop) {
      return fromTop;
    }
  }

  return websiteUrl;
}

function extractModelsFromCollection(collection: unknown): string[] {
  const models: string[] = [];
  if (Array.isArray(collection)) {
    for (const item of collection) {
      if (typeof item === 'string') {
        const s = toNonEmptyString(item);
        if (s) models.push(s);
      } else if (isRecord(item)) {
        const s =
          toNonEmptyString(item['name']) ??
          toNonEmptyString(item['id']) ??
          toNonEmptyString(item['model']);
        if (s) models.push(s);
      }
    }
  } else if (isRecord(collection)) {
    for (const [key, value] of Object.entries(collection)) {
      if (isRecord(value)) {
        const name = toNonEmptyString(value['name']) ?? toNonEmptyString(key);
        if (name) models.push(name);
      } else {
        const name = toNonEmptyString(key);
        if (name) models.push(name);
      }
    }
  }
  return models;
}

function extractSupportedModels(
  settingsConfig: Record<string, unknown> | null,
): string[] {
  if (!settingsConfig) {
    return [];
  }
  const found = [
    ...extractModelsFromCollection(settingsConfig['modelCatalog']),
    ...extractModelsFromCollection(settingsConfig['models']),
  ];
  return Array.from(new Set(found));
}

function extractOpenCodeGoApiKey(
  settingsConfig: Record<string, unknown> | null,
): string | undefined {
  if (!settingsConfig) {
    return undefined;
  }
  const env = isRecord(settingsConfig['env']) ? settingsConfig['env'] : null;
  const auth = isRecord(settingsConfig['auth']) ? settingsConfig['auth'] : null;
  const options = isRecord(settingsConfig['options'])
    ? settingsConfig['options']
    : null;

  return (
    toNonEmptyString(env?.['ANTHROPIC_API_KEY']) ??
    toNonEmptyString(auth?.['OPENAI_API_KEY']) ??
    toNonEmptyString(options?.['apiKey']) ??
    toNonEmptyString(env?.['ANTHROPIC_AUTH_TOKEN']) ??
    toNonEmptyString(settingsConfig['apiKey'])
  );
}

function extractVexlApiKey(
  settingsConfig: Record<string, unknown> | null,
): string | undefined {
  if (!settingsConfig) {
    return undefined;
  }
  const auth = isRecord(settingsConfig['auth']) ? settingsConfig['auth'] : null;
  const env = isRecord(settingsConfig['env']) ? settingsConfig['env'] : null;
  const options = isRecord(settingsConfig['options'])
    ? settingsConfig['options']
    : null;

  return (
    toNonEmptyString(auth?.['OPENAI_API_KEY']) ??
    toNonEmptyString(env?.['ANTHROPIC_AUTH_TOKEN']) ??
    toNonEmptyString(env?.['ANTHROPIC_API_KEY']) ??
    toNonEmptyString(options?.['apiKey']) ??
    toNonEmptyString(settingsConfig['apiKey'])
  );
}

function resolveCredentialFromRows(
  rows: ProviderRow[],
  keyExtractor: (cfg: Record<string, unknown> | null) => string | undefined,
  defaultName: string,
  allowedHostSuffix?: string,
): CcSwitchCredentialEntry | null {
  const modelsSet = new Set<string>();
  let chosen: {
    name: string;
    apiKey: string;
    baseUrl?: string;
    websiteUrl?: string;
  } | null = null;

  for (const row of rows) {
    const cfg = parseSettingsConfig(row.settings_config);
    const rowName = toNonEmptyString(row.name);
    const rowWebsite = toNonEmptyString(row.website_url);

    for (const model of extractSupportedModels(cfg)) {
      modelsSet.add(model);
    }

    if (chosen) continue;

    const rowKey = keyExtractor(cfg);
    if (!rowKey) continue;

    // Atomically resolve key + baseUrl from the SAME provider row only (never mix across rows)
    const rowBaseUrl = extractBaseUrl(cfg, rowWebsite);
    if (allowedHostSuffix && rowBaseUrl) {
      try {
        const host = new URL(rowBaseUrl).hostname.toLowerCase();
        if (host !== allowedHostSuffix && !host.endsWith(`.${allowedHostSuffix}`)) {
          continue;
        }
      } catch {
        continue;
      }
    }

    chosen = {
      name: rowName ?? defaultName,
      apiKey: rowKey,
      ...(rowBaseUrl ? { baseUrl: rowBaseUrl } : {}),
      ...(rowWebsite ? { websiteUrl: rowWebsite } : {}),
    };
  }

  if (!chosen) {
    return null;
  }

  const supportedModels = Array.from(modelsSet);
  return {
    ...chosen,
    ...(supportedModels.length > 0 ? { supportedModels } : {}),
  };
}

/**
 * Strictly read-only credential loader for ~/.cc-switch/cc-switch.db.
 * Never writes to the database and never logs any API keys or tokens.
 */
export function readCcSwitchProviderCredentials(
  dbPathOverride?: string,
): CcSwitchCredentials | null {
  const dbPath = dbPathOverride ?? getDefaultCcSwitchDbPath();
  if (!fs.existsSync(dbPath)) {
    return null;
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });

    const colRows = db
      .prepare('PRAGMA table_info(providers)')
      .all() as unknown as Array<{ name: string }>;
    const colNames = new Set(colRows.map((c) => c.name));
    const orderClause =
      colNames.has('is_current') && colNames.has('created_at')
        ? 'ORDER BY is_current DESC, created_at DESC, rowid ASC'
        : 'ORDER BY rowid ASC';

    const opencodeStmt = db.prepare(
      `SELECT name, website_url, settings_config
       FROM providers
       WHERE website_url LIKE '%opencode.ai/go%'
          OR name LIKE '%OpenCode Go%'
       ${orderClause}`,
    );
    const opencodeRows = opencodeStmt.all() as unknown as ProviderRow[];

    const vexlStmt = db.prepare(
      `SELECT name, website_url, settings_config
       FROM providers
       WHERE website_url LIKE '%sub2api%'
          OR name LIKE '%Vexl%'
       ${orderClause}`,
    );
    const vexlRows = vexlStmt.all() as unknown as ProviderRow[];

    return {
      opencodeGo: resolveCredentialFromRows(
        opencodeRows,
        extractOpenCodeGoApiKey,
        'OpenCode Go',
        'opencode.ai',
      ),
      vexlapi: resolveCredentialFromRows(
        vexlRows,
        extractVexlApiKey,
        'VexlAPI',
      ),
    };
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors on read-only handle
      }
    }
  }
}

export interface CcSwitchUsageBucket {
  appType: string;
  model: string;
  requests: number;
  totalTokens: number;
  billedCostUsd: number;
}

/**
 * Strictly read-only aggregation of CC Switch proxy_request_logs in a local date range.
 */
export function readCcSwitchUsageSummary(
  startDate: string,
  endDate: string,
  dbPathOverride?: string,
): CcSwitchUsageBucket[] {
  const dbPath = dbPathOverride ?? getDefaultCcSwitchDbPath();
  if (!fs.existsSync(dbPath)) {
    return [];
  }

  const startSec = Math.floor(new Date(`${startDate}T00:00:00`).getTime() / 1000);
  const endSec = Math.floor(new Date(`${endDate}T23:59:59.999`).getTime() / 1000);
  const startMs = startSec * 1000;
  const endMs = endSec * 1000 + 999;

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    // created_at may be stored in Unix seconds or milliseconds depending on CC Switch version
    const rows = db
      .prepare(
        `SELECT
           app_type,
           model,
           COUNT(*) AS requests,
           SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) AS total_tokens,
           SUM(CAST(COALESCE(total_cost_usd, '0') AS REAL)) AS billed_cost
         FROM proxy_request_logs
         WHERE (created_at >= ? AND created_at <= ?)
            OR (created_at >= ? AND created_at <= ?)
         GROUP BY app_type, model
         ORDER BY requests DESC
         LIMIT 20`,
      )
      .all(startSec, endSec, startMs, endMs) as unknown as Array<{
      app_type: string;
      model: string;
      requests: number;
      total_tokens: number;
      billed_cost: number;
    }>;

    return rows.map((r) => ({
      appType: r.app_type,
      model: r.model,
      requests: Number(r.requests ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      billedCostUsd: Math.round(Number(r.billed_cost ?? 0) * 10000) / 10000,
    }));
  } catch {
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

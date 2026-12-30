import { randomUUID } from 'node:crypto';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_POMODORO_SETTINGS,
  DEFAULT_SSH_MOUNT_MAPPINGS,
  DEFAULT_SUMMARY_SETTINGS,
  type AppSettings,
  type CustomHttpFieldMapping,
  type CustomProviderInput,
  type CustomProviderPublic,
  type PomodoroSettings,
  type SshMountMapping,
  type SummarySettings,
} from '@quota/shared';
import type { ResolvedCustomProvider } from '../adapters/types.js';
import type { AppDatabase } from '../db/database.js';

interface CustomProviderRow {
  id: string;
  name: string;
  subtitle: string | null;
  kind: string;
  base_url: string;
  endpoint_path: string | null;
  api_key: string | null;
  auth_header: string;
  auth_prefix: string;
  website_url: string | null;
  accent_color: string;
  enabled: number;
  poll_interval_sec: number;
  field_mapping_json: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_KINDS = new Set<CustomProviderInput['kind']>([
  'sub2api',
  'opencode_go',
  'custom_http',
]);

function maskApiKey(key: string | null): string | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '***';
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

function parseFieldMapping(raw: string | null): CustomHttpFieldMapping | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as CustomHttpFieldMapping;
  } catch {
    return undefined;
  }
}

function toPublic(row: CustomProviderRow): CustomProviderPublic {
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle ?? undefined,
    kind: row.kind as CustomProviderPublic['kind'],
    baseUrl: row.base_url,
    endpointPath: row.endpoint_path ?? undefined,
    hasApiKey: Boolean(row.api_key && row.api_key.trim().length > 0),
    apiKeyHint: maskApiKey(row.api_key),
    authHeader: row.auth_header,
    authPrefix: row.auth_prefix,
    websiteUrl: row.website_url ?? undefined,
    accentColor: row.accent_color,
    enabled: row.enabled === 1,
    pollIntervalSec: row.poll_interval_sec,
    fieldMapping: parseFieldMapping(row.field_mapping_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toResolved(row: CustomProviderRow): ResolvedCustomProvider {
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle ?? undefined,
    kind: row.kind as ResolvedCustomProvider['kind'],
    baseUrl: row.base_url,
    endpointPath: row.endpoint_path ?? undefined,
    apiKey: row.api_key ?? undefined,
    authHeader: row.auth_header,
    authPrefix: row.auth_prefix,
    websiteUrl: row.website_url ?? undefined,
    accentColor: row.accent_color,
    enabled: row.enabled === 1,
    pollIntervalSec: row.poll_interval_sec,
    fieldMapping: parseFieldMapping(row.field_mapping_json),
  };
}

const VALID_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.localhost')
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  return false;
}

function validateUrl(url: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Base URL 格式无效，需要以 http:// 或 https:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL 中不允许内嵌用户名或密码，请使用 API Key 字段');
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('出于安全限制，不允许将本机回环或内网地址配置为自定义平台');
  }
  return trimmed.replace(/\/+$/, '');
}

function validateAuthHeader(name: string, prefix: string): {
  authHeader: string;
  authPrefix: string;
} {
  const authHeader = name.trim() || 'Authorization';
  if (!VALID_HEADER_NAME.test(authHeader)) {
    throw new Error('认证请求头名称包含非法字符');
  }
  if (/[\r\n]/.test(prefix)) {
    throw new Error('认证前缀不允许包含换行符');
  }
  return { authHeader, authPrefix: prefix };
}

export class ProviderStore {
  constructor(private readonly database: AppDatabase) {}

  public listPublic(): CustomProviderPublic[] {
    const rows = this.database.db
      .prepare('SELECT * FROM custom_providers ORDER BY created_at ASC')
      .all() as unknown as CustomProviderRow[];
    return rows.map(toPublic);
  }

  public listResolved(): ResolvedCustomProvider[] {
    const rows = this.database.db
      .prepare('SELECT * FROM custom_providers ORDER BY created_at ASC')
      .all() as unknown as CustomProviderRow[];
    return rows.map(toResolved);
  }

  public getResolvedById(id: string): ResolvedCustomProvider | null {
    const row = this.database.db
      .prepare('SELECT * FROM custom_providers WHERE id = ?')
      .get(id) as unknown as CustomProviderRow | undefined;
    return row ? toResolved(row) : null;
  }

  public create(input: CustomProviderInput): CustomProviderPublic {
    const name = input.name.trim();
    if (!name) throw new Error('平台名称不能为空');
    if (!VALID_KINDS.has(input.kind)) throw new Error('不支持的适配器类型');
    const baseUrl = validateUrl(input.baseUrl);
    const websiteUrl = input.websiteUrl?.trim()
      ? validateUrl(input.websiteUrl)
      : new URL(baseUrl).origin;
    const { authHeader, authPrefix } = validateAuthHeader(
      input.authHeader ?? 'Authorization',
      input.authPrefix ?? 'Bearer ',
    );
    const now = new Date().toISOString();
    const id = `custom-${randomUUID().slice(0, 8)}`;

    this.database.db
      .prepare(
        `INSERT INTO custom_providers (
          id, name, subtitle, kind, base_url, endpoint_path, api_key,
          auth_header, auth_prefix, website_url, accent_color, enabled,
          poll_interval_sec, field_mapping_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        input.subtitle?.trim() || null,
        input.kind,
        baseUrl,
        input.endpointPath?.trim() || null,
        input.apiKey?.trim() || null,
        authHeader,
        authPrefix,
        websiteUrl,
        input.accentColor?.trim() || '#38bdf8',
        input.enabled === false ? 0 : 1,
        Math.max(30, Math.min(3600, Math.round(input.pollIntervalSec ?? 180))),
        input.fieldMapping ? JSON.stringify(input.fieldMapping) : null,
        now,
        now,
      );

    const row = this.database.db
      .prepare('SELECT * FROM custom_providers WHERE id = ?')
      .get(id) as unknown as CustomProviderRow;
    return toPublic(row);
  }

  public update(id: string, input: CustomProviderInput): CustomProviderPublic | null {
    const existing = this.database.db
      .prepare('SELECT * FROM custom_providers WHERE id = ?')
      .get(id) as unknown as CustomProviderRow | undefined;
    if (!existing) return null;

    const name = input.name.trim();
    if (!name) throw new Error('平台名称不能为空');
    if (!VALID_KINDS.has(input.kind)) throw new Error('不支持的适配器类型');
    const baseUrl = validateUrl(input.baseUrl);
    const websiteUrl = input.websiteUrl?.trim()
      ? validateUrl(input.websiteUrl)
      : new URL(baseUrl).origin;
    const { authHeader, authPrefix } = validateAuthHeader(
      input.authHeader ?? existing.auth_header,
      input.authPrefix ?? existing.auth_prefix,
    );
    const now = new Date().toISOString();

    // Bind stored apiKey to URL origin: if origin changed (host/port/protocol), never reuse old secret!
    const oldOrigin = (() => {
      try {
        return new URL(existing.base_url).origin;
      } catch {
        return '';
      }
    })();
    const newOrigin = new URL(baseUrl).origin;
    const sameOrigin = oldOrigin === newOrigin;

    const nextApiKey =
      input.apiKey !== undefined && input.apiKey.trim().length > 0
        ? input.apiKey.trim()
        : sameOrigin
          ? existing.api_key
          : null;

    this.database.db
      .prepare(
        `UPDATE custom_providers SET
          name = ?, subtitle = ?, kind = ?, base_url = ?, endpoint_path = ?,
          api_key = ?, auth_header = ?, auth_prefix = ?, website_url = ?,
          accent_color = ?, enabled = ?, poll_interval_sec = ?,
          field_mapping_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        name,
        input.subtitle?.trim() || null,
        input.kind,
        baseUrl,
        input.endpointPath?.trim() || null,
        nextApiKey,
        authHeader,
        authPrefix,
        websiteUrl,
        input.accentColor?.trim() || existing.accent_color,
        input.enabled === false ? 0 : 1,
        Math.max(30, Math.min(3600, Math.round(input.pollIntervalSec ?? existing.poll_interval_sec))),
        input.fieldMapping ? JSON.stringify(input.fieldMapping) : null,
        now,
        id,
      );

    const row = this.database.db
      .prepare('SELECT * FROM custom_providers WHERE id = ?')
      .get(id) as unknown as CustomProviderRow;
    return toPublic(row);
  }

  public delete(id: string): boolean {
    const res = this.database.db
      .prepare('DELETE FROM custom_providers WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  public getSettings(): AppSettings {
    const row = this.database.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'settings'")
      .get() as unknown as { value_json: string } | undefined;
    if (!row) {
      return {
        ...DEFAULT_APP_SETTINGS,
        pollIntervalsSec: { ...DEFAULT_APP_SETTINGS.pollIntervalsSec },
        summary: {
          ...DEFAULT_SUMMARY_SETTINGS,
          sshMountMappings: DEFAULT_SSH_MOUNT_MAPPINGS.map((m) => ({ ...m })),
        },
        pomodoro: { ...DEFAULT_POMODORO_SETTINGS },
      };
    }
    try {
      const parsed = JSON.parse(row.value_json) as Partial<AppSettings>;
      return {
        ...DEFAULT_APP_SETTINGS,
        ...parsed,
        pollIntervalsSec: {
          ...DEFAULT_APP_SETTINGS.pollIntervalsSec,
          ...(parsed.pollIntervalsSec ?? {}),
        },
        summary: normalizeSummarySettings(parsed.summary),
        pomodoro: normalizePomodoroSettings(parsed.pomodoro),
      };
    } catch {
      return {
        ...DEFAULT_APP_SETTINGS,
        pollIntervalsSec: { ...DEFAULT_APP_SETTINGS.pollIntervalsSec },
        summary: {
          ...DEFAULT_SUMMARY_SETTINGS,
          sshMountMappings: DEFAULT_SSH_MOUNT_MAPPINGS.map((m) => ({ ...m })),
        },
        pomodoro: { ...DEFAULT_POMODORO_SETTINGS },
      };
    }
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    const mergedIntervals: Record<string, number> = {
      ...current.pollIntervalsSec,
    };
    if (patch.pollIntervalsSec) {
      for (const [k, v] of Object.entries(patch.pollIntervalsSec)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          mergedIntervals[k] = Math.max(30, Math.min(3600, Math.round(v)));
        }
      }
    }
    const nextSummary = patch.summary
      ? normalizeSummarySettings({
          ...current.summary,
          ...patch.summary,
        })
      : current.summary;
    const nextPomodoro = patch.pomodoro
      ? normalizePomodoroSettings({
          ...current.pomodoro,
          ...patch.pomodoro,
        })
      : current.pomodoro;
    const next: AppSettings = {
      syncFromCcSwitch: patch.syncFromCcSwitch ?? current.syncFromCcSwitch,
      pollIntervalsSec: mergedIntervals,
      warningThresholdPercent: clampNum(
        patch.warningThresholdPercent ?? current.warningThresholdPercent,
        5,
        80,
      ),
      criticalThresholdPercent: clampNum(
        patch.criticalThresholdPercent ?? current.criticalThresholdPercent,
        1,
        50,
      ),
      useSoonHours5h: clampNum(
        patch.useSoonHours5h ?? current.useSoonHours5h,
        0.5,
        4.5,
      ),
      minimizeToTray: patch.minimizeToTray ?? current.minimizeToTray,
      compactMode: patch.compactMode ?? current.compactMode,
      summary: nextSummary,
      pomodoro: nextPomodoro,
    };

    const now = new Date().toISOString();
    this.database.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(next), now);
    return next;
  }
}

const VALID_SSH_ALIAS = /^[A-Za-z0-9._-]+$/;
const VALID_TIME_HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function sanitizeSshMappings(input: unknown): SshMountMapping[] {
  if (!Array.isArray(input)) {
    return DEFAULT_SSH_MOUNT_MAPPINGS.map((m) => ({ ...m }));
  }
  const clean: SshMountMapping[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const driveRaw = typeof rec.drivePrefix === 'string' ? rec.drivePrefix.trim() : '';
    const sshAlias = typeof rec.sshAlias === 'string' ? rec.sshAlias.trim() : '';
    const remoteBasePath =
      typeof rec.remoteBasePath === 'string' ? rec.remoteBasePath.trim() : '';
    if (!driveRaw || !sshAlias || !remoteBasePath) continue;
    if (!VALID_SSH_ALIAS.test(sshAlias)) continue;
    if (!remoteBasePath.startsWith('/') || /[\0\r\n]/.test(remoteBasePath)) continue;
    const normalizedDrive = driveRaw.endsWith('\\') || driveRaw.endsWith('/')
      ? driveRaw.replace(/\//g, '\\')
      : `${driveRaw.replace(/\//g, '\\')}\\`;
    clean.push({
      drivePrefix: normalizedDrive,
      sshAlias,
      remoteBasePath: remoteBasePath.replace(/\/+$/, '') || '/',
      shellWrapper: rec.shellWrapper === 'direct' ? 'direct' : 'sh',
    });
  }
  return clean;
}

function normalizeSummarySettings(
  input?: Partial<SummarySettings>,
): SummarySettings {
  const triggerRaw = input?.dailyTriggerTime?.trim() ?? '';
  const dailyTriggerTime = VALID_TIME_HHMM.test(triggerRaw)
    ? triggerRaw
    : DEFAULT_SUMMARY_SETTINGS.dailyTriggerTime;
  const outputDir =
    input?.outputDir?.trim() && !/[\0\r\n]/.test(input.outputDir)
      ? input.outputDir.trim()
      : DEFAULT_SUMMARY_SETTINGS.outputDir;
  return {
    enabled: input?.enabled ?? DEFAULT_SUMMARY_SETTINGS.enabled,
    outputDir,
    dailyTriggerTime,
    autoGenerateWeeklyOnMonday:
      input?.autoGenerateWeeklyOnMonday ??
      DEFAULT_SUMMARY_SETTINGS.autoGenerateWeeklyOnMonday,
    autoGenerateMonthlyOnFirst:
      input?.autoGenerateMonthlyOnFirst ??
      DEFAULT_SUMMARY_SETTINGS.autoGenerateMonthlyOnFirst,
    remindMissedOnStartup:
      input?.remindMissedOnStartup ??
      DEFAULT_SUMMARY_SETTINGS.remindMissedOnStartup,
    includeGitLogs:
      input?.includeGitLogs ?? DEFAULT_SUMMARY_SETTINGS.includeGitLogs,
    includeFileChanges:
      input?.includeFileChanges ?? DEFAULT_SUMMARY_SETTINGS.includeFileChanges,
    includeQuotaStats:
      input?.includeQuotaStats ?? DEFAULT_SUMMARY_SETTINGS.includeQuotaStats,
    sshMountMappings:
      input?.sshMountMappings !== undefined
        ? sanitizeSshMappings(input.sshMountMappings)
        : DEFAULT_SSH_MOUNT_MAPPINGS.map((m) => ({ ...m })),
  };
}

function normalizePomodoroSettings(
  input?: Partial<PomodoroSettings>,
): PomodoroSettings {
  const workNum = Number(input?.workMinutes);
  const breakNum = Number(input?.breakMinutes);
  const workRaw = Number.isFinite(workNum)
    ? workNum
    : DEFAULT_POMODORO_SETTINGS.workMinutes;
  const breakRaw = Number.isFinite(breakNum)
    ? breakNum
    : DEFAULT_POMODORO_SETTINGS.breakMinutes;
  return {
    workMinutes: Math.round(clampNum(workRaw, 1, 180)),
    breakMinutes: Math.round(clampNum(breakRaw, 1, 60)),
    autoStartBreak:
      input?.autoStartBreak ?? DEFAULT_POMODORO_SETTINGS.autoStartBreak,
    autoStartWork:
      input?.autoStartWork ?? DEFAULT_POMODORO_SETTINGS.autoStartWork,
    soundEnabled:
      input?.soundEnabled ?? DEFAULT_POMODORO_SETTINGS.soundEnabled,
    desktopNotify:
      input?.desktopNotify ?? DEFAULT_POMODORO_SETTINGS.desktopNotify,
    strongAlertPopup:
      input?.strongAlertPopup ?? DEFAULT_POMODORO_SETTINGS.strongAlertPopup,
    bringToFront:
      input?.bringToFront ?? DEFAULT_POMODORO_SETTINGS.bringToFront,
  };
}

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

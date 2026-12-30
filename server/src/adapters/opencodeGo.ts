import {
  DEFAULT_APP_SETTINGS,
  WEEKLY_TO_5H_RATIOS,
  type AppSettings,
  type ProviderCategory,
  type QuotaSnapshot,
  type QuotaWindow,
  type QuotaWindowKind,
} from '@quota/shared';
import { readCcSwitchProviderCredentials } from './ccSwitchReader.js';
import { adapterFetch } from './httpClient.js';
import {
  buildAuthHeaderValue,
  clampPercent,
  computeNextRefreshAt,
  createTimeoutSignal,
  isRecord,
  resolvePollIntervalSec,
  sanitizeErrorMessage,
  toFiniteNumber,
  toIsoDateString,
  toNonEmptyString,
  type AdapterContext,
  type QuotaAdapter,
  type ResolvedCustomProvider,
} from './types.js';
import { computeUrgency } from './urgency.js';

const DEFAULT_ID = 'opencode-go';
const DEFAULT_NAME = 'OpenCode Go';
const ADAPTER_KIND = 'opencode_go' as const;
const DEFAULT_POLL_INTERVAL_SEC = 120;
const DEFAULT_ACCENT_COLOR = '#E5E7EB';
const DEFAULT_CATEGORY: ProviderCategory = 'coding_plan';
const DEFAULT_WEBSITE_URL = 'https://opencode.ai/go';
const DEFAULT_BASE_URL = 'https://opencode.ai/zen/go/v1';
const REQUEST_TIMEOUT_MS = 12000;

export interface OpenCodeGoMeta {
  providerId?: string;
  name?: string;
  subtitle?: string;
  websiteUrl?: string;
  accentColor?: string;
  category?: ProviderCategory;
  source?: QuotaSnapshot['source'];
  enabled?: boolean;
  pollIntervalSec?: number;
  supportedModels?: string[];
}

export interface BuiltinOpenCodeGoOptions {
  syncFromCcSwitch?: boolean;
}

function normalizeOpenCodeGoUsageUrl(baseUrl?: string, endpointPath?: string): string {
  const rawBase = (baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (endpointPath && endpointPath.trim()) {
    const cleanPath = endpointPath.trim().startsWith('/')
      ? endpointPath.trim()
      : `/${endpointPath.trim()}`;
    return `${rawBase}${cleanPath}`;
  }

  // If cc-switch only had website_url (https://opencode.ai/go), point to the API base
  if (/^https?:\/\/opencode\.ai\/go$/i.test(rawBase)) {
    return `${DEFAULT_BASE_URL}/usage`;
  }
  if (/\/usage$/i.test(rawBase)) {
    return rawBase;
  }
  if (/\/zen\/go$/i.test(rawBase)) {
    return `${rawBase}/v1/usage`;
  }
  return `${rawBase}/usage`;
}

function parseSingleWindow(
  raw: unknown,
  config: {
    id: string;
    label: string;
    kind: QuotaWindowKind;
    windowSeconds: number;
    isPrimary?: boolean;
  },
  now: Date,
): QuotaWindow | null {
  if (!isRecord(raw)) {
    return null;
  }

  // OpenCode Go reports used percentage in `percent` or `usagePercent`
  const usedRaw =
    toFiniteNumber(raw['percent']) ??
    toFiniteNumber(raw['usagePercent']) ??
    toFiniteNumber(raw['usedPercent']) ??
    toFiniteNumber(raw['used_percent']);

  const remainingRaw =
    toFiniteNumber(raw['remainingPercent']) ??
    toFiniteNumber(raw['remaining_percent']);

  let usedPercent: number | null = null;
  let remainingPercent: number | null = null;

  if (usedRaw !== null) {
    usedPercent = clampPercent(usedRaw);
    remainingPercent = clampPercent(100 - usedPercent);
  } else if (remainingRaw !== null) {
    remainingPercent = clampPercent(remainingRaw);
    usedPercent = clampPercent(100 - remainingPercent);
  }

  let resetsAt =
    toIsoDateString(raw['resetsAt']) ??
    toIsoDateString(raw['resetAt']) ??
    toIsoDateString(raw['reset_at']);

  if (!resetsAt) {
    const resetInSec =
      toFiniteNumber(raw['resetInSec']) ??
      toFiniteNumber(raw['reset_in_sec']) ??
      toFiniteNumber(raw['resetAfterSec']);
    if (resetInSec !== null && resetInSec >= 0) {
      resetsAt = new Date(now.getTime() + resetInSec * 1000).toISOString();
    }
  }

  return {
    id: config.id,
    label: config.label,
    kind: config.kind,
    remainingPercent,
    usedPercent,
    resetsAt,
    windowSeconds: config.windowSeconds,
    ...(config.isPrimary ? { isPrimary: true } : {}),
  };
}

export function parseOpenCodeGoResponse(
  data: unknown,
  meta?: OpenCodeGoMeta,
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): QuotaSnapshot {
  if (!isRecord(data)) {
    throw new Error('OpenCode Go usage 响应格式异常');
  }

  const container = isRecord(data['usage']) ? data['usage'] : data;
  const rollingRaw =
    container['rolling'] ??
    container['rolling5h'] ??
    data['rolling5h'] ??
    data['rolling'];
  const weeklyRaw = container['weekly'] ?? data['weekly'];
  const monthlyRaw = container['monthly'] ?? data['monthly'];

  const windows: QuotaWindow[] = [];

  const rollingWindow = parseSingleWindow(
    rollingRaw,
    {
      id: 'opencode-5h',
      label: '5 小时',
      kind: '5h',
      windowSeconds: 18000,
      isPrimary: true,
    },
    now,
  );
  if (rollingWindow) {
    windows.push(rollingWindow);
  }

  const weeklyWindow = parseSingleWindow(
    weeklyRaw,
    {
      id: 'opencode-weekly',
      label: '每周',
      kind: 'weekly',
      windowSeconds: 604800,
    },
    now,
  );
  if (weeklyWindow) {
    weeklyWindow.weeklyTo5hRatio = WEEKLY_TO_5H_RATIOS.opencodeGo;
    windows.push(weeklyWindow);
  }

  const monthlyWindow = parseSingleWindow(
    monthlyRaw,
    {
      id: 'opencode-monthly',
      label: '每月',
      kind: 'monthly',
      windowSeconds: 2592000,
    },
    now,
  );
  if (monthlyWindow) {
    windows.push(monthlyWindow);
  }

  if (windows.length === 0) {
    throw new Error('OpenCode Go usage 响应缺少有效额度窗口');
  }

  if (!windows.some((w) => w.isPrimary)) {
    const first = windows[0];
    if (first) {
      first.isPrimary = true;
    }
  }

  const providerId = meta?.providerId ?? DEFAULT_ID;
  const name = meta?.name ?? DEFAULT_NAME;
  const defaultInterval = meta?.pollIntervalSec ?? DEFAULT_POLL_INTERVAL_SEC;
  const pollIntervalSec = resolvePollIntervalSec(
    providerId,
    defaultInterval,
    settings,
  );

  const { urgency, urgencyHint } = computeUrgency(windows, settings, now);

  const headlineParts: string[] = [];
  if (
    rollingWindow?.remainingPercent !== null &&
    rollingWindow?.remainingPercent !== undefined
  ) {
    headlineParts.push(`5 小时剩余 ${rollingWindow.remainingPercent}%`);
  }
  if (
    weeklyWindow?.remainingPercent !== null &&
    weeklyWindow?.remainingPercent !== undefined
  ) {
    headlineParts.push(`每周 ${weeklyWindow.remainingPercent}%`);
  }
  if (
    monthlyWindow?.remainingPercent !== null &&
    monthlyWindow?.remainingPercent !== undefined
  ) {
    headlineParts.push(`每月 ${monthlyWindow.remainingPercent}%`);
  }
  const headline =
    headlineParts.length > 0 ? headlineParts.join(' · ') : undefined;

  const planName =
    toNonEmptyString(data['planName']) ??
    toNonEmptyString(data['plan']) ??
    name;

  return {
    providerId,
    name,
    subtitle: meta?.subtitle ?? 'Coding Plan',
    kind: ADAPTER_KIND,
    category: meta?.category ?? DEFAULT_CATEGORY,
    websiteUrl: meta?.websiteUrl ?? DEFAULT_WEBSITE_URL,
    accentColor: meta?.accentColor ?? DEFAULT_ACCENT_COLOR,
    source: meta?.source ?? 'cc_switch',
    enabled: meta?.enabled ?? true,
    status: 'ok',
    stale: false,
    urgency,
    ...(urgencyHint ? { urgencyHint } : {}),
    windows,
    ...(headline ? { headline } : {}),
    planName,
    ...(meta?.supportedModels && meta.supportedModels.length > 0
      ? { supportedModels: meta.supportedModels }
      : {}),
    fetchedAt: now.toISOString(),
    nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
    error: null,
  };
}

function isCustomProvider(
  input?: BuiltinOpenCodeGoOptions | ResolvedCustomProvider,
): input is ResolvedCustomProvider {
  return Boolean(input && 'id' in input && 'baseUrl' in input);
}

export function createOpenCodeGoAdapter(
  providerOrOptions?: BuiltinOpenCodeGoOptions | ResolvedCustomProvider,
): QuotaAdapter {
  const custom = isCustomProvider(providerOrOptions) ? providerOrOptions : null;
  const defaultSyncCcSwitch = isCustomProvider(providerOrOptions)
    ? false
    : (providerOrOptions?.syncFromCcSwitch ?? true);

  const adapterId = custom ? custom.id : DEFAULT_ID;
  const adapterName = custom ? custom.name : DEFAULT_NAME;
  const defaultPollIntervalSec = custom
    ? custom.pollIntervalSec
    : DEFAULT_POLL_INTERVAL_SEC;

  return {
    id: adapterId,
    name: adapterName,
    kind: ADAPTER_KIND,
    defaultPollIntervalSec,

    async fetchQuota(ctx: AdapterContext): Promise<QuotaSnapshot> {
      const now = ctx.now ? ctx.now() : new Date();
      const startedAt = Date.now();
      const pollIntervalSec = resolvePollIntervalSec(
        adapterId,
        defaultPollIntervalSec,
        ctx.settings,
      );

      let apiKey: string | undefined;
      let baseUrl: string | undefined;
      let endpointPath: string | undefined;
      let authHeader = 'Authorization';
      let authPrefix = 'Bearer';
      let supportedModels: string[] | undefined;

      if (custom) {
        apiKey = toNonEmptyString(custom.apiKey);
        baseUrl = custom.baseUrl;
        endpointPath = custom.endpointPath;
        authHeader = custom.authHeader || 'Authorization';
        authPrefix = custom.authPrefix ?? 'Bearer';
      } else {
        const allowCcSwitch =
          defaultSyncCcSwitch && ctx.settings.syncFromCcSwitch;
        if (allowCcSwitch) {
          const creds = readCcSwitchProviderCredentials();
          if (creds?.opencodeGo) {
            apiKey = creds.opencodeGo.apiKey;
            baseUrl = creds.opencodeGo.baseUrl;
            supportedModels = creds.opencodeGo.supportedModels;
          }
        }
        if (!apiKey) {
          apiKey = toNonEmptyString(process.env['OPENCODE_GO_API_KEY']);
        }
      }

      const meta: OpenCodeGoMeta = {
        providerId: adapterId,
        name: adapterName,
        subtitle: custom?.subtitle ?? 'Coding Plan',
        websiteUrl: custom?.websiteUrl ?? DEFAULT_WEBSITE_URL,
        accentColor: custom?.accentColor ?? DEFAULT_ACCENT_COLOR,
        category: custom ? 'custom' : DEFAULT_CATEGORY,
        source: custom ? 'custom' : 'cc_switch',
        enabled: custom ? custom.enabled : true,
        pollIntervalSec,
        ...(supportedModels ? { supportedModels } : {}),
      };

      if (!apiKey) {
        return {
          providerId: adapterId,
          name: adapterName,
          subtitle: meta.subtitle,
          kind: ADAPTER_KIND,
          category: meta.category ?? DEFAULT_CATEGORY,
          websiteUrl: meta.websiteUrl,
          accentColor: meta.accentColor ?? DEFAULT_ACCENT_COLOR,
          source: meta.source ?? 'cc_switch',
          enabled: meta.enabled ?? true,
          status: 'unconfigured',
          stale: false,
          urgency: 'unknown',
          windows: [],
          planName: adapterName,
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: custom
            ? '未配置 OpenCode Go API Key'
            : '未在 CC-Switch 中检测到 OpenCode Go 凭证，请确认已配置或开启 CC-Switch 同步',
          latencyMs: Date.now() - startedAt,
        };
      }

      try {
        const url = normalizeOpenCodeGoUsageUrl(baseUrl, endpointPath);
        const response = await adapterFetch(url, {
          method: 'GET',
          headers: {
            [authHeader]: buildAuthHeaderValue(authPrefix, apiKey),
            Accept: 'application/json',
          },
          signal: createTimeoutSignal(REQUEST_TIMEOUT_MS, ctx.signal),
        });

        if (!response.ok) {
          throw new Error(`OpenCode Go usage 接口返回 HTTP ${response.status}`);
        }

        const payload: unknown = await response.json();
        const snapshot = parseOpenCodeGoResponse(payload, meta, now, ctx.settings);
        return {
          ...snapshot,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        return {
          providerId: adapterId,
          name: adapterName,
          subtitle: meta.subtitle,
          kind: ADAPTER_KIND,
          category: meta.category ?? DEFAULT_CATEGORY,
          websiteUrl: meta.websiteUrl,
          accentColor: meta.accentColor ?? DEFAULT_ACCENT_COLOR,
          source: meta.source ?? 'cc_switch',
          enabled: meta.enabled ?? true,
          status: 'error',
          stale: false,
          urgency: 'unknown',
          windows: [],
          planName: adapterName,
          ...(supportedModels && supportedModels.length > 0
            ? { supportedModels }
            : {}),
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: sanitizeErrorMessage(err),
          latencyMs: Date.now() - startedAt,
        };
      }
    },
  };
}

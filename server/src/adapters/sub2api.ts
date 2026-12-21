import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type DailyUsagePoint,
  type ProviderCategory,
  type ProviderModelStat,
  type QuotaSnapshot,
  type QuotaWindow,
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
  round2,
  sanitizeErrorMessage,
  toFiniteNumber,
  toIsoDateString,
  toNonEmptyString,
  type AdapterContext,
  type QuotaAdapter,
  type ResolvedCustomProvider,
} from './types.js';
import { computeUrgency } from './urgency.js';

const DEFAULT_ID = 'vexlapi';
const DEFAULT_NAME = 'VexlAPI';
const ADAPTER_KIND = 'sub2api' as const;
const DEFAULT_POLL_INTERVAL_SEC = 180;
const DEFAULT_ACCENT_COLOR = '#8B5CF6';
const DEFAULT_CATEGORY: ProviderCategory = 'relay';
const DEFAULT_WEBSITE_URL = 'https://sub2api.vexl.dpdns.org';
const REQUEST_TIMEOUT_MS = 12000;
const DAY_MS = 24 * 3600 * 1000;

export interface Sub2ApiMeta {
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

export interface BuiltinSub2ApiOptions {
  syncFromCcSwitch?: boolean;
}

function normalizeSub2ApiUsageUrl(baseUrl: string, endpointPath?: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (endpointPath && endpointPath.trim()) {
    const cleanPath = endpointPath.trim().startsWith('/')
      ? endpointPath.trim()
      : `/${endpointPath.trim()}`;
    return `${trimmed}${cleanPath}`;
  }
  const withoutUsage = trimmed.replace(/\/v1\/usage$/i, '');
  const withoutV1 = withoutUsage.replace(/\/v1$/i, '');
  return `${withoutV1}/v1/usage`;
}

function addDaysIso(startDateRaw: unknown, days: number): string | null {
  const iso = toIsoDateString(startDateRaw);
  if (!iso) {
    return null;
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return null;
  }
  return new Date(ms + days * DAY_MS).toISOString();
}

function parseDailyUsage(raw: unknown): DailyUsagePoint[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const points: DailyUsagePoint[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const date = toNonEmptyString(item['date']);
    if (!date) {
      continue;
    }
    const requests = toFiniteNumber(item['requests']);
    const totalTokens =
      toFiniteNumber(item['total_tokens']) ?? toFiniteNumber(item['totalTokens']);
    const billedCostUsd =
      toFiniteNumber(item['billed_cost']) ??
      toFiniteNumber(item['billedCostUsd']) ??
      toFiniteNumber(item['cost']);

    points.push({
      date,
      ...(requests !== null ? { requests } : {}),
      ...(totalTokens !== null ? { totalTokens } : {}),
      ...(billedCostUsd !== null ? { billedCostUsd } : {}),
    });
  }
  return points.slice(-14);
}

function parseModelStats(raw: unknown): ProviderModelStat[] {
  const stats: ProviderModelStat[] = [];

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) {
        continue;
      }
      const model =
        toNonEmptyString(item['model']) ??
        toNonEmptyString(item['model_name']) ??
        toNonEmptyString(item['name']);
      if (!model) {
        continue;
      }
      const requests =
        toFiniteNumber(item['requests']) ??
        toFiniteNumber(item['request_count']) ??
        toFiniteNumber(item['count']);
      const totalTokens =
        toFiniteNumber(item['total_tokens']) ??
        toFiniteNumber(item['totalTokens']) ??
        toFiniteNumber(item['tokens']);
      const billedCostUsd =
        toFiniteNumber(item['billed_cost']) ??
        toFiniteNumber(item['billedCostUsd']) ??
        toFiniteNumber(item['total_cost']) ??
        toFiniteNumber(item['cost']);

      stats.push({
        model,
        ...(requests !== null ? { requests } : {}),
        ...(totalTokens !== null ? { totalTokens } : {}),
        ...(billedCostUsd !== null ? { billedCostUsd } : {}),
      });
    }
  } else if (isRecord(raw)) {
    for (const [modelKey, value] of Object.entries(raw)) {
      const model = toNonEmptyString(modelKey);
      if (!model || !isRecord(value)) {
        continue;
      }
      const requests =
        toFiniteNumber(value['requests']) ??
        toFiniteNumber(value['request_count']) ??
        toFiniteNumber(value['count']);
      const totalTokens =
        toFiniteNumber(value['total_tokens']) ??
        toFiniteNumber(value['totalTokens']) ??
        toFiniteNumber(value['tokens']);
      const billedCostUsd =
        toFiniteNumber(value['billed_cost']) ??
        toFiniteNumber(value['billedCostUsd']) ??
        toFiniteNumber(value['total_cost']) ??
        toFiniteNumber(value['cost']);

      stats.push({
        model,
        ...(requests !== null ? { requests } : {}),
        ...(totalTokens !== null ? { totalTokens } : {}),
        ...(billedCostUsd !== null ? { billedCostUsd } : {}),
      });
    }
  }

  return stats;
}

export function parseSub2ApiResponse(
  data: unknown,
  meta?: Sub2ApiMeta,
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): QuotaSnapshot {
  if (!isRecord(data)) {
    throw new Error('Sub2API usage 响应格式异常');
  }

  const providerId = meta?.providerId ?? DEFAULT_ID;
  const name = meta?.name ?? DEFAULT_NAME;
  const defaultInterval = meta?.pollIntervalSec ?? DEFAULT_POLL_INTERVAL_SEC;
  const pollIntervalSec = resolvePollIntervalSec(
    providerId,
    defaultInterval,
    settings,
  );

  const unit = toNonEmptyString(data['unit']) ?? 'USD';
  const planName = toNonEmptyString(data['planName']);
  const remaining = toFiniteNumber(data['remaining']);
  const subscription = isRecord(data['subscription']) ? data['subscription'] : null;

  const isValid = data['isValid'];
  if (isValid === false) {
    return {
      providerId,
      name,
      subtitle: meta?.subtitle ?? 'Sub2API 中转',
      kind: ADAPTER_KIND,
      category: meta?.category ?? DEFAULT_CATEGORY,
      websiteUrl: meta?.websiteUrl ?? DEFAULT_WEBSITE_URL,
      accentColor: meta?.accentColor ?? DEFAULT_ACCENT_COLOR,
      source: meta?.source ?? 'cc_switch',
      enabled: meta?.enabled ?? true,
      status: 'error',
      stale: false,
      urgency: 'unknown',
      windows: [],
      ...(planName ? { planName } : {}),
      fetchedAt: now.toISOString(),
      nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
      error: 'API Key 无效或订阅已失效',
    };
  }

  const windows: QuotaWindow[] = [];

  if (subscription) {
    // Daily limit window (if configured by this Sub2API site)
    const dailyLimit = toFiniteNumber(subscription['daily_limit_usd']);
    if (dailyLimit !== null && dailyLimit > 0) {
      const dailyUsed = toFiniteNumber(subscription['daily_usage_usd']) ?? 0;
      const dailyRem = Math.max(0, dailyLimit - dailyUsed);
      const remPct = clampPercent((dailyRem / dailyLimit) * 100);
      const usedPct = clampPercent(100 - remPct);
      const resetsAt = addDaysIso(subscription['daily_window_start'], 1);

      windows.push({
        id: 'sub2api-daily',
        label: '每日额度',
        kind: 'daily',
        remainingPercent: remPct,
        usedPercent: usedPct,
        remainingAmount: round2(dailyRem),
        usedAmount: round2(dailyUsed),
        limitAmount: round2(dailyLimit),
        unit,
        resetsAt,
        windowSeconds: 86400,
      });
    }

    // Weekly limit window
    const weeklyLimit = toFiniteNumber(subscription['weekly_limit_usd']);
    if (weeklyLimit !== null && weeklyLimit > 0) {
      const weeklyUsed = toFiniteNumber(subscription['weekly_usage_usd']);
      const weeklyRem =
        weeklyUsed !== null
          ? Math.max(0, weeklyLimit - weeklyUsed)
          : remaining !== null
            ? Math.max(0, Math.min(weeklyLimit, remaining))
            : null;
      const remPct =
        weeklyRem !== null ? clampPercent((weeklyRem / weeklyLimit) * 100) : null;
      const usedPct = remPct !== null ? clampPercent(100 - remPct) : null;
      const resetsAt = addDaysIso(subscription['weekly_window_start'], 7);

      windows.push({
        id: 'sub2api-weekly',
        label: '每周额度',
        kind: 'weekly',
        remainingPercent: remPct,
        usedPercent: usedPct,
        remainingAmount: weeklyRem !== null ? round2(weeklyRem) : null,
        usedAmount: weeklyUsed !== null ? round2(weeklyUsed) : null,
        limitAmount: round2(weeklyLimit),
        unit,
        resetsAt,
        windowSeconds: 604800,
        isPrimary: true,
      });
    }

    // Monthly limit window (if configured by this Sub2API site)
    const monthlyLimit = toFiniteNumber(subscription['monthly_limit_usd']);
    if (monthlyLimit !== null && monthlyLimit > 0) {
      const monthlyUsed = toFiniteNumber(subscription['monthly_usage_usd']) ?? 0;
      const monthlyRem = Math.max(0, monthlyLimit - monthlyUsed);
      const remPct = clampPercent((monthlyRem / monthlyLimit) * 100);
      const usedPct = clampPercent(100 - remPct);
      const resetsAt =
        addDaysIso(subscription['monthly_window_start'], 30) ??
        toIsoDateString(subscription['expires_at']);

      windows.push({
        id: 'sub2api-monthly',
        label: '每月额度',
        kind: 'monthly',
        remainingPercent: remPct,
        usedPercent: usedPct,
        remainingAmount: round2(monthlyRem),
        usedAmount: round2(monthlyUsed),
        limitAmount: round2(monthlyLimit),
        unit,
        resetsAt,
        windowSeconds: 2592000,
      });
    }
  }

  // Fallback balance window when no subscription limit windows exist
  if (windows.length === 0 && remaining !== null) {
    windows.push({
      id: 'sub2api-balance',
      label: '账户余额',
      kind: 'balance',
      remainingPercent: null,
      usedPercent: null,
      remainingAmount: round2(remaining),
      unit,
      resetsAt: null,
      isPrimary: true,
    });
  }

  // Subscription expiry window
  const expiresAt = subscription ? toIsoDateString(subscription['expires_at']) : null;
  if (expiresAt) {
    windows.push({
      id: 'sub2api-subscription',
      label: '月度到期',
      kind: 'subscription',
      remainingPercent: null,
      usedPercent: null,
      resetsAt: expiresAt,
    });
  }

  // Ensure a primary non-subscription window is marked if any exists
  if (!windows.some((w) => w.isPrimary)) {
    const firstActive = windows.find((w) => w.kind !== 'subscription') ?? windows[0];
    if (firstActive) {
      firstActive.isPrimary = true;
    }
  }

  const { urgency, urgencyHint } = computeUrgency(windows, settings, now);

  const primaryWindow = windows.find((w) => w.isPrimary);
  const headlineAmount =
    remaining !== null
      ? remaining
      : primaryWindow?.remainingAmount !== null &&
          primaryWindow?.remainingAmount !== undefined
        ? primaryWindow.remainingAmount
        : null;
  const headline =
    headlineAmount !== null
      ? `余额 ${headlineAmount.toFixed(2)} ${unit}`
      : undefined;

  const dailyUsage = parseDailyUsage(data['daily_usage']);
  const modelStats = parseModelStats(data['model_stats']);

  return {
    providerId,
    name,
    subtitle: meta?.subtitle ?? 'Sub2API 中转',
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
    ...(planName ? { planName } : {}),
    ...(meta?.supportedModels && meta.supportedModels.length > 0
      ? { supportedModels: meta.supportedModels }
      : {}),
    ...(modelStats.length > 0 ? { modelStats } : {}),
    ...(dailyUsage.length > 0 ? { dailyUsage } : {}),
    fetchedAt: now.toISOString(),
    nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
    error: null,
  };
}

function isCustomProvider(
  input?: BuiltinSub2ApiOptions | ResolvedCustomProvider,
): input is ResolvedCustomProvider {
  return Boolean(input && 'id' in input && 'baseUrl' in input);
}

export function createSub2ApiAdapter(
  providerOrOptions?: BuiltinSub2ApiOptions | ResolvedCustomProvider,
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
      let baseUrl: string = custom ? custom.baseUrl : DEFAULT_WEBSITE_URL;
      let endpointPath: string | undefined = custom?.endpointPath;
      let authHeader = custom?.authHeader || 'Authorization';
      let authPrefix = custom ? custom.authPrefix : 'Bearer';
      let websiteUrl = custom?.websiteUrl ?? DEFAULT_WEBSITE_URL;
      let supportedModels: string[] | undefined;

      if (custom) {
        apiKey = toNonEmptyString(custom.apiKey);
      } else {
        const allowCcSwitch =
          defaultSyncCcSwitch && ctx.settings.syncFromCcSwitch;
        if (allowCcSwitch) {
          const creds = readCcSwitchProviderCredentials();
          if (creds?.vexlapi) {
            apiKey = creds.vexlapi.apiKey;
            if (creds.vexlapi.baseUrl) {
              baseUrl = creds.vexlapi.baseUrl;
            }
            if (creds.vexlapi.websiteUrl) {
              websiteUrl = creds.vexlapi.websiteUrl;
            }
            supportedModels = creds.vexlapi.supportedModels;
          }
        }
        if (!apiKey) {
          apiKey = toNonEmptyString(process.env['VEXLAPI_API_KEY']);
        }
      }

      const meta: Sub2ApiMeta = {
        providerId: adapterId,
        name: adapterName,
        subtitle: custom?.subtitle ?? 'Sub2API 中转',
        websiteUrl,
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
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: custom
            ? `未配置 ${adapterName} 的 API Key`
            : '未在 CC-Switch 中检测到 VexlAPI 凭证，请确认已配置或开启 CC-Switch 同步',
          latencyMs: Date.now() - startedAt,
        };
      }

      try {
        const url = normalizeSub2ApiUsageUrl(baseUrl, endpointPath);
        const response = await adapterFetch(url, {
          method: 'GET',
          headers: {
            [authHeader]: buildAuthHeaderValue(authPrefix, apiKey),
            Accept: 'application/json',
          },
          signal: createTimeoutSignal(REQUEST_TIMEOUT_MS, ctx.signal),
        });

        if (!response.ok) {
          throw new Error(`${adapterName} usage 接口返回 HTTP ${response.status}`);
        }

        const payload: unknown = await response.json();
        const snapshot = parseSub2ApiResponse(payload, meta, now, ctx.settings);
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

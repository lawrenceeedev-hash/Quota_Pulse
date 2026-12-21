import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type QuotaSnapshot,
  type QuotaWindow,
  type QuotaWindowKind,
} from '@quota/shared';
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

const REQUEST_TIMEOUT_MS = 12000;

/**
 * Extracts a nested property using dot-path notation (e.g. `data.quota.remaining`
 * or `windows.0.percent`, as well as bracket index syntax `windows[0].percent`).
 */
export function extractByPath(obj: unknown, path?: string): unknown {
  if (!path || !path.trim() || obj === null || obj === undefined) {
    return undefined;
  }

  const normalized = path
    .trim()
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/^\.+|\.+$/g, '');
  if (!normalized) {
    return undefined;
  }

  const segments = normalized.split('.').filter((s) => s.length > 0);
  let current: unknown = obj;

  for (const segment of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) {
        return undefined;
      }
      const index = Number(segment);
      current = current[index];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }

  return current;
}

function inferWindowKind(label: string, hasResetsAt: boolean): QuotaWindowKind {
  const lower = label.toLowerCase();
  if (lower.includes('5h') || lower.includes('5 小时') || lower.includes('5小时')) {
    return '5h';
  }
  if (lower.includes('daily') || lower.includes('每日') || lower.includes('日')) {
    return 'daily';
  }
  if (lower.includes('weekly') || lower.includes('每周') || lower.includes('周')) {
    return 'weekly';
  }
  if (lower.includes('monthly') || lower.includes('每月') || lower.includes('月')) {
    return 'monthly';
  }
  return hasResetsAt ? 'monthly' : 'balance';
}

function normalizeCustomHttpUrl(baseUrl: string, endpointPath?: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!endpointPath || !endpointPath.trim()) {
    return cleanBase;
  }
  const cleanEndpoint = endpointPath.trim().startsWith('/')
    ? endpointPath.trim()
    : `/${endpointPath.trim()}`;
  return `${cleanBase}${cleanEndpoint}`;
}

export function parseCustomHttpResponse(
  data: unknown,
  provider: ResolvedCustomProvider,
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): QuotaSnapshot {
  const mapping = provider.fieldMapping;
  const pollIntervalSec = resolvePollIntervalSec(
    provider.id,
    provider.pollIntervalSec,
    settings,
  );

  let remaining = toFiniteNumber(extractByPath(data, mapping?.remainingPath));
  let used = toFiniteNumber(extractByPath(data, mapping?.usedPath));
  const limit = toFiniteNumber(extractByPath(data, mapping?.limitPath));
  const remainingPercentRaw = toFiniteNumber(
    extractByPath(data, mapping?.remainingPercentPath),
  );
  const usedPercentRaw = toFiniteNumber(
    extractByPath(data, mapping?.usedPercentPath),
  );
  const resetsAt = toIsoDateString(extractByPath(data, mapping?.resetsAtPath));
  const planName = toNonEmptyString(extractByPath(data, mapping?.planNamePath));
  const unit = toNonEmptyString(mapping?.unit);
  const windowLabel = toNonEmptyString(mapping?.windowLabel) ?? '配额余量';

  if (remaining === null && limit !== null && used !== null) {
    remaining = Math.max(0, limit - used);
  }
  if (used === null && limit !== null && remaining !== null) {
    used = Math.max(0, limit - remaining);
  }

  let remainingPercent: number | null = null;
  let usedPercent: number | null = null;

  if (remainingPercentRaw !== null) {
    remainingPercent = clampPercent(remainingPercentRaw);
    usedPercent =
      usedPercentRaw !== null
        ? clampPercent(usedPercentRaw)
        : clampPercent(100 - remainingPercent);
  } else if (usedPercentRaw !== null) {
    usedPercent = clampPercent(usedPercentRaw);
    remainingPercent = clampPercent(100 - usedPercent);
  } else if (limit !== null && limit > 0 && remaining !== null) {
    remainingPercent = clampPercent((remaining / limit) * 100);
    usedPercent = clampPercent(100 - remainingPercent);
  } else if (limit !== null && limit > 0 && used !== null) {
    usedPercent = clampPercent((used / limit) * 100);
    remainingPercent = clampPercent(100 - usedPercent);
  }

  const windows: QuotaWindow[] = [];
  if (
    remaining !== null ||
    used !== null ||
    limit !== null ||
    remainingPercent !== null ||
    resetsAt !== null
  ) {
    windows.push({
      id: `${provider.id}-primary`,
      label: windowLabel,
      kind: inferWindowKind(windowLabel, resetsAt !== null),
      remainingPercent,
      usedPercent,
      ...(remaining !== null ? { remainingAmount: round2(remaining) } : {}),
      ...(used !== null ? { usedAmount: round2(used) } : {}),
      ...(limit !== null ? { limitAmount: round2(limit) } : {}),
      ...(unit ? { unit } : {}),
      resetsAt,
      isPrimary: true,
    });
  }

  const { urgency, urgencyHint } = computeUrgency(windows, settings, now);

  let headline: string | undefined;
  if (remaining !== null && unit) {
    headline = `余额 ${remaining.toFixed(2)} ${unit}`;
  } else if (remainingPercent !== null) {
    headline = `${windowLabel} ${remainingPercent}%`;
  } else if (remaining !== null) {
    headline = `余额 ${round2(remaining)}`;
  }

  return {
    providerId: provider.id,
    name: provider.name,
    ...(provider.subtitle ? { subtitle: provider.subtitle } : {}),
    kind: 'custom_http',
    category: 'custom',
    websiteUrl: provider.websiteUrl ?? provider.baseUrl,
    accentColor: provider.accentColor,
    source: 'custom',
    enabled: provider.enabled,
    status: 'ok',
    stale: false,
    urgency,
    ...(urgencyHint ? { urgencyHint } : {}),
    windows,
    ...(headline ? { headline } : {}),
    ...(planName ? { planName } : {}),
    fetchedAt: now.toISOString(),
    nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
    error: null,
  };
}

export function createCustomHttpAdapter(
  provider: ResolvedCustomProvider,
): QuotaAdapter {
  return {
    id: provider.id,
    name: provider.name,
    kind: 'custom_http',
    defaultPollIntervalSec: provider.pollIntervalSec,

    async fetchQuota(ctx: AdapterContext): Promise<QuotaSnapshot> {
      const now = ctx.now ? ctx.now() : new Date();
      const startedAt = Date.now();
      const pollIntervalSec = resolvePollIntervalSec(
        provider.id,
        provider.pollIntervalSec,
        ctx.settings,
      );

      try {
        const url = normalizeCustomHttpUrl(
          provider.baseUrl,
          provider.endpointPath,
        );
        const headers: Record<string, string> = {
          Accept: 'application/json',
        };
        const apiKey = toNonEmptyString(provider.apiKey);
        if (apiKey) {
          const authHeader = provider.authHeader || 'Authorization';
          headers[authHeader] = buildAuthHeaderValue(
            provider.authPrefix ?? 'Bearer',
            apiKey,
          );
        }

        const response = await adapterFetch(url, {
          method: 'GET',
          headers,
          signal: createTimeoutSignal(REQUEST_TIMEOUT_MS, ctx.signal),
        });

        if (!response.ok) {
          throw new Error(`${provider.name} 接口返回 HTTP ${response.status}`);
        }

        const payload: unknown = await response.json();
        const snapshot = parseCustomHttpResponse(
          payload,
          provider,
          now,
          ctx.settings,
        );
        return {
          ...snapshot,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        return {
          providerId: provider.id,
          name: provider.name,
          ...(provider.subtitle ? { subtitle: provider.subtitle } : {}),
          kind: 'custom_http',
          category: 'custom',
          websiteUrl: provider.websiteUrl ?? provider.baseUrl,
          accentColor: provider.accentColor,
          source: 'custom',
          enabled: provider.enabled,
          status: 'error',
          stale: false,
          urgency: 'unknown',
          windows: [],
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: sanitizeErrorMessage(err),
          latencyMs: Date.now() - startedAt,
        };
      }
    },
  };
}

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_APP_SETTINGS,
  WEEKLY_TO_5H_RATIOS,
  type AppSettings,
  type QuotaSnapshot,
  type QuotaWindow,
  type QuotaWindowKind,
} from '@quota/shared';
import { adapterFetch } from './httpClient.js';
import {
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
} from './types.js';
import { computeUrgency } from './urgency.js';

const ADAPTER_ID = 'openai-plus';
const ADAPTER_NAME = 'OpenAI Plus';
const ADAPTER_KIND = 'openai_codex' as const;
const DEFAULT_POLL_INTERVAL_SEC = 120;
const ACCENT_COLOR = '#10A37F';
const CATEGORY = 'official' as const;
const WEBSITE_URL = 'https://chatgpt.com/codex';
const USAGE_ENDPOINT = 'https://chatgpt.com/backend-api/wham/usage';
const REQUEST_TIMEOUT_MS = 12000;

interface CodexAuthCredentials {
  accessToken: string;
  accountId?: string;
}

async function readCodexAuthCredentials(
  authPathOverride?: string,
): Promise<CodexAuthCredentials | null> {
  const authPath =
    authPathOverride ?? path.join(os.homedir(), '.codex', 'auth.json');
  try {
    const raw = await fs.readFile(authPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }
    const tokens = isRecord(parsed['tokens']) ? parsed['tokens'] : null;
    const accessToken =
      toNonEmptyString(tokens?.['access_token']) ??
      toNonEmptyString(parsed['access_token']);
    if (!accessToken) {
      return null;
    }
    const accountId =
      toNonEmptyString(tokens?.['account_id']) ??
      toNonEmptyString(parsed['account_id']);
    return {
      accessToken,
      ...(accountId ? { accountId } : {}),
    };
  } catch {
    return null;
  }
}

function classifyCodexWindow(limitSeconds: number | null, fallbackKind: QuotaWindowKind): {
  kind: QuotaWindowKind;
  label: string;
} {
  if (limitSeconds !== null) {
    if (limitSeconds <= 6 * 3600) {
      return { kind: '5h', label: '5 小时' };
    }
    if (limitSeconds <= 36 * 3600) {
      return { kind: 'daily', label: '每日' };
    }
    if (limitSeconds <= 10 * 86400) {
      return { kind: 'weekly', label: '每周' };
    }
    return { kind: 'monthly', label: '每月' };
  }

  if (fallbackKind === '5h') {
    return { kind: '5h', label: '5 小时' };
  }
  if (fallbackKind === 'weekly') {
    return { kind: 'weekly', label: '每周' };
  }
  return { kind: fallbackKind, label: '周期' };
}

function parseCodexWindow(
  rawWindow: unknown,
  id: string,
  fallbackKind: QuotaWindowKind,
  isPrimary: boolean,
  now: Date,
): QuotaWindow | null {
  if (!isRecord(rawWindow)) {
    return null;
  }

  const usedRaw = toFiniteNumber(rawWindow['used_percent']);
  const usedPercent = usedRaw !== null ? clampPercent(usedRaw) : null;
  const remainingPercent =
    usedPercent !== null ? clampPercent(100 - usedPercent) : null;
  const limitSeconds = toFiniteNumber(rawWindow['limit_window_seconds']);
  const { kind, label } = classifyCodexWindow(limitSeconds, fallbackKind);

  let resetsAt = toIsoDateString(rawWindow['reset_at']);
  if (!resetsAt) {
    const resetAfterSec = toFiniteNumber(rawWindow['reset_after_seconds']);
    if (resetAfterSec !== null && resetAfterSec >= 0) {
      resetsAt = new Date(now.getTime() + resetAfterSec * 1000).toISOString();
    }
  }

  return {
    id,
    label,
    kind,
    remainingPercent,
    usedPercent,
    resetsAt,
    windowSeconds: limitSeconds,
    ...(isPrimary ? { isPrimary: true } : {}),
  };
}

function formatPlanName(planType?: string): string {
  if (!planType) {
    return ADAPTER_NAME;
  }
  const normalized = planType.trim().toLowerCase();
  if (normalized === 'plus') return 'ChatGPT Plus';
  if (normalized === 'pro') return 'ChatGPT Pro';
  if (normalized === 'team') return 'ChatGPT Team';
  if (normalized === 'enterprise') return 'ChatGPT Enterprise';
  return `ChatGPT ${planType.charAt(0).toUpperCase()}${planType.slice(1)}`;
}

export function parseOpenAICodexResponse(
  data: unknown,
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): QuotaSnapshot {
  if (!isRecord(data)) {
    throw new Error('OpenAI Codex usage 响应格式异常');
  }

  const rateLimit = isRecord(data['rate_limit']) ? data['rate_limit'] : null;
  if (!rateLimit) {
    throw new Error('OpenAI Codex usage 缺少 rate_limit 字段');
  }

  const windows: QuotaWindow[] = [];
  const primary = parseCodexWindow(
    rateLimit['primary_window'],
    'openai-primary',
    '5h',
    true,
    now,
  );
  if (primary) {
    windows.push(primary);
  }

  const secondary = parseCodexWindow(
    rateLimit['secondary_window'],
    'openai-secondary',
    'weekly',
    false,
    now,
  );
  if (secondary) {
    if (primary?.kind === '5h' && secondary.kind === 'weekly') {
      secondary.weeklyTo5hRatio = WEEKLY_TO_5H_RATIOS.openaiPlus;
    }
    windows.push(secondary);
  }

  if (windows.length > 0 && !windows.some((w) => w.isPrimary)) {
    const first = windows[0];
    if (first) {
      first.isPrimary = true;
    }
  }

  const { urgency, urgencyHint } = computeUrgency(windows, settings, now);
  const pollIntervalSec = resolvePollIntervalSec(
    ADAPTER_ID,
    DEFAULT_POLL_INTERVAL_SEC,
    settings,
  );

  const planType = toNonEmptyString(data['plan_type']);
  const planName = formatPlanName(planType);

  const headlineParts: string[] = [];
  if (primary?.remainingPercent !== null && primary?.remainingPercent !== undefined) {
    headlineParts.push(`${primary.label}剩余 ${primary.remainingPercent}%`);
  }
  if (
    secondary?.remainingPercent !== null &&
    secondary?.remainingPercent !== undefined
  ) {
    headlineParts.push(`${secondary.label} ${secondary.remainingPercent}%`);
  }
  const headline =
    headlineParts.length > 0 ? headlineParts.join(' · ') : undefined;

  return {
    providerId: ADAPTER_ID,
    name: ADAPTER_NAME,
    subtitle: 'Codex CLI',
    kind: ADAPTER_KIND,
    category: CATEGORY,
    websiteUrl: WEBSITE_URL,
    accentColor: ACCENT_COLOR,
    source: 'auto_local',
    enabled: true,
    status: 'ok',
    stale: false,
    urgency,
    ...(urgencyHint ? { urgencyHint } : {}),
    windows,
    ...(headline ? { headline } : {}),
    planName,
    fetchedAt: now.toISOString(),
    nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
    error: null,
  };
}

export function createOpenAICodexAdapter(): QuotaAdapter {
  return {
    id: ADAPTER_ID,
    name: ADAPTER_NAME,
    kind: ADAPTER_KIND,
    defaultPollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,

    async fetchQuota(ctx: AdapterContext): Promise<QuotaSnapshot> {
      const now = ctx.now ? ctx.now() : new Date();
      const startedAt = Date.now();
      const pollIntervalSec = resolvePollIntervalSec(
        ADAPTER_ID,
        DEFAULT_POLL_INTERVAL_SEC,
        ctx.settings,
      );

      const creds = await readCodexAuthCredentials();
      if (!creds) {
        return {
          providerId: ADAPTER_ID,
          name: ADAPTER_NAME,
          subtitle: 'Codex CLI',
          kind: ADAPTER_KIND,
          category: CATEGORY,
          websiteUrl: WEBSITE_URL,
          accentColor: ACCENT_COLOR,
          source: 'auto_local',
          enabled: true,
          status: 'unconfigured',
          stale: false,
          urgency: 'unknown',
          windows: [],
          planName: ADAPTER_NAME,
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: '未找到 ~/.codex/auth.json 登录凭证，请先完成 Codex 登录',
          latencyMs: Date.now() - startedAt,
        };
      }

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${creds.accessToken}`,
          'User-Agent': 'codex-cli/1.0',
          Accept: 'application/json',
        };
        if (creds.accountId) {
          headers['ChatGPT-Account-Id'] = creds.accountId;
        }

        const response = await adapterFetch(USAGE_ENDPOINT, {
          method: 'GET',
          headers,
          signal: createTimeoutSignal(REQUEST_TIMEOUT_MS, ctx.signal),
        });

        if (!response.ok) {
          throw new Error(`OpenAI usage 接口返回 HTTP ${response.status}`);
        }

        const payload: unknown = await response.json();
        const snapshot = parseOpenAICodexResponse(payload, now, ctx.settings);
        return {
          ...snapshot,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        return {
          providerId: ADAPTER_ID,
          name: ADAPTER_NAME,
          subtitle: 'Codex CLI',
          kind: ADAPTER_KIND,
          category: CATEGORY,
          websiteUrl: WEBSITE_URL,
          accentColor: ACCENT_COLOR,
          source: 'auto_local',
          enabled: true,
          status: 'error',
          stale: false,
          urgency: 'unknown',
          windows: [],
          planName: ADAPTER_NAME,
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: sanitizeErrorMessage(err),
          latencyMs: Date.now() - startedAt,
        };
      }
    },
  };
}

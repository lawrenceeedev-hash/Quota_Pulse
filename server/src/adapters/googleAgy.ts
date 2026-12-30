import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_APP_SETTINGS,
  WEEKLY_TO_5H_RATIOS,
  type AppSettings,
  type QuotaSnapshot,
  type QuotaWindow,
  type QuotaWindowKind,
} from '@quota/shared';
import {
  clampPercent,
  computeNextRefreshAt,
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

const execFileAsync = promisify(execFile);

const ADAPTER_ID = 'google-ai-pro';
const ADAPTER_NAME = 'Google AI Pro';
const ADAPTER_KIND = 'google_agy' as const;
const DEFAULT_POLL_INTERVAL_SEC = 180;
const ACCENT_COLOR = '#4285F4';
const CATEGORY = 'official' as const;
const WEBSITE_URL = 'https://antigravity.google';

function resolveAgyBinary(): string {
  const fromEnv = toNonEmptyString(process.env['AGY_BIN']);
  if (fromEnv) {
    return fromEnv;
  }

  const binDir = path.join(os.homedir(), '.gemini', 'bin');
  if (process.platform === 'win32') {
    const winExe = path.join(binDir, 'agy.exe');
    if (fs.existsSync(winExe)) {
      return winExe;
    }
    const winPlain = path.join(binDir, 'agy');
    if (fs.existsSync(winPlain)) {
      return winPlain;
    }
  } else {
    const unixBin = path.join(binDir, 'agy');
    if (fs.existsSync(unixBin)) {
      return unixBin;
    }
  }

  return 'agy';
}

function mapGroupLabel(rawName: string): string {
  if (/gemini/i.test(rawName)) {
    return 'Gemini';
  }
  if (/claude|gpt|3p/i.test(rawName)) {
    return 'Claude/GPT';
  }
  return rawName.trim() || 'Default';
}

function mapBucketWindow(rawWindow: string): {
  kind: QuotaWindowKind;
  label: string;
  windowSeconds: number | null;
  sortRank: number;
} {
  const normalized = rawWindow.trim().toLowerCase();
  if (normalized === '5h' || normalized.includes('five hour')) {
    return { kind: '5h', label: '5 小时', windowSeconds: 18000, sortRank: 0 };
  }
  if (normalized === 'daily' || normalized === '1d') {
    return { kind: 'daily', label: '每日', windowSeconds: 86400, sortRank: 1 };
  }
  if (normalized === 'weekly' || normalized === '7d') {
    return { kind: 'weekly', label: '每周', windowSeconds: 604800, sortRank: 2 };
  }
  if (normalized === 'monthly' || normalized === '30d') {
    return { kind: 'monthly', label: '每月', windowSeconds: 2592000, sortRank: 3 };
  }
  return { kind: 'balance', label: rawWindow || '配额', windowSeconds: null, sortRank: 9 };
}

function extractModelsFromDescription(description?: string): string[] {
  if (!description) {
    return [];
  }
  const match = /models within this group:\s*(.+)$/i.exec(description.trim());
  const segment = match?.[1];
  if (!segment) {
    return [];
  }
  return segment
    .replace(/\.$/, '')
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m.length > 0 && m !== '...');
}

function parseJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('agy usage 输出为空');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('无法解析 agy usage JSON 输出');
  }
}

export function parseGoogleAgyOutput(
  rawText: string,
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): QuotaSnapshot {
  const parsed = parseJsonPayload(rawText);
  if (!isRecord(parsed)) {
    throw new Error('agy usage 返回结构异常');
  }

  const statusText = toNonEmptyString(parsed['status']);
  if (statusText && statusText.toUpperCase() !== 'SUCCESS') {
    throw new Error(`agy usage 返回失败状态: ${statusText}`);
  }

  const command = isRecord(parsed['command']) ? parsed['command'] : null;
  const data = isRecord(command?.['data'])
    ? command['data']
    : isRecord(parsed['data'])
      ? parsed['data']
      : null;

  const rawGroups = Array.isArray(data?.['groups']) ? data['groups'] : null;
  if (!rawGroups) {
    throw new Error('agy usage 缺少 groups 数据');
  }

  const windows: QuotaWindow[] = [];
  const supportedModelsSet = new Set<string>();

  for (const rawGroup of rawGroups) {
    if (!isRecord(rawGroup)) {
      continue;
    }
    const groupName = mapGroupLabel(toNonEmptyString(rawGroup['name']) ?? '');
    const description = toNonEmptyString(rawGroup['description']);
    for (const model of extractModelsFromDescription(description)) {
      supportedModelsSet.add(model);
    }

    const rawBuckets = Array.isArray(rawGroup['buckets']) ? rawGroup['buckets'] : [];
    const mappedBuckets: Array<{ window: QuotaWindow; sortRank: number }> = [];

    for (let idx = 0; idx < rawBuckets.length; idx += 1) {
      const rawBucket = rawBuckets[idx];
      if (!isRecord(rawBucket)) {
        continue;
      }

      const bucketId =
        toNonEmptyString(rawBucket['id']) ?? `${groupName.toLowerCase()}-${idx}`;
      const rawWindowType =
        toNonEmptyString(rawBucket['window']) ??
        toNonEmptyString(rawBucket['name']) ??
        '';
      const { kind, label, windowSeconds, sortRank } = mapBucketWindow(rawWindowType);

      const fraction = toFiniteNumber(rawBucket['remaining_fraction']);
      const remainingPercent =
        fraction !== null ? clampPercent(fraction * 100) : null;
      const usedPercent =
        remainingPercent !== null ? clampPercent(100 - remainingPercent) : null;
      const resetsAt = toIsoDateString(rawBucket['reset_time']);

      const isPrimary =
        bucketId === 'gemini-5h' || (groupName === 'Gemini' && kind === '5h');
      const weeklyTo5hRatio =
        kind === 'weekly'
          ? groupName === 'Gemini'
            ? WEEKLY_TO_5H_RATIOS.googleAiProGemini
            : groupName === 'Claude/GPT'
              ? WEEKLY_TO_5H_RATIOS.googleAiProClaudeGpt
              : undefined
          : undefined;

      mappedBuckets.push({
        sortRank,
        window: {
          id: bucketId,
          group: groupName,
          label,
          kind,
          remainingPercent,
          usedPercent,
          resetsAt,
          windowSeconds,
          ...(weeklyTo5hRatio !== undefined ? { weeklyTo5hRatio } : {}),
          ...(isPrimary ? { isPrimary: true } : {}),
        },
      });
    }

    // Ensure 5h always precedes weekly within each group
    mappedBuckets.sort((a, b) => a.sortRank - b.sortRank);
    for (const entry of mappedBuckets) {
      windows.push(entry.window);
    }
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

  const gemini5h = windows.find((w) => w.group === 'Gemini' && w.kind === '5h');
  const geminiWeekly = windows.find(
    (w) => w.group === 'Gemini' && w.kind === 'weekly',
  );
  const headlineParts: string[] = [];
  if (gemini5h?.remainingPercent !== null && gemini5h?.remainingPercent !== undefined) {
    headlineParts.push(`Gemini 5h ${gemini5h.remainingPercent}%`);
  }
  if (
    geminiWeekly?.remainingPercent !== null &&
    geminiWeekly?.remainingPercent !== undefined
  ) {
    headlineParts.push(`每周 ${geminiWeekly.remainingPercent}%`);
  }
  const headline =
    headlineParts.length > 0 ? headlineParts.join(' · ') : undefined;

  const supportedModels = Array.from(supportedModelsSet);

  return {
    providerId: ADAPTER_ID,
    name: ADAPTER_NAME,
    subtitle: 'Antigravity CLI',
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
    planName: ADAPTER_NAME,
    ...(supportedModels.length > 0 ? { supportedModels } : {}),
    fetchedAt: now.toISOString(),
    nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
    error: null,
  };
}

export function createGoogleAgyAdapter(): QuotaAdapter {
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

      try {
        const agyPath = resolveAgyBinary();
        const { stdout } = await execFileAsync(agyPath, ['usage', '--json'], {
          timeout: 15000,
          windowsHide: true,
          maxBuffer: 2 * 1024 * 1024,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });

        const snapshot = parseGoogleAgyOutput(stdout, now, ctx.settings);
        return {
          ...snapshot,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        const errorCode =
          isRecord(err) && typeof err['code'] === 'string' ? err['code'] : undefined;
        const killed =
          isRecord(err) && err['killed'] === true;
        const isMissingBin = errorCode === 'ENOENT';
        const isTimeout = killed || errorCode === 'ETIMEDOUT' || errorCode === 'ABORT_ERR';

        let safeError = 'Antigravity CLI 额度查询失败，请确认登录态正常';
        if (isMissingBin) {
          safeError = '未找到 agy 可执行文件，请安装 Antigravity CLI 或配置 AGY_BIN';
        } else if (isTimeout) {
          safeError = 'Antigravity CLI 额度查询超时，请稍后重试';
        } else if (err instanceof Error && err.message.startsWith('agy usage')) {
          safeError = sanitizeErrorMessage(err);
        }

        return {
          providerId: ADAPTER_ID,
          name: ADAPTER_NAME,
          subtitle: 'Antigravity CLI',
          kind: ADAPTER_KIND,
          category: CATEGORY,
          websiteUrl: WEBSITE_URL,
          accentColor: ACCENT_COLOR,
          source: 'auto_local',
          enabled: true,
          status: isMissingBin ? 'unconfigured' : 'error',
          stale: false,
          urgency: 'unknown',
          windows: [],
          planName: ADAPTER_NAME,
          fetchedAt: null,
          nextRefreshAt: computeNextRefreshAt(now, pollIntervalSec),
          error: safeError,
          latencyMs: Date.now() - startedAt,
        };
      }
    },
  };
}

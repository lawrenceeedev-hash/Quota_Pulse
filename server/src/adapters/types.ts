import type {
  AppSettings,
  CustomProviderInput,
  QuotaSnapshot,
} from '@quota/shared';

export interface ResolvedCustomProvider extends CustomProviderInput {
  id: string;
  authHeader: string;
  authPrefix: string;
  accentColor: string;
  enabled: boolean;
  pollIntervalSec: number;
}

export interface AdapterContext {
  settings: AppSettings;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface QuotaAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: QuotaSnapshot['kind'];
  readonly defaultPollIntervalSec: number;
  fetchQuota(ctx: AdapterContext): Promise<QuotaSnapshot>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export function toNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function clampPercent(value: number): number {
  return round1(Math.max(0, Math.min(100, value)));
}

export function toIsoDateString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Treat numbers below 1e12 as Unix epoch seconds, otherwise milliseconds
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric)) {
        const ms = Math.abs(numeric) < 1e12 ? numeric * 1000 : numeric;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
      }
    }
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return null;
}

export function computeNextRefreshAt(now: Date, pollIntervalSec: number): string {
  const safeSec = Math.max(10, Math.floor(pollIntervalSec));
  return new Date(now.getTime() + safeSec * 1000).toISOString();
}

export function resolvePollIntervalSec(
  providerId: string,
  defaultPollIntervalSec: number,
  settings: AppSettings,
): number {
  const configured = settings.pollIntervalsSec[providerId];
  if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 10) {
    return Math.floor(configured);
  }
  return defaultPollIntervalSec;
}

export function createTimeoutSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!parentSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([parentSignal, timeoutSignal]);
}

export function buildAuthHeaderValue(prefix: string, apiKey: string): string {
  const trimmedKey = apiKey.trim();
  if (!prefix) {
    return trimmedKey;
  }
  if (/\s$/.test(prefix)) {
    return `${prefix}${trimmedKey}`;
  }
  return `${prefix} ${trimmedKey}`;
}

export function sanitizeErrorMessage(err: unknown): string {
  let message = '未知错误';
  if (err instanceof Error) {
    message = err.message || err.name;
  } else if (typeof err === 'string' && err.trim()) {
    message = err.trim();
  }
  // Redact any accidental credentials, JWTs, API keys, or query secrets
  return message
    .replace(/(Bearer\s+|Basic\s+|Authorization:\s*)[A-Za-z0-9._\-+/=:]{6,}/gi, '$1***')
    .replace(/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}(?:\.[A-Za-z0-9_\-]*)?\b/g, '<jwt-redacted>')
    .replace(/\b((?:sk|oc_sk|pk|rk|api)[-_][A-Za-z0-9_\-]{6,})\b/gi, '***')
    .replace(/([?&](?:api_?key|token|secret|auth|key)=)[^&\s]+/gi, '$1***')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 220);
}

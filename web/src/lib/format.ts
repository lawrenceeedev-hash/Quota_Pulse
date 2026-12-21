import type {
  ProviderCategory,
  ProviderKind,
  QuotaSnapshot,
  QuotaWindow,
  TodoCategory,
  TodoCostTier,
  TodoPriority,
  TodoStatus,
  UrgencyTag,
} from '@quota/shared';

export const CATEGORY_LABELS: Record<ProviderCategory, string> = {
  official: '官方',
  coding_plan: '订阅计划',
  relay: '中转站',
  custom: '自定义',
};

export const PROVIDER_KIND_LABELS: Record<ProviderKind, string> = {
  google_agy: 'Google AI / AGY',
  openai_codex: 'OpenAI Codex',
  opencode_go: 'OpenCode Go',
  sub2api: 'Sub2API 中转站',
  custom_http: '通用 HTTP JSON',
};

export const TODO_PRIORITY_META: Record<
  TodoPriority,
  { label: string; dotClass: string; badgeClass: string }
> = {
  p0: {
    label: 'P0',
    dotClass: 'bg-rose-500',
    badgeClass: 'text-rose-300 bg-rose-500/12 border-rose-500/25',
  },
  p1: {
    label: 'P1',
    dotClass: 'bg-amber-400',
    badgeClass: 'text-amber-300 bg-amber-500/12 border-amber-500/25',
  },
  p2: {
    label: 'P2',
    dotClass: 'bg-sky-400',
    badgeClass: 'text-sky-300 bg-sky-500/12 border-sky-500/25',
  },
  p3: {
    label: 'P3',
    dotClass: 'bg-zinc-500',
    badgeClass: 'text-zinc-400 bg-white/[0.04] border-white/[0.08]',
  },
};

export const TODO_COST_META: Record<
  TodoCostTier,
  { label: string; short: string; badgeClass: string }
> = {
  light: {
    label: '低难度',
    short: '低',
    badgeClass: 'text-emerald-300/90 bg-emerald-500/10 border-emerald-500/20',
  },
  medium: {
    label: '中难度',
    short: '中',
    badgeClass: 'text-sky-300/90 bg-sky-500/10 border-sky-500/20',
  },
  heavy: {
    label: '高难度',
    short: '高',
    badgeClass: 'text-amber-300 bg-amber-500/12 border-amber-500/25',
  },
};

export const TODO_CATEGORY_LABELS: Record<TodoCategory, string> = {
  writing: '材料撰写',
  research: '方法科研',
  fullstack: '前后端开发',
};

export const TODO_STATUS_LABELS: Record<TodoStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  done: '已完成',
};

export const URGENCY_META: Record<
  UrgencyTag,
  { label: string; badgeClass: string; showBadge: boolean }
> = {
  use_soon: {
    label: '即将刷新·优先用',
    badgeClass: 'text-amber-300 bg-amber-500/14 border-amber-400/30',
    showBadge: true,
  },
  plenty: {
    label: '充裕',
    badgeClass: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25',
    showBadge: false,
  },
  caution: {
    label: '余量偏低',
    badgeClass: 'text-amber-300 bg-amber-500/12 border-amber-500/25',
    showBadge: true,
  },
  critical: {
    label: '额度紧张',
    badgeClass: 'text-rose-300 bg-rose-500/14 border-rose-500/30',
    showBadge: true,
  },
  exhausted: {
    label: '已耗尽',
    badgeClass: 'text-rose-200 bg-rose-500/22 border-rose-500/40',
    showBadge: true,
  },
  unknown: {
    label: '未知',
    badgeClass: 'text-zinc-400 bg-white/[0.05] border-white/[0.1]',
    showBadge: false,
  },
};

export function clampPercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.max(0, Math.min(100, value));
}

export function formatPercent(value: number | null | undefined): string {
  const clamped = clampPercent(value);
  if (clamped === null) return '--';
  if (clamped > 0 && clamped < 1) return '<1%';
  return `${Math.round(clamped)}%`;
}

export function formatAmount(
  value: number | null | undefined,
  unit?: string,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '--';
  const normalizedUnit = (unit ?? '').trim();
  if (normalizedUnit === 'USD' || normalizedUnit === '$') {
    const abs = Math.abs(value);
    const decimals = abs >= 100 ? 2 : abs >= 10 ? 2 : 2;
    return `$${value.toFixed(decimals)}`;
  }
  if (normalizedUnit) {
    const formatted = Number.isInteger(value) ? String(value) : value.toFixed(2);
    return `${formatted} ${normalizedUnit}`;
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '$0.00';
  if (value > 0 && value < 0.01) return '<$0.01';
  return `$${value.toFixed(2)}`;
}

export function formatCompactTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '--';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function formatRelativeSync(iso: string | null, nowMs: number): string {
  if (!iso) return '尚未同步';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m 前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h 前`;
  return `${Math.floor(diffHour / 24)}d 前`;
}

export function getPrimaryWindow(
  snapshot: QuotaSnapshot,
  windowGroup?: string,
): QuotaWindow | null {
  if (snapshot.windows.length === 0) return null;
  if (windowGroup) {
    const groupWins = snapshot.windows.filter(
      (w) =>
        w.kind !== 'subscription' &&
        w.group?.toLowerCase() === windowGroup.toLowerCase(),
    );
    if (groupWins.length > 0) {
      const fiveH = groupWins.find((w) => w.kind === '5h');
      return fiveH ?? groupWins[0] ?? null;
    }
  }
  const marked = snapshot.windows.find((w) => w.isPrimary);
  if (marked) return marked;
  const fiveHour = snapshot.windows.find((w) => w.kind === '5h');
  if (fiveHour) return fiveHour;
  return snapshot.windows[0] ?? null;
}

export function getWeeklyAndFiveHourWindows(snapshot: QuotaSnapshot): {
  weekly: QuotaWindow | null;
  fiveHour: QuotaWindow | null;
  fallback: QuotaWindow | null;
} {
  const active = snapshot.windows.filter((w) => w.kind !== 'subscription');
  if (active.length === 0) {
    return { weekly: null, fiveHour: null, fallback: null };
  }

  // If the snapshot has multiple groups (e.g. Google AI Pro: Gemini vs Claude/GPT),
  // prefer the primary window's group (Gemini) so weekly & 5h belong to the same pool.
  const primary = getPrimaryWindow(snapshot);
  const preferredGroup = primary?.group;
  const scoped = preferredGroup
    ? active.filter((w) => w.group === preferredGroup)
    : active;
  const pool = scoped.length > 0 ? scoped : active;

  const weekly = pool.find((w) => w.kind === 'weekly') ?? null;
  const fiveHour = pool.find((w) => w.kind === '5h') ?? null;
  return {
    weekly,
    fiveHour,
    fallback: weekly ?? fiveHour ?? primary ?? pool[0] ?? null,
  };
}

export function getWorkspaceBasename(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  const cleaned = rawPath.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return rawPath;
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

export function getBarColorClass(
  percent: number | null | undefined,
  warningThreshold = 30,
  criticalThreshold = 15,
): string {
  const p = clampPercent(percent);
  if (p === null) return 'bg-zinc-600';
  if (p <= criticalThreshold) return 'bg-rose-500';
  if (p <= warningThreshold) return 'bg-amber-500';
  return 'bg-emerald-500';
}

export function getPercentTextClass(
  percent: number | null | undefined,
  warningThreshold = 30,
  criticalThreshold = 15,
): string {
  const p = clampPercent(percent);
  if (p === null) return 'text-zinc-400';
  if (p <= criticalThreshold) return 'text-rose-400';
  if (p <= warningThreshold) return 'text-amber-400';
  return 'text-emerald-400';
}

export function openExternalUrl(url: string): void {
  if (!url) return;
  if (window.desktopApi?.isElectron) {
    void window.desktopApi.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function formatDueDate(dueDate: string | null): {
  label: string;
  isOverdue: boolean;
  isToday: boolean;
} | null {
  if (!dueDate) return null;
  const parts = dueDate.split('-');
  if (parts.length !== 3) return { label: dueDate, isOverdue: false, isToday: false };
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!year || !month || !day) return { label: dueDate, isOverdue: false, isToday: false };

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(year, month - 1, day).getTime();
  const diffDays = Math.round((targetStart - todayStart) / 86_400_000);

  if (diffDays < 0) {
    return { label: `已逾期 ${Math.abs(diffDays)}天`, isOverdue: true, isToday: false };
  }
  if (diffDays === 0) {
    return { label: '今天截止', isOverdue: false, isToday: true };
  }
  if (diffDays === 1) {
    return { label: '明天截止', isOverdue: false, isToday: false };
  }
  return {
    label: `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`,
    isOverdue: false,
    isToday: false,
  };
}

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getIsoWeekKey(date: Date = new Date()): string {
  const tmp = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNum = tmp.getDay() || 7;
  tmp.setDate(tmp.getDate() + 4 - dayNum);
  const yearStart = new Date(tmp.getFullYear(), 0, 1);
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${tmp.getFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function getPreviousIsoWeekKey(now: Date = new Date()): string {
  const prev = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7);
  return getIsoWeekKey(prev);
}

export function getMonthKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getPreviousMonthKey(now: Date = new Date()): string {
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return getMonthKey(prev);
}

export function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${h}:${min}`;
}

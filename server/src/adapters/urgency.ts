import {
  WEEKLY_DAILY_5H_BUDGET,
  evaluateWeekly5hPace,
  type AppSettings,
  type QuotaWindow,
  type UrgencyTag,
} from '@quota/shared';

export interface UrgencyResult {
  urgency: UrgencyTag;
  urgencyHint?: string;
}

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatOneDecimal(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}

function formatWindowLabel(window: QuotaWindow): string {
  return window.group ? `${window.group} ${window.label}` : window.label;
}

function formatShortDuration(seconds: number): string {
  const safeSec = Math.max(60, Math.round(seconds));
  const totalMinutes = Math.round(safeSec / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
  }
  if (hours > 0 && minutes > 0) {
    return `${hours}h${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${minutes}m`;
}

function secondsUntilReset(resetsAt: string | null, nowMs: number): number | null {
  if (!resetsAt) {
    return null;
  }
  const resetMs = Date.parse(resetsAt);
  if (Number.isNaN(resetMs)) {
    return null;
  }
  return (resetMs - nowMs) / 1000;
}

export function computeUrgency(
  windows: QuotaWindow[],
  settings: AppSettings,
  now: Date = new Date(),
): UrgencyResult {
  if (windows.length === 0) {
    return { urgency: 'unknown' };
  }

  // Ignore subscription / expiry-only windows when evaluating remaining % unless no other window exists
  const nonSubscriptionWindows = windows.filter((w) => w.kind !== 'subscription');
  const activeWindows =
    nonSubscriptionWindows.length > 0 ? nonSubscriptionWindows : windows;

  const percentWindows = activeWindows.filter(
    (w): w is QuotaWindow & { remainingPercent: number } =>
      w.remainingPercent !== null && Number.isFinite(w.remainingPercent),
  );

  // 1. Exhausted check
  const exhausted = percentWindows.find((w) => w.remainingPercent <= 0);
  if (exhausted) {
    return {
      urgency: 'exhausted',
      urgencyHint: '额度已耗尽，等待刷新',
    };
  }

  // 2. Critical check
  const criticalWindows = percentWindows.filter(
    (w) => w.remainingPercent <= settings.criticalThresholdPercent,
  );
  if (criticalWindows.length > 0) {
    criticalWindows.sort((a, b) => a.remainingPercent - b.remainingPercent);
    const lowest = criticalWindows[0]!;
    return {
      urgency: 'critical',
      urgencyHint: `${formatWindowLabel(lowest)} 仅剩 ${formatPercent(lowest.remainingPercent)}%，建议切备用渠道`,
    };
  }

  // 3. Use-soon opportunity check (high remaining % about to reset)
  const nowMs = now.getTime();
  const useSoon5hMaxSec = Math.max(0, settings.useSoonHours5h) * 3600;
  const useSoonWeeklyMaxSec = 24 * 3600;

  interface UseSoonCandidate {
    window: QuotaWindow & { remainingPercent: number };
    deltaSec: number;
    hint: string;
  }

  const useSoonCandidates: UseSoonCandidate[] = [];
  for (const win of percentWindows) {
    const deltaSec = secondsUntilReset(win.resetsAt, nowMs);
    if (deltaSec === null || deltaSec <= 0) {
      continue;
    }

    if (
      win.kind === '5h' &&
      win.remainingPercent >= 40 &&
      deltaSec <= useSoon5hMaxSec
    ) {
      const kindPrefix = win.group ? `${win.group} 5h` : '5h';
      useSoonCandidates.push({
        window: win,
        deltaSec,
        hint: `${kindPrefix} 余量 ${formatPercent(win.remainingPercent)}%，约 ${formatShortDuration(deltaSec)} 后刷新，可优先消耗`,
      });
    } else if (win.kind === 'weekly') {
      const pace = evaluateWeekly5hPace(win, nowMs);
      if (pace !== null) {
        if (pace.isOverflowRisk && pace.available5hUnits !== null) {
          const kindPrefix = win.group ? `${win.group} 周` : '每周';
          useSoonCandidates.push({
            window: win,
            deltaSec,
            hint: `${kindPrefix}剩约 ${formatOneDecimal(pace.remaining5hUnits)} 个 5H，${formatShortDuration(deltaSec)} 后重置（按 ${WEEKLY_DAILY_5H_BUDGET}/天 仅够 ${formatOneDecimal(pace.available5hUnits)} 个），易用不完`,
          });
        }
      } else if (win.remainingPercent >= 30 && deltaSec <= useSoonWeeklyMaxSec) {
        const kindPrefix = win.group ? `${win.group} 每周` : '每周';
        useSoonCandidates.push({
          window: win,
          deltaSec,
          hint: `${kindPrefix} 余量 ${formatPercent(win.remainingPercent)}%，约 ${formatShortDuration(deltaSec)} 后刷新，可优先消耗`,
        });
      }
    }
  }

  if (useSoonCandidates.length > 0) {
    useSoonCandidates.sort((a, b) => {
      if (a.deltaSec !== b.deltaSec) {
        return a.deltaSec - b.deltaSec;
      }
      return b.window.remainingPercent - a.window.remainingPercent;
    });
    const best = useSoonCandidates[0]!;
    return {
      urgency: 'use_soon',
      urgencyHint: best.hint,
    };
  }

  // 4. Caution check
  const cautionWindows = percentWindows.filter(
    (w) => w.remainingPercent <= settings.warningThresholdPercent,
  );
  if (cautionWindows.length > 0) {
    cautionWindows.sort((a, b) => a.remainingPercent - b.remainingPercent);
    const lowest = cautionWindows[0]!;
    return {
      urgency: 'caution',
      urgencyHint: `${formatWindowLabel(lowest)} 剩余 ${formatPercent(lowest.remainingPercent)}%，注意节奏`,
    };
  }

  // 5. Plenty check
  if (percentWindows.length > 0) {
    return {
      urgency: 'plenty',
      urgencyHint: '额度充裕',
    };
  }

  // 6. Fallback
  return { urgency: 'unknown' };
}

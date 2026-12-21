import { useSyncExternalStore } from 'react';

type Listener = () => void;

let currentNowMs = Date.now();
const listeners = new Set<Listener>();
let timerId: number | null = null;

function startTicker() {
  if (timerId !== null) return;
  currentNowMs = Date.now();
  timerId = window.setInterval(() => {
    currentNowMs = Date.now();
    listeners.forEach((listener) => listener());
  }, 1000);
}

function stopTickerIfUnused() {
  if (listeners.size === 0 && timerId !== null) {
    window.clearInterval(timerId);
    timerId = null;
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  startTicker();
  return () => {
    listeners.delete(listener);
    stopTickerIfUnused();
  };
}

function getSnapshot(): number {
  return currentNowMs;
}

/**
 * Shared 1-second ticker across the entire app (single setInterval instance).
 */
export function useLiveNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Formats an ISO target timestamp into a compact CC-Switch style countdown string:
 * e.g. `6d21h`, `4h7m`, `45m12s`, `38s`, `已到期`.
 */
export function formatCountdown(isoTarget: string | null, nowMs: number): string {
  if (!isoTarget) return '';
  const targetMs = Date.parse(isoTarget);
  if (Number.isNaN(targetMs)) return '';

  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return '已到期';

  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3_600);
  const minutes = Math.floor((diffSec % 3_600) / 60);
  const seconds = diffSec % 60;

  if (days > 0) {
    return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return `${hours}h${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

/**
 * Formats an ISO timestamp into concise local absolute time:
 * e.g. `今天 15:42`, `明天 09:15`, `12/24 14:29`.
 */
export function formatResetAbsolute(isoTarget: string | null): string {
  if (!isoTarget) return '--';
  const target = new Date(isoTarget);
  if (Number.isNaN(target.getTime())) return '--';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();
  const diffDays = Math.round((targetStart - todayStart) / 86_400_000);

  const hh = String(target.getHours()).padStart(2, '0');
  const mm = String(target.getMinutes()).padStart(2, '0');

  if (diffDays === 0) return `今天 ${hh}:${mm}`;
  if (diffDays === 1) return `明天 ${hh}:${mm}`;
  if (diffDays === -1) return `昨天 ${hh}:${mm}`;

  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return `${month}/${day} ${hh}:${mm}`;
}

export function useLiveCountdown(isoTarget: string | null): {
  countdown: string;
  absolute: string;
  nowMs: number;
} {
  const nowMs = useLiveNow();
  return {
    countdown: formatCountdown(isoTarget, nowMs),
    absolute: formatResetAbsolute(isoTarget),
    nowMs,
  };
}

import { useEffect, useState } from 'react';
import {
  AppWindow,
  Check,
  Clock,
  Coffee,
  Flame,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import type { PomodoroAlertAction, PomodoroAlertPayload } from '@quota/shared';

interface PomodoroAlertCardProps {
  alert: PomodoroAlertPayload;
  /** True when rendered inside the dedicated frameless Electron center popup window */
  standalone?: boolean;
  /** True when rendered inside the compact 290px mini-mode window */
  compact?: boolean;
  onAction: (action: PomodoroAlertAction) => void;
}

function formatElapsedSince(iso: string, nowMs: number): string {
  const startMs = Date.parse(iso);
  if (!Number.isFinite(startMs)) return '00:00';
  const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PomodoroAlertCard({
  alert,
  standalone = false,
  compact = false,
  onAction,
}: PomodoroAlertCardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [alert.id, alert.completedAt]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onAction('dismiss');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onAction(alert.autoStartedNext ? 'dismiss' : 'start_next');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [alert.autoStartedNext, onAction]);

  const isWorkFinished = alert.finishedMode === 'work';
  const elapsedText = formatElapsedSince(alert.completedAt, nowMs);

  const primaryLabel = alert.autoStartedNext
    ? isWorkFinished
      ? `好的，正在休息 (${alert.nextDurationMinutes}m)`
      : `好的，正在专注 (${alert.nextDurationMinutes}m)`
    : isWorkFinished
      ? `立即开始休息 (${alert.nextDurationMinutes}m)`
      : `立即开始专注 (${alert.nextDurationMinutes}m)`;

  const handlePrimaryClick = () => {
    onAction(alert.autoStartedNext ? 'dismiss' : 'start_next');
  };

  if (compact) {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        className={`relative flex w-full max-w-[264px] flex-col overflow-hidden rounded-xl border bg-[#131722] shadow-2xl ${
          isWorkFinished ? 'border-rose-400/55' : 'border-sky-400/55'
        }`}
      >
        <div
          className={`h-1.5 w-full ${
            isWorkFinished
              ? 'bg-gradient-to-r from-rose-500 via-amber-400 to-rose-500'
              : 'bg-gradient-to-r from-sky-400 via-emerald-400 to-sky-400'
          }`}
        />
        <div className="space-y-2.5 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                  isWorkFinished
                    ? 'border-rose-400/40 bg-rose-500/20 text-rose-300'
                    : 'border-sky-400/40 bg-sky-500/20 text-sky-300'
                }`}
              >
                {isWorkFinished ? (
                  <Coffee className="h-4 w-4" />
                ) : (
                  <Flame className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-bold text-white">
                  {isWorkFinished ? '专注结束，该休息了！' : '休息结束，准备开工！'}
                </div>
                <div className="font-mono-num text-[11px] text-[#98a2b3]">
                  已超时 {elapsedText}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onAction('dismiss')}
              aria-label="关闭提醒"
              className="rounded p-0.5 text-[#8b95a8] hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {alert.todoTitle && (
            <div className="truncate rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[11px] text-[#d4d9e5]">
              {alert.todoTitle}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              autoFocus
              onClick={handlePrimaryClick}
              className={`inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-[12px] font-semibold transition ${
                isWorkFinished
                  ? 'bg-rose-500 text-white hover:bg-rose-400'
                  : 'bg-sky-400 text-[#05131c] hover:bg-sky-300'
              }`}
            >
              {alert.autoStartedNext ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              <span>{primaryLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => onAction('dismiss')}
              className="inline-flex h-7 w-full items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.03] text-[11.5px] text-[#98a2b3] hover:bg-white/[0.07] hover:text-white"
            >
              稍后再说
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      className={`relative flex w-full flex-col overflow-hidden bg-[#11141c] text-[#edf0f7] ${
        standalone
          ? 'h-full border border-white/[0.14]'
          : 'max-w-[500px] rounded-2xl border shadow-[0_24px_80px_rgba(0,0,0,0.75)]'
      } ${
        !standalone && isWorkFinished
          ? 'border-rose-400/50'
          : !standalone
            ? 'border-sky-400/50'
            : isWorkFinished
              ? 'ring-1 ring-inset ring-rose-500/45'
              : 'ring-1 ring-inset ring-sky-400/45'
      }`}
    >
      {/* Top vivid gradient bar */}
      <div
        className={`h-1.5 w-full shrink-0 ${
          isWorkFinished
            ? 'bg-gradient-to-r from-rose-500 via-amber-400 to-rose-500'
            : 'bg-gradient-to-r from-sky-400 via-emerald-400 to-sky-400'
        }`}
      />

      {/* Ambient radial glow */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -top-20 left-1/2 h-48 w-80 -translate-x-1/2 rounded-full blur-3xl ${
          isWorkFinished ? 'bg-rose-500/20' : 'bg-sky-500/20'
        }`}
      />

      {/* Header bar (draggable in standalone Electron alert window) */}
      <div
        className={`relative z-10 flex items-center justify-between border-b border-white/[0.07] px-5 py-3 ${
          standalone ? 'app-drag-region' : ''
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${
              isWorkFinished
                ? 'border-rose-400/40 bg-rose-500/18 text-rose-200'
                : 'border-sky-400/40 bg-sky-500/18 text-sky-200'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            {isWorkFinished ? '工作阶段结束' : '休息阶段结束'}
          </span>
          {alert.isPreview && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-200">
              预览模式
            </span>
          )}
        </div>

        <div className="app-no-drag flex items-center gap-2">
          <span
            title="距离计时结束已经过去的时间"
            className={`font-mono-num inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${
              isWorkFinished
                ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                : 'border-sky-400/35 bg-sky-500/15 text-sky-200'
            }`}
          >
            <Clock className="h-3 w-3" />
            已超时 {elapsedText}
          </span>
          <button
            type="button"
            onClick={() => onAction('dismiss')}
            aria-label="关闭提醒"
            title="关闭提醒 (Esc)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8b95a8] transition hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main visual message */}
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 py-5 text-center">
        <div className="relative mb-3.5">
          <div
            aria-hidden="true"
            className={`absolute -inset-2 rounded-2xl blur-md animate-subtle-pulse ${
              isWorkFinished ? 'bg-rose-500/35' : 'bg-sky-400/35'
            }`}
          />
          <div
            className={`relative flex h-14 w-14 items-center justify-center rounded-2xl border shadow-lg ${
              isWorkFinished
                ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                : 'border-sky-400/50 bg-sky-500/20 text-sky-200'
            }`}
          >
            {isWorkFinished ? (
              <Coffee className="h-7 w-7" />
            ) : (
              <Flame className="h-7 w-7" />
            )}
          </div>
        </div>

        <h2 className="text-[21px] font-bold tracking-tight text-white">
          {isWorkFinished
            ? '专注时间到，起身休息一下！'
            : '休息结束，准备开始下一轮专注！'}
        </h2>

        <p className="mt-1.5 max-w-[400px] text-[13px] leading-relaxed text-[#b8c1d1]">
          {isWorkFinished ? (
            <>
              刚刚完成了{' '}
              <span className="font-mono-num font-semibold text-rose-200">
                {alert.durationMinutes} 分钟
              </span>{' '}
              专注，站起来活动肩颈、喝口水、远眺放松{' '}
              <span className="font-mono-num font-semibold text-amber-200">
                {alert.nextDurationMinutes} 分钟
              </span>
              吧。
            </>
          ) : (
            <>
              <span className="font-mono-num font-semibold text-sky-200">
                {alert.durationMinutes} 分钟
              </span>{' '}
              休息已完成，回到心流状态，开启下一轮{' '}
              <span className="font-mono-num font-semibold text-emerald-200">
                {alert.nextDurationMinutes} 分钟
              </span>{' '}
              专注吧。
            </>
          )}
        </p>

        {/* Bound task chip */}
        {alert.todoTitle && (
          <div className="mt-3.5 flex max-w-full items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-[12px]">
            <span className="shrink-0 text-[#8b95a8]">当前任务</span>
            <span className="truncate font-medium text-[#edf0f7]">
              {alert.todoTitle}
            </span>
            {alert.pomodoroCount !== null && alert.pomodoroCount > 0 && (
              <span className="font-mono-num shrink-0 rounded border border-rose-500/30 bg-rose-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-rose-200">
                累计 {alert.pomodoroCount} 番茄
              </span>
            )}
          </div>
        )}
      </div>

      {/* Action Footer */}
      <div className="app-no-drag relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0c0f15]/90 px-5 py-3.5">
        <div className="flex items-center gap-2">
          {standalone && (
            <button
              type="button"
              onClick={() => onAction('focus_main')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#171b24] px-3 text-[12.5px] font-medium text-[#d4d9e5] transition hover:border-white/[0.25] hover:bg-[#1e2330] hover:text-white"
            >
              <AppWindow className="h-3.5 w-3.5" />
              <span>回到主窗口</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onAction('dismiss')}
            className="inline-flex h-9 items-center rounded-lg border border-white/[0.1] bg-transparent px-3 text-[12.5px] text-[#98a2b3] transition hover:border-white/[0.2] hover:bg-white/[0.05] hover:text-white"
          >
            稍后再说 (Esc)
          </button>
        </div>

        <button
          type="button"
          autoFocus
          onClick={handlePrimaryClick}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold shadow-lg transition ${
            isWorkFinished
              ? 'bg-rose-500 text-white shadow-rose-500/25 hover:bg-rose-400'
              : 'bg-sky-400 text-[#05131c] shadow-sky-400/25 hover:bg-sky-300'
          }`}
        >
          {alert.autoStartedNext ? (
            <Check className="h-4 w-4" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
          <span>{primaryLabel}</span>
        </button>
      </div>
    </div>
  );
}

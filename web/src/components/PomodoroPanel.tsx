import { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  Bell,
  ChevronDown,
  ChevronUp,
  Coffee,
  Flame,
  Minus,
  MonitorUp,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DEFAULT_POMODORO_SETTINGS,
  type PomodoroSettings,
  type PomodoroTodayStats,
  type TodoItem,
} from '@quota/shared';
import type { PomodoroController } from '../hooks/usePomodoro';
import { playPomodoroChime } from '../lib/pomodoroSound';

interface PomodoroPanelProps {
  pomodoro: PomodoroController;
  todos: TodoItem[];
  settings: PomodoroSettings;
  todayStats: PomodoroTodayStats;
  onUpdatePomodoroSettings: (patch: Partial<PomodoroSettings>) => Promise<void>;
}

const WORK_PRESETS = [15, 25, 45, 50];
const BREAK_PRESETS = [5, 10, 15];

function clampInt(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function PomodoroPanel({
  pomodoro,
  todos,
  settings,
  todayStats,
  onUpdatePomodoroSettings,
}: PomodoroPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [workDraft, setWorkDraft] = useState(String(settings.workMinutes));
  const [breakDraft, setBreakDraft] = useState(String(settings.breakMinutes));

  useEffect(() => {
    setWorkDraft(String(settings.workMinutes));
  }, [settings.workMinutes]);

  useEffect(() => {
    setBreakDraft(String(settings.breakMinutes));
  }, [settings.breakMinutes]);

  const activeTodos = useMemo(
    () => todos.filter((t) => t.status !== 'done'),
    [todos],
  );
  const doneSelectedTodo = useMemo(
    () =>
      pomodoro.selectedTodo && pomodoro.selectedTodo.status === 'done'
        ? pomodoro.selectedTodo
        : null,
    [pomodoro.selectedTodo],
  );

  const isWork = pomodoro.mode === 'work';
  const isRunning = pomodoro.phase === 'running';
  const isPaused = pomodoro.phase === 'paused';

  const applyPatch = (patch: Partial<PomodoroSettings>) => {
    void onUpdatePomodoroSettings(patch);
  };

  const commitWorkMinutes = (raw: string | number) => {
    const trimmed = String(raw).trim();
    if (!trimmed) {
      setWorkDraft(String(settings.workMinutes));
      return;
    }
    const parsed = clampInt(Number(trimmed), 1, 180, settings.workMinutes);
    setWorkDraft(String(parsed));
    if (parsed !== settings.workMinutes) {
      applyPatch({ workMinutes: parsed });
    }
  };

  const commitBreakMinutes = (raw: string | number) => {
    const trimmed = String(raw).trim();
    if (!trimmed) {
      setBreakDraft(String(settings.breakMinutes));
      return;
    }
    const parsed = clampInt(Number(trimmed), 1, 60, settings.breakMinutes);
    setBreakDraft(String(parsed));
    if (parsed !== settings.breakMinutes) {
      applyPatch({ breakMinutes: parsed });
    }
  };

  const borderAccentClass = isRunning
    ? isWork
      ? 'border-rose-500/40 bg-[#17161d]'
      : 'border-sky-500/40 bg-[#141a21]'
    : isPaused
      ? 'border-amber-500/35 bg-[#16181f]'
      : 'border-white/[0.09] bg-[#15181f]';

  const phaseBadgeText = isRunning
    ? isWork
      ? '专注中'
      : '休息中'
    : isPaused
      ? '已暂停'
      : isWork
        ? '待开始专注'
        : '待开始休息';

  return (
    <div
      className={`mb-3 overflow-hidden rounded-xl border transition-colors ${borderAccentClass}`}
    >
      {/* Top compact row: Mode switch + Task selector + Today stats + Config/Collapse */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            {isWork ? (
              <Timer
                className={`h-3.5 w-3.5 ${
                  isRunning ? 'text-rose-400' : 'text-rose-400/85'
                }`}
              />
            ) : (
              <Coffee className="h-3.5 w-3.5 text-sky-400" />
            )}
            <span className="text-[12px] font-semibold text-[#edf0f7]">
              番茄钟
            </span>
          </div>

          {/* Mode segmented switch */}
          <div className="inline-flex shrink-0 rounded-md border border-white/[0.08] bg-[#101319] p-0.5 text-[11px]">
            <button
              type="button"
              aria-pressed={isWork}
              onClick={() => pomodoro.switchMode('work')}
              className={`rounded px-2 py-0.5 font-medium transition ${
                isWork
                  ? 'bg-rose-500/20 text-rose-200'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              专注 {settings.workMinutes}m
            </button>
            <button
              type="button"
              aria-pressed={!isWork}
              onClick={() => pomodoro.switchMode('break')}
              className={`rounded px-2 py-0.5 font-medium transition ${
                !isWork
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              休息 {settings.breakMinutes}m
            </button>
          </div>

          {/* Collapsed inline quick readout */}
          {collapsed && (
            <div className="flex items-center gap-1.5">
              <span
                className={`font-mono-num text-[13px] font-semibold ${
                  isRunning
                    ? isWork
                      ? 'text-rose-300'
                      : 'text-sky-300'
                    : 'text-[#edf0f7]'
                }`}
              >
                {pomodoro.formattedTime}
              </span>
              <button
                type="button"
                onClick={pomodoro.toggleStartPause}
                title={isRunning ? '暂停' : '开始'}
                className="inline-flex h-5 w-5 items-center justify-center rounded border border-white/[0.1] bg-[#101319] text-[#d4d9e5] hover:border-white/[0.2] hover:text-white"
              >
                {isRunning ? (
                  <Pause className="h-2.5 w-2.5" />
                ) : (
                  <Play className="h-2.5 w-2.5" />
                )}
              </button>
            </div>
          )}

          {/* Bound task selector */}
          {!collapsed && (
            <select
              value={pomodoro.selectedTodoId ?? ''}
              onChange={(e) => pomodoro.selectTodo(e.target.value || null)}
              aria-label="选择番茄钟关联任务"
              className="h-6 max-w-[230px] min-w-[140px] flex-1 truncate rounded-md border border-white/[0.08] bg-[#101319] px-2 text-[11.5px] text-[#d4d9e5] outline-none transition focus:border-rose-500/45"
            >
              <option value="">自由专注（不绑定任务）</option>
              {activeTodos.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.pomodoroCount > 0 ? ` (${t.pomodoroCount}番茄)` : ''}
                </option>
              ))}
              {doneSelectedTodo && (
                <option value={doneSelectedTodo.id}>
                  [已完成] {doneSelectedTodo.title}
                  {doneSelectedTodo.pomodoroCount > 0
                    ? ` (${doneSelectedTodo.pomodoroCount}番茄)`
                    : ''}
                </option>
              )}
            </select>
          )}
        </div>

        {/* Right: Today stats + Duration customizer toggle + Collapse */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div
            title={`今日已完成 ${todayStats.workCount} 个番茄钟（专注 ${todayStats.workMinutes} 分钟）· 累计 ${todayStats.totalWorkCount} 个（${todayStats.totalWorkMinutes} 分钟）`}
            className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-[#101319] px-2 py-0.5 text-[11px] text-[#98a2b3]"
          >
            <Flame className="h-3 w-3 text-rose-400" />
            <span className="font-mono-num font-semibold text-[#e8ebf2]">
              {todayStats.workCount}
            </span>
            <span className="hidden sm:inline text-[#7c8599]">
              今日 · {todayStats.workMinutes}m
            </span>
          </div>

          {!collapsed && (
            <button
              type="button"
              aria-expanded={showConfig}
              onClick={() => setShowConfig((v) => !v)}
              title="自由调节工作与休息时长及提醒偏好"
              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition ${
                showConfig
                  ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                  : 'border-white/[0.08] bg-[#101319] text-[#98a2b3] hover:border-white/[0.18] hover:text-white'
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span className="hidden sm:inline">调节时长</span>
            </button>
          )}

          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开番茄钟' : '收起番茄钟'}
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? '展开番茄钟' : '收起番茄钟'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-[#101319] text-[#8b95a8] transition hover:border-white/[0.18] hover:text-white"
          >
            {collapsed ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Main countdown & controls */}
      {!collapsed && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-3 py-2.5">
            {/* Left: Clock + current task summary */}
            <div className="flex min-w-0 items-center gap-3">
              <div
                className={`font-mono-num text-[26px] font-bold leading-none tracking-tight ${
                  isRunning
                    ? isWork
                      ? 'text-rose-200'
                      : 'text-sky-200'
                    : isPaused
                      ? 'text-amber-200'
                      : 'text-[#edf0f7]'
                }`}
              >
                {pomodoro.formattedTime}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11.5px]">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isRunning
                        ? isWork
                          ? 'bg-rose-400 animate-subtle-pulse'
                          : 'bg-sky-400 animate-subtle-pulse'
                        : isPaused
                          ? 'bg-amber-400'
                          : 'bg-zinc-500'
                    }`}
                  />
                  <span className="font-medium text-[#c7cddb]">
                    {phaseBadgeText}
                  </span>
                  {pomodoro.selectedTodo && (
                    <span
                      title={`该任务累计完成 ${pomodoro.selectedTodo.pomodoroCount} 个番茄钟（${pomodoro.selectedTodo.pomodoroMinutes} 分钟）`}
                      className="font-mono-num inline-flex items-center gap-0.5 rounded border border-rose-500/25 bg-rose-500/10 px-1.5 py-[0.5px] text-[10.5px] font-medium text-rose-300"
                    >
                      ×{pomodoro.selectedTodo.pomodoroCount} 番茄
                    </span>
                  )}
                </div>

                <div className="mt-0.5 max-w-[260px] truncate text-[11.5px] text-[#7c8599]">
                  {pomodoro.selectedTodo ? (
                    <>
                      当前任务：
                      <span className="text-[#cfd5e2]">
                        {pomodoro.selectedTodo.title}
                      </span>
                    </>
                  ) : (
                    '可从上方或下方任务行点击「番茄」联动开始'
                  )}
                </div>
              </div>
            </div>

            {/* Right: Play/Pause, Reset, Skip */}
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={pomodoro.toggleStartPause}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-semibold transition ${
                  isRunning
                    ? 'border border-amber-400/40 bg-amber-500/18 text-amber-100 hover:bg-amber-500/28'
                    : isWork
                      ? 'bg-rose-500 text-white hover:bg-rose-400'
                      : 'bg-sky-500 text-[#06131c] hover:bg-sky-400'
                }`}
              >
                {isRunning ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>
                      {isPaused ? '继续' : isWork ? '开始专注' : '开始休息'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={pomodoro.reset}
                disabled={pomodoro.phase === 'idle'}
                aria-label="重置当前计时"
                title="重置当前计时"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.09] bg-[#101319] text-[#98a2b3] transition hover:border-white/[0.2] hover:text-white disabled:opacity-35"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={pomodoro.skipPhase}
                title={
                  isWork
                    ? '跳过并切换至休息阶段（不计入完成番茄）'
                    : '跳过休息，切回专注阶段'
                }
                className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[11.5px] text-[#98a2b3] transition hover:border-white/[0.2] hover:text-white"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {isWork ? '去休息' : '去专注'}
                </span>
              </button>
            </div>
          </div>

          {/* Slim progress bar */}
          <div className="h-[3px] w-full bg-white/[0.05]">
            <div
              className={`h-full transition-[width] duration-300 ${
                isWork ? 'bg-rose-500' : 'bg-sky-400'
              }`}
              style={{ width: `${Math.round(pomodoro.progress * 1000) / 10}%` }}
            />
          </div>

          {/* Collapsible Duration & Preferences Drawer */}
          {showConfig && (
            <div className="space-y-2.5 border-t border-white/[0.07] bg-[#101319]/90 px-3 py-2.5 text-[11.5px]">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {/* Work duration */}
                <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#15181f] p-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#d4d9e5]">
                      工作时长（分钟）
                    </span>
                    <span className="font-mono-num text-[10.5px] text-[#6d768a]">
                      1–180m
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        commitWorkMinutes(
                          clampInt(Number(workDraft), 1, 180, settings.workMinutes) - 5,
                        )
                      }
                      aria-label="减少 5 分钟工作时长"
                      title="减少 5 分钟"
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/[0.09] bg-[#101319] text-[#98a2b3] hover:border-white/[0.2] hover:text-white"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={workDraft}
                      onChange={(e) => setWorkDraft(e.target.value)}
                      onBlur={() => commitWorkMinutes(workDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label="工作时长分钟数"
                      className="h-6 w-16 rounded border border-white/[0.1] bg-[#101319] px-2 text-center font-mono-num text-[12px] text-white outline-none focus:border-rose-500/50"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        commitWorkMinutes(
                          clampInt(Number(workDraft), 1, 180, settings.workMinutes) + 5,
                        )
                      }
                      aria-label="增加 5 分钟工作时长"
                      title="增加 5 分钟"
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/[0.09] bg-[#101319] text-[#98a2b3] hover:border-white/[0.2] hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <div className="ml-auto flex items-center gap-1">
                      {WORK_PRESETS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => commitWorkMinutes(m)}
                          className={`rounded px-1.5 py-0.5 font-mono-num text-[10.5px] transition ${
                            settings.workMinutes === m
                              ? 'bg-rose-500/25 text-rose-200'
                              : 'bg-white/[0.04] text-[#8b95a8] hover:bg-white/[0.08] hover:text-white'
                          }`}
                        >
                          {m}m
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Break duration */}
                <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#15181f] p-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#d4d9e5]">
                      休息时长（分钟）
                    </span>
                    <span className="font-mono-num text-[10.5px] text-[#6d768a]">
                      1–60m
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        commitBreakMinutes(
                          clampInt(Number(breakDraft), 1, 60, settings.breakMinutes) - 1,
                        )
                      }
                      aria-label="减少 1 分钟休息时长"
                      title="减少 1 分钟"
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/[0.09] bg-[#101319] text-[#98a2b3] hover:border-white/[0.2] hover:text-white"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={breakDraft}
                      onChange={(e) => setBreakDraft(e.target.value)}
                      onBlur={() => commitBreakMinutes(breakDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label="休息时长分钟数"
                      className="h-6 w-16 rounded border border-white/[0.1] bg-[#101319] px-2 text-center font-mono-num text-[12px] text-white outline-none focus:border-sky-500/50"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        commitBreakMinutes(
                          clampInt(Number(breakDraft), 1, 60, settings.breakMinutes) + 1,
                        )
                      }
                      aria-label="增加 1 分钟休息时长"
                      title="增加 1 分钟"
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/[0.09] bg-[#101319] text-[#98a2b3] hover:border-white/[0.2] hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <div className="ml-auto flex items-center gap-1">
                      {BREAK_PRESETS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => commitBreakMinutes(m)}
                          className={`rounded px-1.5 py-0.5 font-mono-num text-[10.5px] transition ${
                            settings.breakMinutes === m
                              ? 'bg-sky-500/25 text-sky-200'
                              : 'bg-white/[0.04] text-[#8b95a8] hover:bg-white/[0.08] hover:text-white'
                          }`}
                        >
                          {m}m
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Quick toggles + reset defaults */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-3 text-[#b5bece]">
                  <div className="inline-flex items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={settings.soundEnabled}
                        onChange={(e) =>
                          applyPatch({ soundEnabled: e.target.checked })
                        }
                        className="h-3.5 w-3.5 accent-rose-500"
                      />
                      {settings.soundEnabled ? (
                        <Volume2 className="h-3 w-3 text-rose-300" />
                      ) : (
                        <VolumeX className="h-3 w-3 text-[#6d768a]" />
                      )}
                      <span>提示音</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => playPomodoroChime('work_done')}
                      title="试听工作结束提示音"
                      className="rounded border border-white/[0.08] bg-[#15181f] px-1.5 py-0.5 text-[10.5px] text-[#98a2b3] transition hover:border-rose-500/40 hover:text-rose-200"
                    >
                      试听工作
                    </button>
                    <button
                      type="button"
                      onClick={() => playPomodoroChime('break_done')}
                      title="试听休息结束提示音"
                      className="rounded border border-white/[0.08] bg-[#15181f] px-1.5 py-0.5 text-[10.5px] text-[#98a2b3] transition hover:border-sky-500/40 hover:text-sky-200"
                    >
                      试听休息
                    </button>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={settings.strongAlertPopup !== false}
                      onChange={(e) =>
                        void applyPatch({ strongAlertPopup: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    <MonitorUp className="h-3 w-3 text-rose-300" />
                    <span>屏幕中央弹窗</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={settings.bringToFront !== false}
                      onChange={(e) =>
                        void applyPatch({ bringToFront: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    <AppWindow className="h-3 w-3 text-sky-300" />
                    <span>强制拉回窗口</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={settings.desktopNotify}
                      onChange={(e) =>
                        void applyPatch({ desktopNotify: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    <Bell className="h-3 w-3 text-[#8b95a8]" />
                    <span>桌面通知</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={settings.autoStartBreak}
                      onChange={(e) =>
                        void applyPatch({ autoStartBreak: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    <span>自动开始休息</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={settings.autoStartWork}
                      onChange={(e) =>
                        void applyPatch({ autoStartWork: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    <span>休息后自动专注</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {pomodoro.phase !== 'idle' && (
                    <span className="text-[10.5px] text-[#7c8599]">
                      新时长将于下轮生效
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => pomodoro.previewAlert('work')}
                    title="预览工作结束的屏幕中央强提醒弹窗"
                    className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10.5px] text-rose-200 transition hover:bg-rose-500/20"
                  >
                    预览工作结束
                  </button>
                  <button
                    type="button"
                    onClick={() => pomodoro.previewAlert('break')}
                    title="预览休息结束的屏幕中央强提醒弹窗"
                    className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10.5px] text-sky-200 transition hover:bg-sky-500/20"
                  >
                    预览休息结束
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void applyPatch({
                        workMinutes: DEFAULT_POMODORO_SETTINGS.workMinutes,
                        breakMinutes: DEFAULT_POMODORO_SETTINGS.breakMinutes,
                      })
                    }
                    className="rounded border border-white/[0.08] bg-[#15181f] px-2 py-0.5 text-[11px] text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                  >
                    恢复 25/5
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

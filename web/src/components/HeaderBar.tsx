import {
  Activity,
  FileText,
  Headphones,
  LayoutDashboard,
  ListTodo,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Timer,
} from 'lucide-react';
import type { MusicLink } from '@quota/shared';
import type { StreamConnectionState } from '../api/client';
import type { PomodoroController } from '../hooks/usePomodoro';
import { formatRelativeSync } from '../lib/format';
import { useLiveNow } from '../hooks/useLiveCountdown';

interface HeaderBarProps {
  streamState: StreamConnectionState;
  serverTime: string;
  refreshingAll: boolean;
  alwaysOnTop: boolean;
  miniMode: boolean;
  isElectron: boolean;
  activeTab: 'monitor' | 'summaries' | 'music';
  pendingSummaryCount: number;
  activeTodoCount: number;
  activeMusicLink: MusicLink | null;
  pomodoro: PomodoroController;
  onSelectTab: (tab: 'monitor' | 'summaries' | 'music') => void;
  onStopMusic: () => void;
  onRefreshAll: () => void;
  onOpenProviders: () => void;
  onOpenSettings: () => void;
  onToggleAlwaysOnTop: () => void;
  onToggleMiniMode: () => void;
  onHideToTray: () => void;
}

export function HeaderBar({
  streamState,
  serverTime,
  refreshingAll,
  alwaysOnTop,
  miniMode,
  isElectron,
  activeTab,
  pendingSummaryCount,
  activeTodoCount,
  activeMusicLink,
  pomodoro,
  onSelectTab,
  onStopMusic,
  onRefreshAll,
  onOpenProviders,
  onOpenSettings,
  onToggleAlwaysOnTop,
  onToggleMiniMode,
  onHideToTray,
}: HeaderBarProps) {
  const nowMs = useLiveNow();

  const statusMeta =
    streamState === 'connected'
      ? {
          dot: 'bg-emerald-400',
          label: '实时',
          title: `SSE 已连接 · 同步于 ${formatRelativeSync(serverTime || null, nowMs)}`,
        }
      : streamState === 'reconnecting'
        ? {
            dot: 'bg-amber-400 animate-subtle-pulse',
            label: '重连中',
            title: '正在尝试重新连接实时推送流',
          }
        : {
            dot: 'bg-zinc-500 animate-subtle-pulse',
            label: '连接中',
            title: '正在连接服务',
          };

  // Ultra-slim header bar for Mini Mode (floating task list)
  if (miniMode) {
    return (
      <header className="sticky top-0 z-30 flex h-8 shrink-0 items-center justify-between gap-1.5 border-b border-white/[0.08] bg-[#0d0f13]/95 px-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ListTodo className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="truncate text-[11.5px] font-semibold tracking-tight text-[#edf0f7]">
            任务清单
          </span>
          <span className="font-mono-num rounded bg-white/[0.06] px-1 py-[0.5px] text-[10px] text-[#98a2b3]">
            {activeTodoCount}
          </span>

          {pomodoro.phase !== 'idle' && (
            <div
              className={`ml-0.5 flex items-center gap-1 rounded border px-1.5 py-[1px] text-[10.5px] ${
                pomodoro.phase === 'paused'
                  ? 'border-amber-500/35 bg-amber-500/12 text-amber-200'
                  : pomodoro.mode === 'work'
                    ? 'border-rose-500/35 bg-rose-500/12 text-rose-200'
                    : 'border-sky-500/35 bg-sky-500/12 text-sky-200'
              }`}
            >
              <Timer
                className={`h-2.5 w-2.5 shrink-0 ${
                  pomodoro.phase === 'running' ? 'animate-subtle-pulse' : ''
                }`}
              />
              <span className="font-mono-num font-semibold">
                {pomodoro.formattedTime}
              </span>
              <button
                type="button"
                onClick={pomodoro.toggleStartPause}
                aria-label={
                  pomodoro.phase === 'running' ? '暂停番茄钟' : '继续番茄钟'
                }
                title={pomodoro.phase === 'running' ? '暂停番茄钟' : '继续番茄钟'}
                className="rounded p-0.5 opacity-80 hover:bg-white/[0.1] hover:opacity-100"
              >
                {pomodoro.phase === 'running' ? (
                  <Pause className="h-2.5 w-2.5" />
                ) : (
                  <Play className="h-2.5 w-2.5 fill-current" />
                )}
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleMiniMode}
            title="恢复完整视图"
            aria-label="恢复完整视图"
            className="inline-flex h-5.5 items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/14 px-1.5 text-[10.5px] font-medium text-emerald-300 transition hover:bg-emerald-500/24"
          >
            <PanelLeftOpen className="h-3 w-3" />
            <span>展开</span>
          </button>

          {isElectron && (
            <>
              <button
                type="button"
                onClick={onToggleAlwaysOnTop}
                title={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
                aria-label={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
                className={`inline-flex h-5.5 w-5.5 items-center justify-center rounded border transition ${
                  alwaysOnTop
                    ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                    : 'border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:text-white'
                }`}
              >
                {alwaysOnTop ? (
                  <Pin className="h-3 w-3" />
                ) : (
                  <PinOff className="h-3 w-3" />
                )}
              </button>

              <button
                type="button"
                onClick={onHideToTray}
                title="最小化到系统托盘"
                aria-label="最小化到系统托盘"
                className="inline-flex h-5.5 w-5.5 items-center justify-center rounded border border-white/[0.08] bg-[#15181f] text-[#98a2b3] transition hover:border-white/[0.18] hover:text-white"
              >
                <Minimize2 className="h-3 w-3" />
              </button>
            </>
          )}
        </div>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0d0f13]/92 px-3.5 backdrop-blur-md">
      {/* Left: Brand + Live status */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
          <Activity className="h-4 w-4" strokeWidth={2.2} />
        </div>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-[#edf0f7]">
            QuotaPulse
          </span>
          {!miniMode && (
            <span className="hidden text-[11px] text-[#667085] sm:inline">
              AI 额度监控 &amp; 任务调度
            </span>
          )}
        </div>

        <div
          title={statusMeta.title}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 text-[11.5px] text-[#98a2b3]"
        >
          <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} />
          <span>{statusMeta.label}</span>
          {!miniMode && serverTime && (
            <span className="hidden font-mono-num text-[#667085] lg:inline">
              · {formatRelativeSync(serverTime, nowMs)}
            </span>
          )}
        </div>

        {/* Center-left: Compact Segmented Tab Toggle (full mode only) */}
        {!miniMode && (
          <nav
            aria-label="主视图切换"
            className="ml-1 inline-flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-[#15181f] p-0.5 text-[12px]"
          >
            <button
              type="button"
              onClick={() => onSelectTab('monitor')}
              className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 font-medium transition ${
                activeTab === 'monitor'
                  ? 'bg-[#222735] text-[#edf0f7]'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              <span>监控与任务</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectTab('summaries')}
              className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 font-medium transition ${
                activeTab === 'summaries'
                  ? 'bg-[#222735] text-[#edf0f7]'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>工作总结</span>
              {pendingSummaryCount > 0 && (
                <span className="font-mono-num inline-flex h-4 min-w-[16px] items-center justify-center rounded-full border border-amber-400/40 bg-amber-500/20 px-1 text-[10.5px] font-semibold leading-none text-amber-300">
                  {pendingSummaryCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onSelectTab('music')}
              className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 font-medium transition ${
                activeTab === 'music'
                  ? 'bg-[#222735] text-[#edf0f7]'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              <Headphones className="h-3.5 w-3.5" />
              <span>背景播放</span>
              {activeMusicLink && (
                <span
                  title={`背景播放中：${activeMusicLink.title}`}
                  className="h-1.5 w-1.5 rounded-full bg-sky-400"
                />
              )}
            </button>
          </nav>
        )}
      </div>

      {/* Right: Actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        {pomodoro.phase !== 'idle' && (
          <div
            className={`flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] ${
              pomodoro.phase === 'paused'
                ? 'border-amber-500/35 bg-amber-500/12 text-amber-200'
                : pomodoro.mode === 'work'
                  ? 'border-rose-500/35 bg-rose-500/12 text-rose-200'
                  : 'border-sky-500/35 bg-sky-500/12 text-sky-200'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (!miniMode && activeTab !== 'monitor') {
                  onSelectTab('monitor');
                }
              }}
              title={
                pomodoro.selectedTodo
                  ? `${pomodoro.mode === 'work' ? '专注任务' : '休息中'}：${pomodoro.selectedTodo.title}`
                  : pomodoro.mode === 'work'
                    ? '自由专注中'
                    : '休息中'
              }
              className="flex items-center gap-1.5 hover:text-white"
            >
              <Timer
                className={`h-3 w-3 shrink-0 ${
                  pomodoro.phase === 'running' ? 'animate-subtle-pulse' : ''
                }`}
              />
              <span className="font-mono-num font-semibold">
                {pomodoro.formattedTime}
              </span>
              {!miniMode && pomodoro.selectedTodo && (
                <span className="hidden max-w-[110px] truncate text-[11px] opacity-85 xl:inline">
                  · {pomodoro.selectedTodo.title}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={pomodoro.toggleStartPause}
              aria-label={pomodoro.phase === 'running' ? '暂停番茄钟' : '继续番茄钟'}
              title={pomodoro.phase === 'running' ? '暂停番茄钟' : '继续番茄钟'}
              className="rounded p-0.5 opacity-80 hover:bg-white/[0.1] hover:opacity-100"
            >
              {pomodoro.phase === 'running' ? (
                <Pause className="h-2.5 w-2.5" />
              ) : (
                <Play className="h-2.5 w-2.5 fill-current" />
              )}
            </button>
          </div>
        )}
        {!miniMode && activeMusicLink && activeTab !== 'music' && (
          <div className="flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11.5px] text-sky-200">
            <button
              type="button"
              onClick={() => onSelectTab('music')}
              title={`点击返回背景播放页：${activeMusicLink.title}`}
              className="flex max-w-[120px] items-center gap-1 truncate hover:text-white"
            >
              <Headphones className="h-3 w-3 shrink-0 text-sky-400" />
              <span className="truncate">{activeMusicLink.title}</span>
            </button>
            <button
              type="button"
              onClick={onStopMusic}
              title="停止背景播放"
              className="rounded p-0.5 text-sky-300/80 hover:bg-sky-500/20 hover:text-white"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={onRefreshAll}
          disabled={refreshingAll}
          title="刷新全部平台额度 (Ctrl+R)"
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#15181f] px-2.5 text-[12px] font-medium text-[#d4d9e5] transition hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin text-emerald-400' : ''}`} />
          {!miniMode && <span>刷新</span>}
        </button>

        {!miniMode && (
          <button
            type="button"
            onClick={onOpenProviders}
            title="管理或接入更多订阅 / 中转站"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#15181f] px-2.5 text-[12px] font-medium text-[#d4d9e5] transition hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white"
          >
            <Plus className="h-3.5 w-3.5 text-emerald-400" />
            <span className="hidden sm:inline">接入平台</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title="系统设置"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] transition hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <div className="mx-0.5 h-4 w-px bg-white/[0.08]" />

        {/* Mini mode toggle (works in both Electron & web preview) */}
        <button
          type="button"
          onClick={onToggleMiniMode}
          title={miniMode ? '恢复完整双栏视图' : '切换迷你置顶模式（极简悬浮任务清单）'}
          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition ${
            miniMode
              ? 'border-emerald-500/35 bg-emerald-500/14 text-emerald-300'
              : 'border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white'
          }`}
        >
          {miniMode ? (
            <PanelLeftOpen className="h-3.5 w-3.5" />
          ) : (
            <PanelLeftClose className="h-3.5 w-3.5" />
          )}
          <span className="hidden md:inline">{miniMode ? '展开' : '迷你'}</span>
        </button>

        {isElectron && (
          <>
            <button
              type="button"
              onClick={onToggleAlwaysOnTop}
              title={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition ${
                alwaysOnTop
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                  : 'border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white'
              }`}
            >
              {alwaysOnTop ? (
                <Pin className="h-3.5 w-3.5" />
              ) : (
                <PinOff className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onHideToTray}
              title="最小化到系统托盘"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] transition hover:border-white/[0.18] hover:bg-[#1b1f29] hover:text-white"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </header>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Loader2, Sparkles, X } from 'lucide-react';
import { useDashboard } from './hooks/useDashboard';
import { usePomodoro } from './hooks/usePomodoro';
import { HeaderBar } from './components/HeaderBar';
import { MiniTodoView } from './components/MiniTodoView';
import { QuotaBoard } from './components/QuotaBoard';
import { TodoPanel } from './components/TodoPanel';
import { SummaryView, type SummaryFocusTarget } from './components/SummaryView';
import { MusicView } from './components/MusicView';
import { PomodoroAlertCard } from './components/PomodoroAlertCard';
import { ProviderModal } from './components/ProviderModal';
import { SettingsModal } from './components/SettingsModal';
import type { MusicLink, PomodoroSettings } from '@quota/shared';

export function App() {
  const {
    dashboard,
    loading,
    loadError,
    streamState,
    refreshingAll,
    refreshingProviders,
    customProviders,
    generatingSummary,
    toasts,
    dismissToast,
    pushToast,
    fetchDashboard,
    fetchCustomProviders,
    refreshAll,
    refreshProvider,
    createTodo,
    updateTodo,
    cycleTodoStatus,
    openInVscode,
    openPathInExplorer,
    addWorkLog,
    deleteWorkLog,
    dismissPendingSummary,
    dismissAllPendingSummaries,
    generateSummaryQuick,
    deleteTodo,
    recordPomodoroSession,
    updateSettings,
    saveCustomProvider,
    deleteCustomProvider,
    testCustomProvider,
  } = useDashboard();

  const isElectron = Boolean(window.desktopApi?.isElectron);

  const [activeTab, setActiveTab] = useState<'monitor' | 'summaries' | 'music'>(
    'monitor',
  );
  const [activeMusicLink, setActiveMusicLink] = useState<MusicLink | null>(null);
  const [summaryFocusTarget, setSummaryFocusTarget] =
    useState<SummaryFocusTarget | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [miniMode, setMiniMode] = useState(false);
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

  const activeTodoCount = useMemo(
    () => dashboard.todos.filter((t) => t.status !== 'done').length,
    [dashboard.todos],
  );

  // Sync Electron desktop state on mount & subscribe to tray/main-process changes
  useEffect(() => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron) return;
    void bridge.getAlwaysOnTop().then(setAlwaysOnTop).catch(() => {});
    void bridge.getMiniMode().then(setMiniMode).catch(() => {});
    const unsubMini = bridge.onMiniModeChanged?.(setMiniMode);
    const unsubPin = bridge.onAlwaysOnTopChanged?.(setAlwaysOnTop);
    const unsubNav = bridge.onNavigateTab?.((tab) => {
      setActiveTab(tab);
    });
    return () => {
      unsubMini?.();
      unsubPin?.();
      unsubNav?.();
    };
  }, []);

  const handleAutoStartTodoForPomodoro = useCallback(
    async (todoId: string) => {
      await updateTodo(todoId, { status: 'in_progress' });
    },
    [updateTodo],
  );

  const handleUpdatePomodoroSettings = useCallback(
    async (patch: Partial<PomodoroSettings>) => {
      await updateSettings(
        { pomodoro: patch as PomodoroSettings },
        { silent: true },
      );
    },
    [updateSettings],
  );

  const pomodoro = usePomodoro({
    todos: dashboard.todos,
    settings: dashboard.settings.pomodoro,
    onRecordSession: recordPomodoroSession,
    onAutoStartTodo: handleAutoStartTodoForPomodoro,
    onToast: pushToast,
  });

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron) return;
    const next = !alwaysOnTop;
    try {
      const result = await bridge.setAlwaysOnTop(next);
      setAlwaysOnTop(result);
    } catch {
      // ignore
    }
  }, [alwaysOnTop]);

  const handleToggleMiniMode = useCallback(async () => {
    const next = !miniMode;
    const bridge = window.desktopApi;
    if (bridge?.isElectron) {
      try {
        const result = await bridge.setMiniMode(next);
        setMiniMode(result);
        return;
      } catch {
        // fall through to local toggle
      }
    }
    setMiniMode(next);
  }, [miniMode]);

  const handleHideToTray = useCallback(() => {
    const bridge = window.desktopApi;
    if (bridge?.isElectron) {
      void bridge.hideToTray();
    }
  }, []);

  const firstPendingSummary = dashboard.pendingSummaries[0] ?? null;

  const handleQuickGenerateFirstPending = useCallback(async () => {
    if (!firstPendingSummary) return;
    const summary = await generateSummaryQuick({
      periodType: firstPendingSummary.periodType,
      periodKey: firstPendingSummary.periodKey,
    });
    if (summary) {
      setActiveTab('summaries');
      setSummaryFocusTarget({
        periodType: summary.periodType,
        summaryId: summary.id,
        nonce: Date.now(),
      });
    }
  }, [firstPendingSummary, generateSummaryQuick]);

  // Global keyboard shortcuts: Ctrl+R / F5 refresh quotas, Esc closes modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (providerModalOpen) setProviderModalOpen(false);
        if (settingsModalOpen) setSettingsModalOpen(false);
        return;
      }
      if (
        e.key === 'F5' ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')
      ) {
        e.preventDefault();
        void refreshAll();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [providerModalOpen, refreshAll, settingsModalOpen]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0d0f13] text-[#e8ebf2]">
      <HeaderBar
        streamState={streamState}
        serverTime={dashboard.serverTime}
        refreshingAll={refreshingAll}
        alwaysOnTop={alwaysOnTop}
        miniMode={miniMode}
        isElectron={isElectron}
        activeTab={activeTab}
        pendingSummaryCount={dashboard.pendingSummaries.length}
        activeTodoCount={activeTodoCount}
        activeMusicLink={activeMusicLink}
        pomodoro={pomodoro}
        onSelectTab={setActiveTab}
        onStopMusic={() => setActiveMusicLink(null)}
        onRefreshAll={() => void refreshAll()}
        onOpenProviders={() => setProviderModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
        onToggleMiniMode={() => void handleToggleMiniMode()}
        onHideToTray={handleHideToTray}
      />

      {/* Missed-Summary Reminder Banner (full mode only) */}
      {!miniMode && firstPendingSummary && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/[0.08] px-3.5 py-1.5 text-[12px] text-amber-200">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">
              检测到待补总结：
              <strong className="font-semibold text-amber-100">
                {firstPendingSummary.label}
              </strong>
              {!firstPendingSummary.label.includes(firstPendingSummary.periodKey) && (
                <span className="ml-1 font-mono-num text-amber-300/90">
                  ({firstPendingSummary.periodKey})
                </span>
              )}
              {dashboard.pendingSummaries.length > 1 && (
                <span> 等 {dashboard.pendingSummaries.length} 项</span>
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={generatingSummary}
              onClick={() => void handleQuickGenerateFirstPending()}
              className="inline-flex h-6 items-center gap-1 rounded border border-amber-400/45 bg-amber-500/20 px-2 text-[11.5px] font-medium text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-60"
            >
              {generatingSummary ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>{generatingSummary ? '生成中…' : '立即补生成'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('summaries');
                setSummaryFocusTarget({
                  periodType: firstPendingSummary.periodType,
                  nonce: Date.now(),
                });
              }}
              className="inline-flex h-6 items-center rounded border border-amber-400/25 bg-white/[0.03] px-2 text-[11.5px] text-amber-200 transition hover:bg-white/[0.08]"
            >
              查看全部
            </button>
            <button
              type="button"
              onClick={() =>
                void dismissPendingSummary(
                  firstPendingSummary.periodType,
                  firstPendingSummary.periodKey,
                )
              }
              title="跳过当前这一期，后续不再提示"
              className="inline-flex h-6 items-center rounded border border-amber-400/25 bg-white/[0.03] px-2 text-[11.5px] text-amber-200/90 transition hover:bg-white/[0.08] hover:text-amber-100"
            >
              不总结
            </button>
            {dashboard.pendingSummaries.length > 1 && (
              <button
                type="button"
                onClick={() => void dismissAllPendingSummaries()}
                title="跳过当前全部待补总结，后续不再提示"
                className="inline-flex h-6 items-center rounded px-1.5 text-[11.5px] text-amber-300/80 transition hover:bg-white/[0.06] hover:text-amber-100"
              >
                全部不总结
              </button>
            )}
          </div>
        </div>
      )}

      {/* Load error banner when backend is unreachable */}
      {loadError && dashboard.snapshots.length === 0 && (
        <div className="mx-3.5 mt-3 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>无法连接本地服务：{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchDashboard(false)}
            className="rounded border border-rose-400/35 bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium hover:bg-rose-500/30"
          >
            重新连接
          </button>
        </div>
      )}

      {/* Main Content Workspace */}
      {miniMode ? (
        <MiniTodoView
          todos={dashboard.todos}
          pomodoro={pomodoro}
          onCreateTodo={createTodo}
          onCycleTodoStatus={(todo) => void cycleTodoStatus(todo)}
          onOpenInVscode={(dirPath) => void openInVscode(dirPath)}
        />
      ) : activeTab === 'summaries' ? (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SummaryView
            pendingSummaries={dashboard.pendingSummaries}
            focusTarget={summaryFocusTarget}
            onOpenPathInExplorer={(p) => void openPathInExplorer(p)}
            onOpenInVscode={(p) => void openInVscode(p)}
            onDismissPending={dismissPendingSummary}
            onNotify={pushToast}
            onDashboardRefresh={() => void fetchDashboard(true)}
          />
        </main>
      ) : activeTab === 'music' ? null : (
        <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(420px,46%)_1fr]">
          <QuotaBoard
            snapshots={dashboard.snapshots}
            settings={dashboard.settings}
            loading={loading}
            refreshingProviders={refreshingProviders}
            onRefreshProvider={(id) => void refreshProvider(id)}
            onOpenProviders={() => setProviderModalOpen(true)}
          />

          <TodoPanel
            todos={dashboard.todos}
            recentWorkLogs={dashboard.recentWorkLogs}
            settings={dashboard.settings}
            pomodoro={pomodoro}
            pomodoroToday={dashboard.pomodoroToday}
            onUpdatePomodoroSettings={handleUpdatePomodoroSettings}
            onCreateTodo={createTodo}
            onUpdateTodo={updateTodo}
            onCycleTodoStatus={(todo) => void cycleTodoStatus(todo)}
            onOpenInVscode={(dirPath) => void openInVscode(dirPath)}
            onDeleteTodo={(id) => void deleteTodo(id)}
            onAddWorkLog={addWorkLog}
            onDeleteWorkLog={deleteWorkLog}
          />
        </main>
      )}

      {/* Keep MusicView mounted while playing (even in mini mode!) so background audio persists */}
      {(activeTab === 'music' || activeMusicLink !== null) && (
        <MusicView
          visible={
            !miniMode &&
            activeTab === 'music' &&
            !providerModalOpen &&
            !settingsModalOpen &&
            !(pomodoro.showInAppAlert && Boolean(pomodoro.activeAlert))
          }
          isElectron={isElectron}
          activeLink={activeMusicLink}
          onActiveLinkChange={setActiveMusicLink}
          onToast={pushToast}
        />
      )}

      {/* Modals */}
      {pomodoro.showInAppAlert && pomodoro.activeAlert && (
        <div
          className={`fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm ${
            miniMode ? 'p-2' : 'p-4'
          }`}
        >
          <PomodoroAlertCard
            alert={pomodoro.activeAlert}
            compact={miniMode}
            onAction={pomodoro.handleAlertAction}
          />
        </div>
      )}

      <ProviderModal
        open={providerModalOpen}
        providers={customProviders}
        onClose={() => setProviderModalOpen(false)}
        onRefreshList={fetchCustomProviders}
        onSave={saveCustomProvider}
        onDelete={deleteCustomProvider}
        onTest={testCustomProvider}
      />

      <SettingsModal
        open={settingsModalOpen}
        settings={dashboard.settings}
        snapshots={dashboard.snapshots}
        isElectron={isElectron}
        onClose={() => setSettingsModalOpen(false)}
        onSave={updateSettings}
      />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed right-3.5 bottom-3.5 z-50 flex flex-col gap-1.5">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] shadow-xl backdrop-blur-md ${
                toast.kind === 'error'
                  ? 'border-rose-500/35 bg-[#1b1216]/95 text-rose-200'
                  : toast.kind === 'success'
                    ? 'border-emerald-500/35 bg-[#111c17]/95 text-emerald-200'
                    : 'border-white/[0.12] bg-[#15181f]/95 text-[#e8ebf2]'
              }`}
            >
              {toast.kind === 'error' ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              ) : toast.kind === 'success' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <Info className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              )}
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="ml-1 rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;

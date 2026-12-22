import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_POMODORO_SETTINGS,
  DEFAULT_SUMMARY_SETTINGS,
  type AppSettings,
  type CreatePomodoroSessionInput,
  type CreateTodoInput,
  type CreateWorkLogInput,
  type CustomProviderInput,
  type CustomProviderPublic,
  type DashboardPayload,
  type GenerateSummaryInput,
  type PomodoroTodayStats,
  type QuotaSnapshot,
  type SummaryPeriodType,
  type TodoItem,
  type TodoStatus,
  type UpdateTodoInput,
  type WorkLogEntry,
  type WorkSummaryRecord,
} from '@quota/shared';
import {
  api,
  subscribeDashboardStream,
  type StreamConnectionState,
} from '../api/client';

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
}

const EMPTY_POMODORO_TODAY: PomodoroTodayStats = {
  date: '',
  workCount: 0,
  workMinutes: 0,
  breakCount: 0,
  totalWorkCount: 0,
  totalWorkMinutes: 0,
};

const EMPTY_DASHBOARD: DashboardPayload = {
  snapshots: [],
  todos: [],
  recommendations: {},
  channelLoads: [],
  modelCatalog: [],
  pendingSummaries: [],
  recentWorkLogs: [],
  pomodoroToday: EMPTY_POMODORO_TODAY,
  settings: DEFAULT_APP_SETTINGS,
  serverTime: '',
};

function normalizeDashboard(payload: DashboardPayload): DashboardPayload {
  return {
    ...payload,
    pendingSummaries: payload.pendingSummaries ?? [],
    recentWorkLogs: payload.recentWorkLogs ?? [],
    pomodoroToday: payload.pomodoroToday ?? EMPTY_POMODORO_TODAY,
    settings: {
      ...DEFAULT_APP_SETTINGS,
      ...payload.settings,
      summary: {
        ...DEFAULT_SUMMARY_SETTINGS,
        ...(payload.settings?.summary ?? {}),
        sshMountMappings:
          payload.settings?.summary?.sshMountMappings ??
          DEFAULT_SUMMARY_SETTINGS.sshMountMappings,
      },
      pomodoro: {
        ...DEFAULT_POMODORO_SETTINGS,
        ...(payload.settings?.pomodoro ?? {}),
      },
    },
  };
}

export function useDashboard() {
  const [dashboard, setDashboard] = useState<DashboardPayload>(EMPTY_DASHBOARD);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<StreamConnectionState>('connecting');
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshingProviders, setRefreshingProviders] = useState<Record<string, boolean>>({});
  const [customProviders, setCustomProviders] = useState<CustomProviderPublic[]>([]);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, kind: ToastItem['kind'] = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      const timer = window.setTimeout(() => {
        dismissToast(id);
      }, 3200);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  const fetchDashboard = useCallback(async (silent = false) => {
    try {
      const payload = await api.getDashboard();
      setDashboard(normalizeDashboard(payload));
      setLoadError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载仪表盘失败';
      setLoadError(message);
      if (!silent) pushToast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  const fetchCustomProviders = useCallback(async () => {
    try {
      const { providers } = await api.listProviders();
      setCustomProviders(providers);
      return providers;
    } catch (err) {
      const message = err instanceof Error ? err.message : '读取自定义平台失败';
      pushToast(message, 'error');
      return [];
    }
  }, [pushToast]);

  useEffect(() => {
    void fetchDashboard(true);
    const unsubscribe = subscribeDashboardStream({
      onDashboard: (payload) => {
        setDashboard(normalizeDashboard(payload));
        setLoading(false);
        setLoadError(null);
      },
      onStateChange: (state) => {
        setStreamState(state);
      },
    });

    return () => {
      unsubscribe();
      toastTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      toastTimersRef.current.clear();
    };
  }, [fetchDashboard]);

  const refreshAll = useCallback(async () => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    try {
      const res = await api.refreshAllQuotas();
      setDashboard((prev) => ({
        ...prev,
        snapshots: res.snapshots,
        serverTime: res.serverTime,
      }));
      // Fetch full dashboard so recommendations reflect new quotas immediately
      void fetchDashboard(true);
      pushToast('已刷新全部平台额度', 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : '刷新额度失败';
      pushToast(message, 'error');
    } finally {
      setRefreshingAll(false);
    }
  }, [fetchDashboard, pushToast, refreshingAll]);

  const refreshProvider = useCallback(
    async (providerId: string) => {
      if (refreshingProviders[providerId]) return;
      setRefreshingProviders((prev) => ({ ...prev, [providerId]: true }));
      try {
        const snapshot = await api.refreshProviderQuota(providerId);
        setDashboard((prev) => ({
          ...prev,
          snapshots: prev.snapshots.map((item) =>
            item.providerId === providerId ? snapshot : item,
          ),
        }));
        void fetchDashboard(true);
        if (snapshot.status === 'error' && snapshot.error) {
          pushToast(`${snapshot.name}: ${snapshot.error}`, 'error');
        } else {
          pushToast(`已更新 ${snapshot.name} 额度`, 'success');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : '刷新单个平台失败';
        pushToast(message, 'error');
      } finally {
        setRefreshingProviders((prev) => {
          const next = { ...prev };
          delete next[providerId];
          return next;
        });
      }
    },
    [fetchDashboard, pushToast, refreshingProviders],
  );

  const createTodo = useCallback(
    async (input: CreateTodoInput): Promise<TodoItem | null> => {
      const tempId = `temp-${Date.now()}`;
      const nowIso = new Date().toISOString();
      const optimistic: TodoItem = {
        id: tempId,
        title: input.title,
        notes: input.notes ?? '',
        status: 'todo',
        priority: input.priority ?? 'p2',
        costTier: input.costTier ?? 'medium',
        category: input.category ?? 'fullstack',
        assignedProviderId: input.assignedProviderId ?? null,
        preferredModel: input.preferredModel ?? null,
        workspacePath: input.workspacePath ?? null,
        dueDate: input.dueDate ?? null,
        sortOrder: 0,
        pomodoroCount: 0,
        pomodoroMinutes: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      };

      setDashboard((prev) => ({
        ...prev,
        todos: [optimistic, ...prev.todos],
      }));

      try {
        const { todo } = await api.createTodo(input);
        setDashboard((prev) => ({
          ...prev,
          todos: prev.todos.map((item) => (item.id === tempId ? todo : item)),
        }));
        void fetchDashboard(true);
        return todo;
      } catch (err) {
        setDashboard((prev) => ({
          ...prev,
          todos: prev.todos.filter((item) => item.id !== tempId),
        }));
        const message = err instanceof Error ? err.message : '创建任务失败';
        pushToast(message, 'error');
        return null;
      }
    },
    [fetchDashboard, pushToast],
  );

  const updateTodo = useCallback(
    async (id: string, patch: UpdateTodoInput): Promise<TodoItem | null> => {
      let previousTodos: TodoItem[] | null = null;
      setDashboard((prev) => {
        previousTodos = prev.todos;
        return {
          ...prev,
          todos: prev.todos.map((item) =>
            item.id === id
              ? {
                  ...item,
                  ...patch,
                  completedAt:
                    patch.status === 'done'
                      ? new Date().toISOString()
                      : patch.status
                        ? null
                        : item.completedAt,
                }
              : item,
          ),
        };
      });

      try {
        const { todo } = await api.updateTodo(id, patch);
        setDashboard((prev) => ({
          ...prev,
          todos: prev.todos.map((item) => (item.id === id ? todo : item)),
        }));
        void fetchDashboard(true);
        return todo;
      } catch (err) {
        if (previousTodos) {
          const rollback = previousTodos;
          setDashboard((prev) => ({ ...prev, todos: rollback }));
        }
        const message = err instanceof Error ? err.message : '更新任务失败';
        pushToast(message, 'error');
        return null;
      }
    },
    [fetchDashboard, pushToast],
  );

  const cycleTodoStatus = useCallback(
    async (todo: TodoItem) => {
      const nextStatus: TodoStatus =
        todo.status === 'todo'
          ? 'in_progress'
          : todo.status === 'in_progress'
            ? 'done'
            : 'todo';
      await updateTodo(todo.id, { status: nextStatus });
    },
    [updateTodo],
  );

  const adoptRecommendation = useCallback(
    async (
      todoId: string,
      modelId: string,
      modelName: string,
      providerId: string,
    ) => {
      const updated = await updateTodo(todoId, {
        preferredModel: modelId,
        assignedProviderId: providerId,
      });
      if (updated) {
        pushToast(`已选用模型 ${modelName}`, 'success');
      }
    },
    [pushToast, updateTodo],
  );

  const openInVscode = useCallback(
    async (dirPath: string) => {
      try {
        const res = window.desktopApi?.isElectron
          ? await window.desktopApi.openInVscode(dirPath)
          : await api.openInVscode(dirPath);
        if (res.ok) {
          pushToast('已在 VS Code 中打开工作目录', 'success');
        } else {
          pushToast(res.error ?? '打开 VS Code 失败', 'error');
        }
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : '打开 VS Code 失败',
          'error',
        );
      }
    },
    [pushToast],
  );

  const openPathInExplorer = useCallback(
    async (targetPath: string) => {
      if (!targetPath) return;
      try {
        const res =
          window.desktopApi?.isElectron && window.desktopApi.openPathInExplorer
            ? await window.desktopApi.openPathInExplorer(targetPath)
            : await api.openPathInExplorer(targetPath);
        if (!res.ok) {
          pushToast(res.error ?? '打开路径失败', 'error');
        }
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : '打开路径失败',
          'error',
        );
      }
    },
    [pushToast],
  );

  const addWorkLog = useCallback(
    async (input: CreateWorkLogInput): Promise<WorkLogEntry | null> => {
      const trimmed = input.content.trim();
      if (!trimmed) return null;
      try {
        const { log } = await api.createWorkLog({
          ...input,
          content: trimmed,
        });
        setDashboard((prev) => ({
          ...prev,
          recentWorkLogs: [log, ...prev.recentWorkLogs.filter((l) => l.id !== log.id)],
        }));
        void fetchDashboard(true);
        pushToast('已记录进展', 'success');
        return log;
      } catch (err) {
        const message = err instanceof Error ? err.message : '保存进展记录失败';
        pushToast(message, 'error');
        return null;
      }
    },
    [fetchDashboard, pushToast],
  );

  const deleteWorkLog = useCallback(
    async (id: string): Promise<boolean> => {
      let previousLogs: WorkLogEntry[] | null = null;
      setDashboard((prev) => {
        previousLogs = prev.recentWorkLogs;
        return {
          ...prev,
          recentWorkLogs: prev.recentWorkLogs.filter((item) => item.id !== id),
        };
      });
      try {
        await api.deleteWorkLog(id);
        void fetchDashboard(true);
        return true;
      } catch (err) {
        if (previousLogs) {
          const rollback = previousLogs;
          setDashboard((prev) => ({ ...prev, recentWorkLogs: rollback }));
        }
        const message = err instanceof Error ? err.message : '删除进展记录失败';
        pushToast(message, 'error');
        return false;
      }
    },
    [fetchDashboard, pushToast],
  );

  const dismissPendingSummary = useCallback(
    async (periodType: SummaryPeriodType, periodKey: string) => {
      try {
        const res = await api.dismissPendingSummary(periodType, periodKey);
        setDashboard((prev) => ({
          ...prev,
          pendingSummaries:
            res.pending ??
            prev.pendingSummaries.filter(
              (p) => !(p.periodType === periodType && p.periodKey === periodKey),
            ),
        }));
        pushToast('已跳过该期总结，不再提示', 'info');
      } catch (err) {
        const message = err instanceof Error ? err.message : '跳过总结失败';
        pushToast(message, 'error');
      }
    },
    [pushToast],
  );

  const dismissAllPendingSummaries = useCallback(async () => {
    try {
      const res = await api.dismissAllPendingSummaries();
      setDashboard((prev) => ({
        ...prev,
        pendingSummaries: res.pending ?? [],
      }));
      pushToast('已跳过当前全部待补总结，不再提示', 'info');
    } catch (err) {
      const message = err instanceof Error ? err.message : '跳过总结失败';
      pushToast(message, 'error');
    }
  }, [pushToast]);

  const generateSummaryQuick = useCallback(
    async (input: GenerateSummaryInput): Promise<WorkSummaryRecord | null> => {
      if (generatingSummary) return null;
      setGeneratingSummary(true);
      try {
        const { summary } = await api.generateSummary(input);
        void fetchDashboard(true);
        pushToast(`已生成：${summary.title}`, 'success');
        return summary;
      } catch (err) {
        const message = err instanceof Error ? err.message : '生成工作总结失败';
        pushToast(message, 'error');
        return null;
      } finally {
        setGeneratingSummary(false);
      }
    },
    [fetchDashboard, generatingSummary, pushToast],
  );

  const deleteTodo = useCallback(
    async (id: string) => {
      let previousTodos: TodoItem[] | null = null;
      setDashboard((prev) => {
        previousTodos = prev.todos;
        return {
          ...prev,
          todos: prev.todos.filter((item) => item.id !== id),
        };
      });

      try {
        await api.deleteTodo(id);
        void fetchDashboard(true);
      } catch (err) {
        if (previousTodos) {
          const rollback = previousTodos;
          setDashboard((prev) => ({ ...prev, todos: rollback }));
        }
        const message = err instanceof Error ? err.message : '删除任务失败';
        pushToast(message, 'error');
      }
    },
    [fetchDashboard, pushToast],
  );

  const recordPomodoroSession = useCallback(
    async (input: CreatePomodoroSessionInput): Promise<boolean> => {
      try {
        const res = await api.recordPomodoroSession(input);
        setDashboard((prev) => ({
          ...prev,
          pomodoroToday: res.today,
          todos: res.todo
            ? prev.todos.map((item) =>
                item.id === res.todo!.id ? res.todo! : item,
              )
            : prev.todos,
        }));
        void fetchDashboard(true);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : '保存番茄钟记录失败';
        pushToast(message, 'error');
        return false;
      }
    },
    [fetchDashboard, pushToast],
  );

  const updateSettings = useCallback(
    async (
      patch: Partial<AppSettings>,
      options?: { silent?: boolean },
    ): Promise<AppSettings | null> => {
      let previousSettings: AppSettings | null = null;
      setDashboard((prev) => {
        previousSettings = prev.settings;
        return {
          ...prev,
          settings: {
            ...prev.settings,
            ...patch,
            summary: patch.summary
              ? { ...prev.settings.summary, ...patch.summary }
              : prev.settings.summary,
            pomodoro: patch.pomodoro
              ? { ...prev.settings.pomodoro, ...patch.pomodoro }
              : prev.settings.pomodoro,
          },
        };
      });
      try {
        const updated = await api.updateSettings(patch);
        setDashboard((prev) => ({ ...prev, settings: updated }));
        void fetchDashboard(true);
        if (!options?.silent) {
          pushToast('设置已保存', 'success');
        }
        return updated;
      } catch (err) {
        if (previousSettings) {
          const rollback = previousSettings;
          setDashboard((prev) => ({ ...prev, settings: rollback }));
        }
        const message = err instanceof Error ? err.message : '保存设置失败';
        pushToast(message, 'error');
        return null;
      }
    },
    [fetchDashboard, pushToast],
  );

  const saveCustomProvider = useCallback(
    async (
      input: CustomProviderInput,
      existingId?: string,
    ): Promise<CustomProviderPublic | null> => {
      try {
        const res = existingId
          ? await api.updateProvider(existingId, input)
          : await api.createProvider(input);
        await fetchCustomProviders();
        void fetchDashboard(true);
        pushToast(existingId ? '平台配置已更新' : '已接入新平台', 'success');
        return res.provider;
      } catch (err) {
        const message = err instanceof Error ? err.message : '保存平台失败';
        pushToast(message, 'error');
        return null;
      }
    },
    [fetchCustomProviders, fetchDashboard, pushToast],
  );

  const deleteCustomProvider = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await api.deleteProvider(id);
        await fetchCustomProviders();
        void fetchDashboard(true);
        pushToast('已删除自定义平台', 'success');
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : '删除平台失败';
        pushToast(message, 'error');
        return false;
      }
    },
    [fetchCustomProviders, fetchDashboard, pushToast],
  );

  const testCustomProvider = useCallback(
    async (
      id: string,
    ): Promise<{ ok: boolean; snapshot?: QuotaSnapshot; error?: string }> => {
      try {
        const result = await api.testProvider(id);
        if (result.ok) {
          pushToast('连接测试成功', 'success');
          void fetchDashboard(true);
        } else {
          pushToast(result.error ?? '连接测试失败', 'error');
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : '连接测试失败';
        pushToast(message, 'error');
        return { ok: false, error: message };
      }
    },
    [fetchDashboard, pushToast],
  );

  return {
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
    adoptRecommendation,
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
  };
}

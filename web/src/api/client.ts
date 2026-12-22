import type {
  AppSettings,
  CreateMusicLinkInput,
  CreatePomodoroSessionInput,
  CreateTodoInput,
  CreateWorkLogInput,
  CustomProviderInput,
  CustomProviderPublic,
  DashboardPayload,
  GenerateSummaryInput,
  MusicLink,
  PendingSummaryPrompt,
  PomodoroSession,
  PomodoroTodayStats,
  QuotaSnapshot,
  SummaryPeriodType,
  TodoItem,
  UpdateMusicLinkInput,
  UpdateTodoInput,
  WorkLogEntry,
  WorkSummaryRecord,
} from '@quota/shared';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(url, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });

  if (!response.ok) {
    let message = `请求失败 (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: string; message?: string };
      if (payload.error) message = payload.error;
      else if (payload.message) message = payload.message;
    } catch {
      const text = await response.text().catch(() => '');
      if (text) message = text.slice(0, 200);
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export const api = {
  getDashboard(): Promise<DashboardPayload> {
    return requestJson<DashboardPayload>('/api/dashboard');
  },

  refreshAllQuotas(): Promise<{ snapshots: QuotaSnapshot[]; serverTime: string }> {
    return requestJson<{ snapshots: QuotaSnapshot[]; serverTime: string }>(
      '/api/quotas/refresh',
      { method: 'POST' },
    );
  },

  refreshProviderQuota(providerId: string): Promise<QuotaSnapshot> {
    return requestJson<QuotaSnapshot>(
      `/api/quotas/${encodeURIComponent(providerId)}/refresh`,
      { method: 'POST' },
    );
  },

  createTodo(input: CreateTodoInput): Promise<{ todo: TodoItem }> {
    return requestJson<{ todo: TodoItem }>('/api/todos', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateTodo(id: string, input: UpdateTodoInput): Promise<{ todo: TodoItem }> {
    return requestJson<{ todo: TodoItem }>(`/api/todos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  deleteTodo(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/todos/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listProviders(): Promise<{ providers: CustomProviderPublic[] }> {
    return requestJson<{ providers: CustomProviderPublic[] }>('/api/providers');
  },

  createProvider(
    input: CustomProviderInput,
  ): Promise<{ provider: CustomProviderPublic }> {
    return requestJson<{ provider: CustomProviderPublic }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateProvider(
    id: string,
    input: CustomProviderInput,
  ): Promise<{ provider: CustomProviderPublic }> {
    return requestJson<{ provider: CustomProviderPublic }>(
      `/api/providers/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
    );
  },

  deleteProvider(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  testProvider(
    id: string,
  ): Promise<{ ok: boolean; snapshot?: QuotaSnapshot; error?: string }> {
    return requestJson<{ ok: boolean; snapshot?: QuotaSnapshot; error?: string }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    );
  },

  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return requestJson<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  openInVscode(dirPath: string): Promise<{ ok: boolean; error?: string }> {
    return requestJson<{ ok: boolean; error?: string }>('/api/system/open-vscode', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath }),
    });
  },

  openPathInExplorer(targetPath: string): Promise<{ ok: boolean; error?: string }> {
    return requestJson<{ ok: boolean; error?: string }>('/api/system/open-path', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    });
  },

  listWorkLogs(params?: {
    todoId?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<{ logs: WorkLogEntry[] }> {
    const query = new URLSearchParams();
    if (params?.todoId) query.set('todoId', params.todoId);
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    const qs = query.toString();
    return requestJson<{ logs: WorkLogEntry[] }>(`/api/worklogs${qs ? `?${qs}` : ''}`);
  },

  createWorkLog(input: CreateWorkLogInput): Promise<{ log: WorkLogEntry }> {
    return requestJson<{ log: WorkLogEntry }>('/api/worklogs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteWorkLog(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/worklogs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listSummaries(periodType?: SummaryPeriodType): Promise<{
    summaries: WorkSummaryRecord[];
    pending: PendingSummaryPrompt[];
    outputDirResolved: string;
  }> {
    const qs = periodType ? `?periodType=${encodeURIComponent(periodType)}` : '';
    return requestJson<{
      summaries: WorkSummaryRecord[];
      pending: PendingSummaryPrompt[];
      outputDirResolved: string;
    }>(`/api/summaries${qs}`);
  },

  generateSummary(
    input: GenerateSummaryInput,
  ): Promise<{ summary: WorkSummaryRecord }> {
    return requestJson<{ summary: WorkSummaryRecord }>('/api/summaries/generate', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateSummary(
    id: string,
    input: { markdown: string; title?: string },
  ): Promise<{ summary: WorkSummaryRecord }> {
    return requestJson<{ summary: WorkSummaryRecord }>(
      `/api/summaries/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
  },

  deleteSummary(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/summaries/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  dismissPendingSummary(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): Promise<{ ok: boolean; pending: PendingSummaryPrompt[] }> {
    return requestJson<{ ok: boolean; pending: PendingSummaryPrompt[] }>(
      '/api/summaries/pending/dismiss',
      {
        method: 'POST',
        body: JSON.stringify({ periodType, periodKey }),
      },
    );
  },

  dismissAllPendingSummaries(): Promise<{
    ok: boolean;
    pending: PendingSummaryPrompt[];
  }> {
    return requestJson<{ ok: boolean; pending: PendingSummaryPrompt[] }>(
      '/api/summaries/pending/dismiss',
      {
        method: 'POST',
        body: JSON.stringify({ all: true }),
      },
    );
  },

  listMusicLinks(): Promise<{ links: MusicLink[] }> {
    return requestJson<{ links: MusicLink[] }>('/api/music');
  },

  createMusicLink(input: CreateMusicLinkInput): Promise<{ link: MusicLink }> {
    return requestJson<{ link: MusicLink }>('/api/music', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateMusicLink(
    id: string,
    input: UpdateMusicLinkInput,
  ): Promise<{ link: MusicLink }> {
    return requestJson<{ link: MusicLink }>(
      `/api/music/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
  },

  markMusicPlayed(id: string): Promise<{ link: MusicLink }> {
    return requestJson<{ link: MusicLink }>(
      `/api/music/${encodeURIComponent(id)}/play`,
      { method: 'POST' },
    );
  },

  deleteMusicLink(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/music/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },

  getPomodoroStats(): Promise<{
    today: PomodoroTodayStats;
    recentSessions: PomodoroSession[];
  }> {
    return requestJson<{
      today: PomodoroTodayStats;
      recentSessions: PomodoroSession[];
    }>('/api/pomodoro/stats');
  },

  listPomodoroSessions(params?: {
    todoId?: string;
    date?: string;
    limit?: number;
  }): Promise<{ sessions: PomodoroSession[] }> {
    const query = new URLSearchParams();
    if (params?.todoId) query.set('todoId', params.todoId);
    if (params?.date) query.set('date', params.date);
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    return requestJson<{ sessions: PomodoroSession[] }>(
      `/api/pomodoro/sessions${qs ? `?${qs}` : ''}`,
    );
  },

  recordPomodoroSession(input: CreatePomodoroSessionInput): Promise<{
    session: PomodoroSession;
    todo: TodoItem | null;
    today: PomodoroTodayStats;
  }> {
    return requestJson<{
      session: PomodoroSession;
      todo: TodoItem | null;
      today: PomodoroTodayStats;
    }>('/api/pomodoro/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deletePomodoroSession(id: string): Promise<{
    ok: boolean;
    todo: TodoItem | null;
    today: PomodoroTodayStats;
  }> {
    return requestJson<{
      ok: boolean;
      todo: TodoItem | null;
      today: PomodoroTodayStats;
    }>(`/api/pomodoro/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};

export type StreamConnectionState = 'connecting' | 'connected' | 'reconnecting';

export function subscribeDashboardStream(handlers: {
  onDashboard: (payload: DashboardPayload) => void;
  onStateChange?: (state: StreamConnectionState) => void;
}): () => void {
  let closed = false;
  let source: EventSource | null = null;
  let retryTimer: number | null = null;
  let retryAttempt = 0;

  const connect = () => {
    if (closed) return;
    handlers.onStateChange?.(retryAttempt === 0 ? 'connecting' : 'reconnecting');

    source = new EventSource('/api/stream');

    source.onopen = () => {
      retryAttempt = 0;
      handlers.onStateChange?.('connected');
    };

    const handleDashboardEvent = (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as DashboardPayload;
        handlers.onStateChange?.('connected');
        handlers.onDashboard(parsed);
      } catch {
        // Ignore malformed payloads
      }
    };

    source.addEventListener('dashboard', handleDashboardEvent as EventListener);
    source.onmessage = handleDashboardEvent;

    source.onerror = () => {
      if (closed) return;
      source?.close();
      source = null;
      handlers.onStateChange?.('reconnecting');
      const delayMs = Math.min(15_000, 1_500 * Math.pow(1.6, retryAttempt));
      retryAttempt += 1;
      retryTimer = window.setTimeout(connect, delayMs);
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    source?.close();
    source = null;
  };
}

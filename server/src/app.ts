import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import type {
  AppSettings,
  CreateMusicLinkInput,
  CreatePomodoroSessionInput,
  CreateTodoInput,
  CreateWorkLogInput,
  CustomProviderInput,
  DashboardPayload,
  GenerateSummaryInput,
  SummaryPeriodType,
  UpdateMusicLinkInput,
  UpdateTodoInput,
} from '@quota/shared';
import { AppDatabase } from './db/database.js';
import { MusicStore } from './services/musicStore.js';
import { PomodoroStore } from './services/pomodoroStore.js';
import { ProviderStore } from './services/providerStore.js';
import { QuotaPoller } from './services/poller.js';
import { buildRecommendations, MODEL_CATALOG } from './services/recommender.js';
import { SummaryScheduler } from './services/summaryScheduler.js';
import { SummaryService } from './services/summaryService.js';
import { computeChannelLoads, TodoStore } from './services/todoStore.js';
import { openDirectoryInVscode } from './services/vscodeLauncher.js';
import { WorkLogStore } from './services/workLogStore.js';

export interface ServerOptions {
  dbPath?: string;
  staticDir?: string;
  appBaseDir?: string;
  autoStartPoller?: boolean;
}

export interface RunningAppContext {
  app: FastifyInstance;
  database: AppDatabase;
  todoStore: TodoStore;
  pomodoroStore: PomodoroStore;
  workLogStore: WorkLogStore;
  musicStore: MusicStore;
  providerStore: ProviderStore;
  poller: QuotaPoller;
  summaryService: SummaryService;
  summaryScheduler: SummaryScheduler;
  getDashboardPayload: () => DashboardPayload;
  closeAll: () => Promise<void>;
}

export async function createAppServer(
  options: ServerOptions = {},
): Promise<RunningAppContext> {
  const dbPath =
    options.dbPath ?? path.resolve(process.cwd(), 'data', 'app.db');
  const appBaseDir =
    options.appBaseDir ??
    (dbPath === ':memory:'
      ? process.cwd()
      : path.resolve(path.dirname(dbPath), '..'));
  const database = new AppDatabase(dbPath);
  const todoStore = new TodoStore(database);
  const pomodoroStore = new PomodoroStore(database, todoStore);
  const workLogStore = new WorkLogStore(database);
  const musicStore = new MusicStore(database);
  const providerStore = new ProviderStore(database);
  const poller = new QuotaPoller(database, providerStore);
  const summaryService = new SummaryService(
    database,
    todoStore,
    workLogStore,
    providerStore,
    () => poller.getSnapshots(),
    appBaseDir,
  );
  const summaryScheduler = new SummaryScheduler(
    database,
    summaryService,
    providerStore,
  );

  const app = Fastify({ logger: false });
  await app.register(cors, {
    origin: [
      /^http:\/\/127\.0\.0\.1(:\d+)?$/,
      /^http:\/\/localhost(:\d+)?$/,
    ],
  });

  // Guard local API against DNS rebinding and cross-origin mutating requests
  app.addHook('onRequest', async (request, reply) => {
    const hostHeader = (request.headers.host ?? '').toLowerCase();
    const isLocalHost =
      hostHeader === '' ||
      /^127\.0\.0\.1(:\d+)?$/.test(hostHeader) ||
      /^localhost(:\d+)?$/.test(hostHeader);
    if (!isLocalHost) {
      reply.code(403).send({ error: 'Forbidden host' });
      return reply;
    }

    if (
      request.url.startsWith('/api/') &&
      request.method !== 'GET' &&
      request.method !== 'HEAD' &&
      request.method !== 'OPTIONS'
    ) {
      const origin = request.headers.origin;
      if (
        origin &&
        !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)
      ) {
        reply.code(403).send({ error: 'Forbidden origin' });
        return reply;
      }
    }
  });

  const sseClients = new Set<ServerResponse>();

  const getDashboardPayload = (): DashboardPayload => {
    const snapshots = poller.getSnapshots();
    const todos = todoStore.list();
    const settings = providerStore.getSettings();
    const recommendations = buildRecommendations(
      todos,
      snapshots,
      new Date(),
      settings,
    );
    const channelLoads = computeChannelLoads(todos, snapshots);
    return {
      snapshots,
      todos,
      recommendations,
      channelLoads,
      modelCatalog: MODEL_CATALOG,
      pendingSummaries: summaryScheduler.getPendingSummaries(),
      recentWorkLogs: workLogStore.listWorkLogs({ limit: 40 }),
      pomodoroToday: pomodoroStore.getTodayStats(),
      settings,
      serverTime: new Date().toISOString(),
    };
  };

  const writeSseChunk = (res: ServerResponse, chunk: string): void => {
    if (res.writableEnded || res.destroyed) {
      sseClients.delete(res);
      return;
    }
    try {
      const ok = res.write(chunk);
      if (!ok) {
        sseClients.delete(res);
        res.destroy();
      }
    } catch {
      sseClients.delete(res);
    }
  };

  const broadcastDashboard = (): void => {
    if (sseClients.size === 0) return;
    const data = JSON.stringify(getDashboardPayload());
    const chunk = `event: dashboard\ndata: ${data}\n\n`;
    for (const res of Array.from(sseClients)) {
      writeSseChunk(res, chunk);
    }
  };

  const unsubPoller = poller.subscribe(() => {
    broadcastDashboard();
  });

  const unsubScheduler = summaryScheduler.subscribe((event) => {
    broadcastDashboard();
    if (
      sseClients.size > 0 &&
      (event.type === 'generated' || event.type === 'missed_reminder')
    ) {
      const chunk = `event: summary_event\ndata: ${JSON.stringify(event)}\n\n`;
      for (const res of Array.from(sseClients)) {
        writeSseChunk(res, chunk);
      }
    }
  });

  const keepaliveTimer = setInterval(() => {
    if (sseClients.size === 0) return;
    const chunk = `event: ping\ndata: ${Date.now()}\n\n`;
    for (const res of Array.from(sseClients)) {
      writeSseChunk(res, chunk);
    }
  }, 25_000);
  keepaliveTimer.unref?.();

  // Health
  app.get('/api/health', async () => ({
    ok: true,
    serverTime: new Date().toISOString(),
  }));

  // Unified dashboard payload
  app.get('/api/dashboard', async () => getDashboardPayload());

  // SSE stream
  app.get('/api/stream', (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: dashboard\ndata: ${JSON.stringify(getDashboardPayload())}\n\n`);
    sseClients.add(res);
    const cleanup = () => {
      sseClients.delete(res);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    request.raw.on('close', cleanup);
  });

  // Quotas
  app.get('/api/quotas', async () => ({
    snapshots: poller.getSnapshots(),
    serverTime: new Date().toISOString(),
  }));

  app.post('/api/quotas/refresh', async () => {
    const snapshots = await poller.refreshAll();
    return { snapshots, serverTime: new Date().toISOString() };
  });

  app.post<{ Params: { providerId: string } }>(
    '/api/quotas/:providerId/refresh',
    async (request, reply) => {
      try {
        const snapshot = await poller.refreshOne(request.params.providerId);
        return snapshot;
      } catch (err) {
        reply.code(404);
        return { error: err instanceof Error ? err.message : '平台不存在' };
      }
    },
  );

  // Todos
  app.get('/api/todos', async () => {
    const snapshots = poller.getSnapshots();
    const todos = todoStore.list();
    const settings = providerStore.getSettings();
    return {
      todos,
      recommendations: buildRecommendations(todos, snapshots, new Date(), settings),
      channelLoads: computeChannelLoads(todos, snapshots),
    };
  });

  app.post<{ Body: CreateTodoInput }>('/api/todos', async (request, reply) => {
    try {
      const todo = todoStore.create(request.body);
      workLogStore.recordTodoEvent(todo.id, todo.title, 'created', {
        category: todo.category,
        costTier: todo.costTier,
      });
      broadcastDashboard();
      reply.code(201);
      return { todo };
    } catch (err) {
      reply.code(400);
      return { error: err instanceof Error ? err.message : '创建任务失败' };
    }
  });

  app.patch<{ Params: { id: string }; Body: UpdateTodoInput }>(
    '/api/todos/:id',
    async (request, reply) => {
      try {
        const before = todoStore.getById(request.params.id);
        const todo = todoStore.update(request.params.id, request.body);
        if (!todo) {
          reply.code(404);
          return { error: '任务不存在' };
        }
        if (before && before.status !== todo.status) {
          const eventType =
            todo.status === 'done'
              ? 'completed'
              : todo.status === 'in_progress'
                ? 'started'
                : 'reopened';
          workLogStore.recordTodoEvent(todo.id, todo.title, eventType);
        } else if (before && before.preferredModel !== todo.preferredModel && todo.preferredModel) {
          workLogStore.recordTodoEvent(todo.id, todo.title, 'model_assigned', {
            model: todo.preferredModel,
          });
        }
        broadcastDashboard();
        return { todo };
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : '更新任务失败' };
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/todos/:id',
    async (request, reply) => {
      const ok = todoStore.delete(request.params.id);
      if (!ok) {
        reply.code(404);
        return { error: '任务不存在' };
      }
      broadcastDashboard();
      return { ok: true };
    },
  );

  // Extensible Custom Providers
  app.get('/api/providers', async () => ({
    providers: providerStore.listPublic(),
  }));

  app.post<{ Body: CustomProviderInput }>(
    '/api/providers',
    async (request, reply) => {
      try {
        const provider = providerStore.create(request.body);
        poller.reloadAdapters();
        if (provider.enabled) {
          void poller.refreshOne(provider.id).catch(() => {});
        }
        broadcastDashboard();
        reply.code(201);
        return { provider };
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : '添加平台失败' };
      }
    },
  );

  app.put<{ Params: { id: string }; Body: CustomProviderInput }>(
    '/api/providers/:id',
    async (request, reply) => {
      try {
        const provider = providerStore.update(request.params.id, request.body);
        if (!provider) {
          reply.code(404);
          return { error: '自定义平台不存在' };
        }
        poller.reloadAdapters();
        if (provider.enabled) {
          void poller.refreshOne(provider.id).catch(() => {});
        }
        broadcastDashboard();
        return { provider };
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : '更新平台失败' };
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/providers/:id',
    async (request, reply) => {
      const ok = providerStore.delete(request.params.id);
      if (!ok) {
        reply.code(404);
        return { error: '自定义平台不存在' };
      }
      poller.reloadAdapters();
      broadcastDashboard();
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/providers/:id/test',
    async (request, reply) => {
      try {
        const snapshot = await poller.testCustomProvider(request.params.id);
        return {
          ok: snapshot.status === 'ok',
          snapshot,
          error: snapshot.error ?? undefined,
        };
      } catch (err) {
        reply.code(400);
        return {
          ok: false,
          error: err instanceof Error ? err.message : '连接测试失败',
        };
      }
    },
  );

  // Open workspace directory in local VS Code (fallback for browser / non-IPC clients)
  app.post<{ Body: { path?: string; todoId?: string; todoTitle?: string } }>(
    '/api/system/open-vscode',
    async (request, reply) => {
      const dirPath = request.body?.path ?? '';
      const result = openDirectoryInVscode(dirPath);
      if (result.ok) {
        workLogStore.recordTodoEvent(
          request.body?.todoId ?? null,
          request.body?.todoTitle ?? path.basename(dirPath),
          'opened_vscode',
          { path: dirPath },
        );
      } else {
        reply.code(400);
      }
      return result;
    },
  );

  app.post<{ Body: { path?: string } }>(
    '/api/system/open-path',
    async (request, reply) => {
      const raw = (request.body?.path ?? '').trim();
      if (!raw || /[\0\r\n]/.test(raw)) {
        reply.code(400);
        return { ok: false, error: '路径无效' };
      }
      const resolved = path.resolve(raw);
      if (!existsSync(resolved)) {
        reply.code(400);
        return { ok: false, error: `路径不存在：${resolved}` };
      }
      if (process.platform === 'win32') {
        execFile('explorer.exe', [resolved], { windowsHide: true }, () => {});
      }
      return { ok: true };
    },
  );

  // Work Logs (inline progress notes)
  app.get<{
    Querystring: { todoId?: string; startDate?: string; endDate?: string; limit?: string };
  }>('/api/worklogs', async (request) => {
    const logs = workLogStore.listWorkLogs({
      todoId: request.query.todoId,
      startDate: request.query.startDate,
      endDate: request.query.endDate,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
    });
    return { logs };
  });

  app.post<{ Body: CreateWorkLogInput }>('/api/worklogs', async (request, reply) => {
    try {
      const log = workLogStore.createWorkLog(request.body);
      broadcastDashboard();
      reply.code(201);
      return { log };
    } catch (err) {
      reply.code(400);
      return { error: err instanceof Error ? err.message : '添加进展笔记失败' };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/worklogs/:id', async (request, reply) => {
    const ok = workLogStore.deleteWorkLog(request.params.id);
    if (!ok) {
      reply.code(404);
      return { error: '进展笔记不存在' };
    }
    broadcastDashboard();
    return { ok: true };
  });

  // Work Summaries (Daily / Weekly / Monthly via DeepSeek V4.1 Flash)
  app.get<{ Querystring: { periodType?: SummaryPeriodType } }>(
    '/api/summaries',
    async (request) => {
      const pt = request.query.periodType;
      const validPt =
        pt === 'daily' || pt === 'weekly' || pt === 'monthly' ? pt : undefined;
      return {
        summaries: summaryService.list(validPt),
        pending: summaryScheduler.getPendingSummaries(),
        outputDirResolved: summaryService.resolveOutputDir(),
      };
    },
  );

  app.get<{ Params: { id: string } }>('/api/summaries/:id', async (request, reply) => {
    const summary = summaryService.getById(request.params.id);
    if (!summary) {
      reply.code(404);
      return { error: '总结不存在' };
    }
    return { summary };
  });

  app.post<{ Body: GenerateSummaryInput }>(
    '/api/summaries/generate',
    async (request, reply) => {
      try {
        const periodType = request.body?.periodType;
        if (
          periodType !== 'daily' &&
          periodType !== 'weekly' &&
          periodType !== 'monthly'
        ) {
          reply.code(400);
          return { error: '不支持的总结周期类型' };
        }
        const summary = await summaryService.generate(request.body);
        summaryScheduler.clearSkipped(summary.periodType, summary.periodKey);
        broadcastDashboard();
        reply.code(201);
        return { summary };
      } catch (err) {
        reply.code(500);
        return { error: err instanceof Error ? err.message : '生成工作总结失败' };
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: { markdown: string; title?: string } }>(
    '/api/summaries/:id',
    async (request, reply) => {
      try {
        const summary = summaryService.updateMarkdown(
          request.params.id,
          request.body?.markdown ?? '',
          request.body?.title,
        );
        if (!summary) {
          reply.code(404);
          return { error: '总结不存在' };
        }
        broadcastDashboard();
        return { summary };
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : '保存总结失败' };
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/summaries/:id', async (request, reply) => {
    const ok = summaryService.delete(request.params.id);
    if (!ok) {
      reply.code(404);
      return { error: '总结不存在' };
    }
    broadcastDashboard();
    return { ok: true };
  });

  app.post<{ Body: { periodType?: SummaryPeriodType; periodKey?: string; all?: boolean } }>(
    '/api/summaries/pending/dismiss',
    async (request, reply) => {
      const { periodType, periodKey, all } = request.body ?? {};
      if (all) {
        const pending = summaryScheduler.dismissAllPending();
        broadcastDashboard();
        return { ok: true, pending };
      }
      if (!periodType || !periodKey) {
        reply.code(400);
        return { error: '参数缺失' };
      }
      const pending = summaryScheduler.dismissPending(periodType, periodKey);
      broadcastDashboard();
      return { ok: true, pending };
    },
  );

  // Music / Focus Video Links
  app.get('/api/music', async () => ({
    links: musicStore.list(),
  }));

  app.post<{ Body: CreateMusicLinkInput }>('/api/music', async (request, reply) => {
    try {
      const link = musicStore.create(request.body);
      reply.code(201);
      return { link };
    } catch (err) {
      reply.code(400);
      return { error: err instanceof Error ? err.message : '收藏链接失败' };
    }
  });

  app.patch<{ Params: { id: string }; Body: UpdateMusicLinkInput }>(
    '/api/music/:id',
    async (request, reply) => {
      try {
        const link = musicStore.update(request.params.id, request.body);
        if (!link) {
          reply.code(404);
          return { error: '链接不存在' };
        }
        return { link };
      } catch (err) {
        reply.code(400);
        return { error: err instanceof Error ? err.message : '更新链接失败' };
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/music/:id/play',
    async (request, reply) => {
      const link = musicStore.markPlayed(request.params.id);
      if (!link) {
        reply.code(404);
        return { error: '链接不存在' };
      }
      return { link };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/music/:id',
    async (request, reply) => {
      const ok = musicStore.delete(request.params.id);
      if (!ok) {
        reply.code(404);
        return { error: '链接不存在' };
      }
      return { ok: true };
    },
  );

  // Pomodoro sessions & stats
  app.get('/api/pomodoro/stats', async () => ({
    today: pomodoroStore.getTodayStats(),
    recentSessions: pomodoroStore.listSessions({ limit: 30 }),
  }));

  app.get<{
    Querystring: { todoId?: string; date?: string; limit?: string };
  }>('/api/pomodoro/sessions', async (request) => {
    const sessions = pomodoroStore.listSessions({
      todoId: request.query.todoId,
      date: request.query.date,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
    });
    return { sessions };
  });

  app.post<{ Body: CreatePomodoroSessionInput }>(
    '/api/pomodoro/sessions',
    async (request, reply) => {
      try {
        const result = pomodoroStore.recordSession(request.body);
        if (result.session.mode === 'work') {
          workLogStore.recordTodoEvent(
            result.session.todoId,
            result.session.todoTitle ?? '自由专注',
            'pomodoro_completed',
            { durationMinutes: result.session.durationMinutes },
          );
        }
        broadcastDashboard();
        reply.code(201);
        return result;
      } catch (err) {
        reply.code(400);
        return {
          error: err instanceof Error ? err.message : '记录番茄钟失败',
        };
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/pomodoro/sessions/:id',
    async (request, reply) => {
      const result = pomodoroStore.deleteSession(request.params.id);
      if (!result.ok) {
        reply.code(404);
        return { error: '番茄钟记录不存在' };
      }
      broadcastDashboard();
      return result;
    },
  );

  // Settings
  app.get('/api/settings', async () => providerStore.getSettings());

  app.patch<{ Body: Partial<AppSettings> }>(
    '/api/settings',
    async (request) => {
      const body = request.body ?? {};
      const settings = providerStore.updateSettings(body);
      const affectsQuotas =
        body.syncFromCcSwitch !== undefined ||
        body.pollIntervalsSec !== undefined ||
        body.warningThresholdPercent !== undefined ||
        body.criticalThresholdPercent !== undefined ||
        body.useSoonHours5h !== undefined;
      if (affectsQuotas) {
        poller.reloadAdapters();
        void poller.refreshAll().catch(() => {});
      }
      broadcastDashboard();
      return settings;
    },
  );

  // Static web bundle (used in production & Electron)
  if (options.staticDir && existsSync(options.staticDir)) {
    await app.register(fastifyStatic, {
      root: options.staticDir,
      prefix: '/',
      wildcard: true,
    });
    app.setNotFoundHandler((request, reply) => {
      const pathname = request.url.split('?')[0] ?? request.url;
      if (
        pathname.startsWith('/api/') ||
        pathname.startsWith('/assets/') ||
        /\.[a-z0-9]{1,8}$/i.test(pathname)
      ) {
        reply.code(404).send({ error: 'Route not found' });
        return;
      }
      reply.sendFile('index.html');
    });
  }

  if (options.autoStartPoller !== false) {
    poller.start();
    summaryScheduler.start();
  }

  const closeAll = async (): Promise<void> => {
    clearInterval(keepaliveTimer);
    unsubPoller();
    unsubScheduler();
    poller.stop();
    summaryScheduler.stop();
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    await app.close();
    database.close();
  };

  return {
    app,
    database,
    todoStore,
    pomodoroStore,
    workLogStore,
    musicStore,
    providerStore,
    poller,
    summaryService,
    summaryScheduler,
    getDashboardPayload,
    closeAll,
  };
}

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppServer, type RunningAppContext } from '../src/app.js';
import { AppDatabase } from '../src/db/database.js';

interface TodoJson {
  id: string;
  pomodoroCount: number;
  pomodoroMinutes: number;
}

async function createTodo(
  ctx: RunningAppContext,
  title: string,
): Promise<TodoJson> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/todos',
    payload: { title },
  });
  expect(res.statusCode).toBe(201);
  return res.json().todo as TodoJson;
}

function recordPomodoro(
  ctx: RunningAppContext,
  payload: {
    todoId?: string | null;
    mode?: string;
    durationMinutes?: number;
    startedAt?: string;
    completedAt?: string;
  },
) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/pomodoro/sessions',
    payload,
  });
}

describe('Pomodoro REST API integration (isolated in-memory DB)', () => {
  let ctx: RunningAppContext | null = null;
  let tempDir: string | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.closeAll();
      ctx = null;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('initializes new todos with zero pomodoro progress and exposes default stats/settings', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/todos',
      payload: { title: '番茄钟默认值检查' },
    });
    expect(createRes.statusCode).toBe(201);
    const todo = createRes.json().todo;
    expect(todo.pomodoroCount).toBe(0);
    expect(todo.pomodoroMinutes).toBe(0);

    const dashRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/dashboard',
    });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json();
    expect(dash.pomodoroToday).toMatchObject({
      workCount: 0,
      workMinutes: 0,
      breakCount: 0,
      totalWorkCount: 0,
      totalWorkMinutes: 0,
    });
    expect(dash.settings.pomodoro).toMatchObject({
      workMinutes: 25,
      breakMinutes: 5,
      autoStartBreak: false,
      autoStartWork: false,
      soundEnabled: true,
      desktopNotify: true,
      strongAlertPopup: true,
      bringToFront: true,
    });
  });

  it('records linked work sessions, accumulates todo totals, and exposes stats/history', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });
    const todo = await createTodo(ctx, '完成番茄钟集成测试');

    const firstRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 25,
    });
    expect(firstRes.statusCode).toBe(201);
    const first = firstRes.json();
    expect(first.session.mode).toBe('work');
    expect(first.session.durationMinutes).toBe(25);
    expect(first.session.todoId).toBe(todo.id);
    expect(first.session.todoTitle).toBe('完成番茄钟集成测试');
    expect(first.todo.pomodoroCount).toBe(1);
    expect(first.todo.pomodoroMinutes).toBe(25);
    expect(first.today).toMatchObject({
      workCount: 1,
      workMinutes: 25,
      breakCount: 0,
      totalWorkCount: 1,
      totalWorkMinutes: 25,
    });

    const secondRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 40,
    });
    expect(secondRes.statusCode).toBe(201);
    const second = secondRes.json();
    expect(second.todo.pomodoroCount).toBe(2);
    expect(second.todo.pomodoroMinutes).toBe(65);
    expect(second.today).toMatchObject({
      workCount: 2,
      workMinutes: 65,
      breakCount: 0,
      totalWorkCount: 2,
      totalWorkMinutes: 65,
    });

    const statsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/pomodoro/stats',
    });
    expect(statsRes.statusCode).toBe(200);
    const stats = statsRes.json();
    expect(stats.today).toMatchObject({
      workCount: 2,
      workMinutes: 65,
      breakCount: 0,
      totalWorkCount: 2,
      totalWorkMinutes: 65,
    });
    expect(stats.recentSessions).toHaveLength(2);
    expect(
      stats.recentSessions
        .map((s: { durationMinutes: number }) => s.durationMinutes)
        .sort((a: number, b: number) => a - b),
    ).toEqual([25, 40]);

    const sessionsRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/pomodoro/sessions?todoId=${todo.id}`,
    });
    expect(sessionsRes.statusCode).toBe(200);
    const sessions = sessionsRes.json().sessions;
    expect(sessions).toHaveLength(2);
    expect(
      sessions.every(
        (s: { todoId: string; mode: string }) =>
          s.todoId === todo.id && s.mode === 'work',
      ),
    ).toBe(true);
    expect(
      sessions
        .map((s: { durationMinutes: number }) => s.durationMinutes)
        .sort((a: number, b: number) => a - b),
    ).toEqual([25, 40]);

    const dashRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/dashboard',
    });
    const dash = dashRes.json();
    expect(dash.pomodoroToday).toMatchObject({
      workCount: 2,
      workMinutes: 65,
      totalWorkCount: 2,
      totalWorkMinutes: 65,
    });
    expect(dash.todos[0].pomodoroCount).toBe(2);
    expect(dash.todos[0].pomodoroMinutes).toBe(65);
  });

  it('records break sessions without increasing bound todo pomodoro totals', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });
    const todo = await createTodo(ctx, '休息阶段不累加任务');

    const workRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 25,
    });
    expect(workRes.statusCode).toBe(201);

    const breakRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'break',
      durationMinutes: 5,
    });
    expect(breakRes.statusCode).toBe(201);
    const result = breakRes.json();
    expect(result.session.mode).toBe('break');
    expect(result.session.durationMinutes).toBe(5);
    expect(result.todo.pomodoroCount).toBe(1);
    expect(result.todo.pomodoroMinutes).toBe(25);
    expect(result.today).toMatchObject({
      workCount: 1,
      workMinutes: 25,
      breakCount: 1,
      totalWorkCount: 1,
      totalWorkMinutes: 25,
    });

    const statsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/pomodoro/stats',
    });
    const stats = statsRes.json();
    expect(stats.today.breakCount).toBe(1);
    expect(stats.recentSessions).toHaveLength(2);
  });

  it('safely records free-focus and unknown-todo sessions as unbound work sessions', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    const freeRes = await recordPomodoro(ctx, {
      todoId: null,
      mode: 'work',
      durationMinutes: 25,
    });
    expect(freeRes.statusCode).toBe(201);
    const free = freeRes.json();
    expect(free.session.todoId).toBeNull();
    expect(free.session.todoTitle).toBeNull();
    expect(free.todo).toBeNull();
    expect(free.today).toMatchObject({
      workCount: 1,
      workMinutes: 25,
      breakCount: 0,
      totalWorkCount: 1,
      totalWorkMinutes: 25,
    });

    const unknownRes = await recordPomodoro(ctx, {
      todoId: 'missing-todo-id',
      mode: 'work',
      durationMinutes: 15,
    });
    expect(unknownRes.statusCode).toBe(201);
    const unknown = unknownRes.json();
    expect(unknown.session.todoId).toBeNull();
    expect(unknown.session.todoTitle).toBeNull();
    expect(unknown.todo).toBeNull();
    expect(unknown.today).toMatchObject({
      workCount: 2,
      workMinutes: 40,
      breakCount: 0,
      totalWorkCount: 2,
      totalWorkMinutes: 40,
    });

    const dashRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/dashboard',
    });
    expect(dashRes.json().pomodoroToday).toMatchObject({
      workCount: 2,
      workMinutes: 40,
      totalWorkCount: 2,
      totalWorkMinutes: 40,
    });
  });

  it('decrements todo totals on session deletion, clamps at zero, and returns 404 for unknown ids', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });
    const todo = await createTodo(ctx, '删除番茄钟回减任务');

    const firstRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 25,
    });
    const secondRes = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 40,
    });
    const first = firstRes.json();
    const second = secondRes.json();

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/pomodoro/sessions/${second.session.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    const delBody = delRes.json();
    expect(delBody.ok).toBe(true);
    expect(delBody.todo.pomodoroCount).toBe(1);
    expect(delBody.todo.pomodoroMinutes).toBe(25);
    expect(delBody.today).toMatchObject({
      workCount: 1,
      workMinutes: 25,
      totalWorkCount: 1,
      totalWorkMinutes: 25,
    });

    const missingRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/pomodoro/sessions/${second.session.id}`,
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json().error).toBeTruthy();

    // Force stored totals lower than the recording so deletion must clamp to zero.
    ctx.database.db
      .prepare(
        'UPDATE todos SET pomodoro_count = 0, pomodoro_minutes = 10 WHERE id = ?',
      )
      .run(todo.id);
    const clampRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/pomodoro/sessions/${first.session.id}`,
    });
    expect(clampRes.statusCode).toBe(200);
    expect(clampRes.json().todo.pomodoroCount).toBe(0);
    expect(clampRes.json().todo.pomodoroMinutes).toBe(0);
    expect(clampRes.json().today).toMatchObject({
      workCount: 0,
      workMinutes: 0,
      totalWorkCount: 0,
      totalWorkMinutes: 0,
    });
  });

  it('rejects invalid mode and out-of-range durations with 400', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });
    const todo = await createTodo(ctx, '番茄钟参数校验任务');

    const invalidMode = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'nap',
      durationMinutes: 25,
    });
    expect(invalidMode.statusCode).toBe(400);

    const missingMode = await recordPomodoro(ctx, {
      todoId: todo.id,
      durationMinutes: 25,
    });
    expect(missingMode.statusCode).toBe(400);

    const zeroDuration = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 0,
    });
    expect(zeroDuration.statusCode).toBe(400);

    const tooLongWork = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'work',
      durationMinutes: 200,
    });
    expect(tooLongWork.statusCode).toBe(400);

    const tooLongBreak = await recordPomodoro(ctx, {
      todoId: todo.id,
      mode: 'break',
      durationMinutes: 61,
    });
    expect(tooLongBreak.statusCode).toBe(400);

    const statsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/pomodoro/stats',
    });
    expect(statsRes.json().today).toMatchObject({
      workCount: 0,
      workMinutes: 0,
      breakCount: 0,
      totalWorkCount: 0,
      totalWorkMinutes: 0,
    });
    expect(statsRes.json().recentSessions).toHaveLength(0);

    const todosRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/todos',
    });
    expect(todosRes.json().todos[0].pomodoroCount).toBe(0);
    expect(todosRes.json().todos[0].pomodoroMinutes).toBe(0);
  });

  it('persists custom pomodoro settings across restarts and clamps out-of-range values', async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'quota-pomodoro-test-'));
    const dbPath = path.join(tempDir, 'data', 'app.db');
    ctx = await createAppServer({
      dbPath,
      appBaseDir: tempDir,
      autoStartPoller: false,
    });

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: {
        pomodoro: {
          workMinutes: 45,
          breakMinutes: 10,
          autoStartBreak: true,
          soundEnabled: false,
          strongAlertPopup: false,
          bringToFront: true,
        },
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().pomodoro).toMatchObject({
      workMinutes: 45,
      breakMinutes: 10,
      autoStartBreak: true,
      autoStartWork: false,
      soundEnabled: false,
      desktopNotify: true,
      strongAlertPopup: false,
      bringToFront: true,
    });

    const getRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().pomodoro).toMatchObject({
      workMinutes: 45,
      breakMinutes: 10,
      autoStartBreak: true,
      soundEnabled: false,
    });

    // Re-open the same DB file to confirm settings persistence.
    await ctx.closeAll();
    ctx = null;
    ctx = await createAppServer({
      dbPath,
      appBaseDir: tempDir,
      autoStartPoller: false,
    });

    const afterRestartRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
    });
    expect(afterRestartRes.statusCode).toBe(200);
    expect(afterRestartRes.json().pomodoro).toMatchObject({
      workMinutes: 45,
      breakMinutes: 10,
      autoStartBreak: true,
      soundEnabled: false,
      strongAlertPopup: false,
      bringToFront: true,
    });

    const clampRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: {
        pomodoro: {
          workMinutes: 999,
          breakMinutes: 0,
        },
      },
    });
    expect(clampRes.statusCode).toBe(200);
    expect(clampRes.json().pomodoro).toMatchObject({
      workMinutes: 180,
      breakMinutes: 1,
      autoStartBreak: true,
      soundEnabled: false,
    });

    const dashRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/dashboard',
    });
    expect(dashRes.json().settings.pomodoro).toMatchObject({
      workMinutes: 180,
      breakMinutes: 1,
      autoStartBreak: true,
      soundEnabled: false,
    });
  });

  it('migrates legacy todos tables by adding pomodoro columns with zero defaults', () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'quota-pomodoro-migration-'));
    const legacyDbPath = path.join(tempDir, 'legacy.db');

    const legacyDb = new DatabaseSync(legacyDbPath);
    legacyDb.exec(`
      CREATE TABLE todos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo',
        priority TEXT NOT NULL DEFAULT 'p2',
        cost_tier TEXT NOT NULL DEFAULT 'medium',
        category TEXT NOT NULL DEFAULT 'fullstack',
        assigned_provider_id TEXT,
        preferred_model TEXT,
        workspace_path TEXT,
        due_date TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      INSERT INTO todos (id, title, created_at, updated_at)
      VALUES (
        'legacy-1',
        '旧版本任务',
        '2026-12-01T00:00:00.000Z',
        '2026-12-01T00:00:00.000Z'
      );
    `);
    legacyDb.close();

    const database = new AppDatabase(legacyDbPath);
    try {
      const columns = database.db
        .prepare('PRAGMA table_info(todos)')
        .all() as unknown as Array<{ name: string }>;
      const columnNames = columns.map((c) => c.name);
      expect(columnNames).toContain('pomodoro_count');
      expect(columnNames).toContain('pomodoro_minutes');

      const legacyRow = database.db
        .prepare(
          'SELECT pomodoro_count, pomodoro_minutes FROM todos WHERE id = ?',
        )
        .get('legacy-1') as unknown as {
        pomodoro_count: number;
        pomodoro_minutes: number;
      };
      expect(legacyRow.pomodoro_count).toBe(0);
      expect(legacyRow.pomodoro_minutes).toBe(0);

      database.db
        .prepare(
          `INSERT INTO todos (id, title, created_at, updated_at)
           VALUES ('new-1', '迁移后新任务', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
        )
        .run();
      const newRow = database.db
        .prepare(
          'SELECT pomodoro_count, pomodoro_minutes FROM todos WHERE id = ?',
        )
        .get('new-1') as unknown as {
        pomodoro_count: number;
        pomodoro_minutes: number;
      };
      expect(newRow.pomodoro_count).toBe(0);
      expect(newRow.pomodoro_minutes).toBe(0);

      const sessionTable = database.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pomodoro_sessions'",
        )
        .get() as unknown as { name: string } | undefined;
      expect(sessionTable?.name).toBe('pomodoro_sessions');
    } finally {
      database.close();
    }
  });
});

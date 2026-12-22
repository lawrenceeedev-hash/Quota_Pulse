import { randomUUID } from 'node:crypto';
import type {
  CreatePomodoroSessionInput,
  PomodoroMode,
  PomodoroSession,
  PomodoroTodayStats,
  TodoItem,
} from '@quota/shared';
import type { AppDatabase } from '../db/database.js';
import type { TodoStore } from './todoStore.js';
import { formatLocalDate } from './workLogStore.js';

interface PomodoroSessionRow {
  id: string;
  todo_id: string | null;
  todo_title: string | null;
  mode: string;
  duration_minutes: number;
  started_at: string;
  completed_at: string;
  session_date: string;
}

const VALID_MODES = new Set<PomodoroMode>(['work', 'break']);

function mapSessionRow(row: PomodoroSessionRow): PomodoroSession {
  return {
    id: row.id,
    todoId: row.todo_id,
    todoTitle: row.todo_title,
    mode: (VALID_MODES.has(row.mode as PomodoroMode)
      ? row.mode
      : 'work') as PomodoroMode,
    durationMinutes: Number(row.duration_minutes) || 0,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    sessionDate: row.session_date,
  };
}

function parseIsoOrFallback(raw: string | undefined, fallback: Date): Date {
  if (!raw) return fallback;
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? fallback : new Date(ts);
}

export class PomodoroStore {
  constructor(
    private readonly database: AppDatabase,
    private readonly todoStore: TodoStore,
  ) {}

  public recordSession(
    input: CreatePomodoroSessionInput,
    now: Date = new Date(),
  ): {
    session: PomodoroSession;
    todo: TodoItem | null;
    today: PomodoroTodayStats;
  } {
    if (!input || !VALID_MODES.has(input.mode)) {
      throw new Error('无效的番茄钟模式（仅支持 work 或 break）');
    }
    const maxMinutes = input.mode === 'work' ? 180 : 60;
    const rawMinutes = Number(input.durationMinutes);
    if (!Number.isFinite(rawMinutes) || rawMinutes < 1 || rawMinutes > maxMinutes) {
      throw new Error(
        `时长超出范围（${input.mode === 'work' ? '工作 1–180' : '休息 1–60'} 分钟）`,
      );
    }
    const durationMinutes = Math.round(rawMinutes);

    const completedDate = parseIsoOrFallback(input.completedAt, now);
    const defaultStart = new Date(
      completedDate.getTime() - durationMinutes * 60_000,
    );
    const parsedStart = parseIsoOrFallback(input.startedAt, defaultStart);
    const startedDate =
      parsedStart.getTime() > completedDate.getTime()
        ? defaultStart
        : parsedStart;
    const completedAt = completedDate.toISOString();
    const startedAt = startedDate.toISOString();
    const sessionDate = formatLocalDate(completedDate);

    const requestedTodoId =
      typeof input.todoId === 'string' && input.todoId.trim().length > 0
        ? input.todoId.trim()
        : null;
    const existingTodo = requestedTodoId
      ? this.todoStore.getById(requestedTodoId)
      : null;

    const boundTodoId = existingTodo ? existingTodo.id : null;
    const boundTodoTitle = existingTodo ? existingTodo.title : null;
    const id = randomUUID();

    this.database.db.exec('BEGIN IMMEDIATE');
    try {
      this.database.db
        .prepare(
          `INSERT INTO pomodoro_sessions (
            id, todo_id, todo_title, mode, duration_minutes,
            started_at, completed_at, session_date
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          boundTodoId,
          boundTodoTitle,
          input.mode,
          durationMinutes,
          startedAt,
          completedAt,
          sessionDate,
        );

      if (input.mode === 'work' && boundTodoId) {
        this.database.db
          .prepare(
            `UPDATE todos
             SET pomodoro_count = COALESCE(pomodoro_count, 0) + 1,
                 pomodoro_minutes = COALESCE(pomodoro_minutes, 0) + ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(durationMinutes, completedAt, boundTodoId);
      }

      this.database.db.exec('COMMIT');
    } catch (err) {
      try {
        this.database.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    const row = this.database.db
      .prepare('SELECT * FROM pomodoro_sessions WHERE id = ?')
      .get(id) as unknown as PomodoroSessionRow;
    const updatedTodo = boundTodoId ? this.todoStore.getById(boundTodoId) : null;

    return {
      session: mapSessionRow(row),
      todo: updatedTodo,
      today: this.getTodayStats(now),
    };
  }

  public listSessions(options?: {
    todoId?: string;
    date?: string;
    limit?: number;
  }): PomodoroSession[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.todoId) {
      clauses.push('todo_id = ?');
      params.push(options.todoId);
    }
    if (options?.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
      clauses.push('session_date = ?');
      params.push(options.date);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rawLimit = Number(options?.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(200, Math.round(rawLimit)))
      : 50;
    params.push(limit);

    const rows = this.database.db
      .prepare(
        `SELECT * FROM pomodoro_sessions
         ${where}
         ORDER BY completed_at DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as PomodoroSessionRow[];

    return rows.map(mapSessionRow);
  }

  public deleteSession(
    id: string,
    now: Date = new Date(),
  ): {
    ok: boolean;
    todo: TodoItem | null;
    today: PomodoroTodayStats;
  } {
    const existing = this.database.db
      .prepare('SELECT * FROM pomodoro_sessions WHERE id = ?')
      .get(id) as unknown as PomodoroSessionRow | undefined;

    if (!existing) {
      return { ok: false, todo: null, today: this.getTodayStats(now) };
    }

    const nowIso = now.toISOString();
    this.database.db.exec('BEGIN IMMEDIATE');
    try {
      this.database.db
        .prepare('DELETE FROM pomodoro_sessions WHERE id = ?')
        .run(id);

      if (existing.mode === 'work' && existing.todo_id) {
        this.database.db
          .prepare(
            `UPDATE todos
             SET pomodoro_count = MAX(0, COALESCE(pomodoro_count, 0) - 1),
                 pomodoro_minutes = MAX(0, COALESCE(pomodoro_minutes, 0) - ?),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(existing.duration_minutes, nowIso, existing.todo_id);
      }

      this.database.db.exec('COMMIT');
    } catch (err) {
      try {
        this.database.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    const updatedTodo = existing.todo_id
      ? this.todoStore.getById(existing.todo_id)
      : null;

    return {
      ok: true,
      todo: updatedTodo,
      today: this.getTodayStats(now),
    };
  }

  public getTodayStats(now: Date = new Date()): PomodoroTodayStats {
    const todayDate = formatLocalDate(now);

    const todayRow = this.database.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN mode = 'work' THEN 1 ELSE 0 END), 0) AS work_count,
           COALESCE(SUM(CASE WHEN mode = 'work' THEN duration_minutes ELSE 0 END), 0) AS work_minutes,
           COALESCE(SUM(CASE WHEN mode = 'break' THEN 1 ELSE 0 END), 0) AS break_count
         FROM pomodoro_sessions
         WHERE session_date = ?`,
      )
      .get(todayDate) as unknown as {
      work_count: number;
      work_minutes: number;
      break_count: number;
    };

    const totalRow = this.database.db
      .prepare(
        `SELECT
           COALESCE(COUNT(*), 0) AS total_work_count,
           COALESCE(SUM(duration_minutes), 0) AS total_work_minutes
         FROM pomodoro_sessions
         WHERE mode = 'work'`,
      )
      .get() as unknown as {
      total_work_count: number;
      total_work_minutes: number;
    };

    return {
      date: todayDate,
      workCount: Number(todayRow?.work_count ?? 0) || 0,
      workMinutes: Number(todayRow?.work_minutes ?? 0) || 0,
      breakCount: Number(todayRow?.break_count ?? 0) || 0,
      totalWorkCount: Number(totalRow?.total_work_count ?? 0) || 0,
      totalWorkMinutes: Number(totalRow?.total_work_minutes ?? 0) || 0,
    };
  }
}

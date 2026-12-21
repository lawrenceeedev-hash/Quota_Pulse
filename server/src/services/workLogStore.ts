import { randomUUID } from 'node:crypto';
import type {
  CreateWorkLogInput,
  SummaryPeriodType,
  TodoEventType,
  WorkLogEntry,
} from '@quota/shared';
import type { AppDatabase } from '../db/database.js';

export function formatLocalDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysLocal(date: Date, deltaDays: number): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + deltaDays);
  return d;
}

/**
 * Computes ISO 8601 week key (`YYYY-Www`) and its Monday..Sunday date bounds.
 */
export function getIsoWeekInfo(date: Date): {
  weekKey: string;
  startDate: string;
  endDate: string;
} {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // JS getDay(): 0=Sun..6=Sat -> ISO day 1=Mon..7=Sun
  const isoDay = local.getDay() === 0 ? 7 : local.getDay();
  const monday = addDaysLocal(local, 1 - isoDay);
  const sunday = addDaysLocal(monday, 6);

  // ISO week year is the year containing the Thursday of this week
  const thursday = addDaysLocal(monday, 3);
  const weekYear = thursday.getFullYear();
  const jan4 = new Date(weekYear, 0, 4);
  const jan4IsoDay = jan4.getDay() === 0 ? 7 : jan4.getDay();
  const week1Monday = addDaysLocal(jan4, 1 - jan4IsoDay);
  const diffDays = Math.round(
    (monday.getTime() - week1Monday.getTime()) / 86_400_000,
  );
  const weekNum = Math.floor(diffDays / 7) + 1;

  return {
    weekKey: `${weekYear}-W${String(weekNum).padStart(2, '0')}`,
    startDate: formatLocalDate(monday),
    endDate: formatLocalDate(sunday),
  };
}

export function getMonthInfo(year: number, monthIndex0: number): {
  monthKey: string;
  startDate: string;
  endDate: string;
} {
  const start = new Date(year, monthIndex0, 1);
  const end = new Date(year, monthIndex0 + 1, 0);
  return {
    monthKey: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
    startDate: formatLocalDate(start),
    endDate: formatLocalDate(end),
  };
}

export function resolvePeriodRange(
  periodType: SummaryPeriodType,
  periodKey?: string,
  now: Date = new Date(),
): {
  periodKey: string;
  startDate: string;
  endDate: string;
  label: string;
} {
  if (periodType === 'daily') {
    const key =
      periodKey && /^\d{4}-\d{2}-\d{2}$/.test(periodKey)
        ? periodKey
        : formatLocalDate(now);
    return {
      periodKey: key,
      startDate: key,
      endDate: key,
      label: `${key} 日报`,
    };
  }

  if (periodType === 'weekly') {
    if (periodKey && /^(\d{4})-W(\d{2})$/.test(periodKey)) {
      const m = periodKey.match(/^(\d{4})-W(\d{2})$/)!;
      const year = Number(m[1]);
      const week = Number(m[2]);
      const jan4 = new Date(year, 0, 4);
      const jan4IsoDay = jan4.getDay() === 0 ? 7 : jan4.getDay();
      const week1Monday = addDaysLocal(jan4, 1 - jan4IsoDay);
      const targetMonday = addDaysLocal(week1Monday, (week - 1) * 7);
      const info = getIsoWeekInfo(targetMonday);
      return {
        periodKey: info.weekKey,
        startDate: info.startDate,
        endDate: info.endDate,
        label: `${info.weekKey} 周报 (${info.startDate} ~ ${info.endDate})`,
      };
    }
    // Default weekly target: previous completed natural week (Mon..Sun)
    const prevWeekAnchor = addDaysLocal(now, -7);
    const info = getIsoWeekInfo(prevWeekAnchor);
    return {
      periodKey: info.weekKey,
      startDate: info.startDate,
      endDate: info.endDate,
      label: `${info.weekKey} 周报 (${info.startDate} ~ ${info.endDate})`,
    };
  }

  // monthly
  if (periodKey && /^(\d{4})-(\d{2})$/.test(periodKey)) {
    const m = periodKey.match(/^(\d{4})-(\d{2})$/)!;
    const info = getMonthInfo(Number(m[1]), Number(m[2]) - 1);
    return {
      periodKey: info.monthKey,
      startDate: info.startDate,
      endDate: info.endDate,
      label: `${info.monthKey} 月报`,
    };
  }
  // Default monthly target: previous completed natural month
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const info = getMonthInfo(prevMonth.getFullYear(), prevMonth.getMonth());
  return {
    periodKey: info.monthKey,
    startDate: info.startDate,
    endDate: info.endDate,
    label: `${info.monthKey} 月报`,
  };
}

export interface TodoEventRow {
  id: number;
  todo_id: string | null;
  todo_title: string;
  event_type: string;
  detail_json: string | null;
  event_date: string;
  created_at: string;
}

interface WorkLogRow {
  id: string;
  todo_id: string | null;
  todo_title: string | null;
  content: string;
  log_date: string;
  created_at: string;
}

export class WorkLogStore {
  constructor(private readonly database: AppDatabase) {}

  public recordTodoEvent(
    todoId: string | null,
    todoTitle: string,
    eventType: TodoEventType,
    detail?: Record<string, unknown>,
    now: Date = new Date(),
  ): void {
    try {
      this.database.db
        .prepare(
          `INSERT INTO todo_events (todo_id, todo_title, event_type, detail_json, event_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          todoId,
          todoTitle,
          eventType,
          detail ? JSON.stringify(detail) : null,
          formatLocalDate(now),
          now.toISOString(),
        );
    } catch {
      // non-fatal telemetry
    }
  }

  public listEventsInRange(startDate: string, endDate: string): TodoEventRow[] {
    return this.database.db
      .prepare(
        `SELECT * FROM todo_events
         WHERE event_date >= ? AND event_date <= ?
         ORDER BY created_at ASC`,
      )
      .all(startDate, endDate) as unknown as TodoEventRow[];
  }

  public createWorkLog(
    input: CreateWorkLogInput,
    now: Date = new Date(),
  ): WorkLogEntry {
    const content = input.content.trim();
    if (!content) {
      throw new Error('进展笔记不能为空');
    }
    const id = randomUUID();
    const logDate =
      input.logDate && /^\d{4}-\d{2}-\d{2}$/.test(input.logDate)
        ? input.logDate
        : formatLocalDate(now);
    const createdAt = now.toISOString();

    this.database.db
      .prepare(
        `INSERT INTO work_logs (id, todo_id, content, log_date, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, input.todoId ?? null, content, logDate, createdAt);

    const row = this.database.db
      .prepare(
        `SELECT w.id, w.todo_id, t.title AS todo_title, w.content, w.log_date, w.created_at
         FROM work_logs w
         LEFT JOIN todos t ON t.id = w.todo_id
         WHERE w.id = ?`,
      )
      .get(id) as unknown as WorkLogRow;

    return {
      id: row.id,
      todoId: row.todo_id,
      todoTitle: row.todo_title,
      content: row.content,
      logDate: row.log_date,
      createdAt: row.created_at,
    };
  }

  public listWorkLogs(options?: {
    todoId?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  }): WorkLogEntry[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.todoId) {
      clauses.push('w.todo_id = ?');
      params.push(options.todoId);
    }
    if (options?.startDate) {
      clauses.push('w.log_date >= ?');
      params.push(options.startDate);
    }
    if (options?.endDate) {
      clauses.push('w.log_date <= ?');
      params.push(options.endDate);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, options?.limit ?? 80));
    params.push(limit);

    const rows = this.database.db
      .prepare(
        `SELECT w.id, w.todo_id, t.title AS todo_title, w.content, w.log_date, w.created_at
         FROM work_logs w
         LEFT JOIN todos t ON t.id = w.todo_id
         ${where}
         ORDER BY w.created_at DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as WorkLogRow[];

    return rows.map((r) => ({
      id: r.id,
      todoId: r.todo_id,
      todoTitle: r.todo_title,
      content: r.content,
      logDate: r.log_date,
      createdAt: r.created_at,
    }));
  }

  public deleteWorkLog(id: string): boolean {
    const res = this.database.db
      .prepare('DELETE FROM work_logs WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }
}

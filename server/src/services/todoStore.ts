import { randomUUID } from 'node:crypto';
import type {
  ChannelLoadSummary,
  CreateTodoInput,
  QuotaSnapshot,
  TodoCategory,
  TodoCostTier,
  TodoItem,
  TodoPriority,
  TodoStatus,
  UpdateTodoInput,
} from '@quota/shared';
import type { AppDatabase } from '../db/database.js';

interface TodoRow {
  id: string;
  title: string;
  notes: string;
  status: string;
  priority: string;
  cost_tier: string;
  category: string;
  assigned_provider_id: string | null;
  preferred_model: string | null;
  workspace_path: string | null;
  due_date: string | null;
  sort_order: number;
  pomodoro_count: number | null;
  pomodoro_minutes: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

const VALID_STATUS = new Set<TodoStatus>(['todo', 'in_progress', 'done']);
const VALID_PRIORITY = new Set<TodoPriority>(['p0', 'p1', 'p2', 'p3']);
const VALID_COST = new Set<TodoCostTier>(['light', 'medium', 'heavy']);
const VALID_CATEGORY = new Set<TodoCategory>([
  'writing',
  'research',
  'fullstack',
]);

function normalizeCategory(raw: string | undefined): TodoCategory {
  if (raw && VALID_CATEGORY.has(raw as TodoCategory)) {
    return raw as TodoCategory;
  }
  // Backward-compatible mapping from legacy categories
  switch (raw) {
    case 'deep_reasoning':
    case 'long_context':
      return 'research';
    case 'coding':
    case 'frontend':
      return 'fullstack';
    case 'general':
      return 'writing';
    default:
      return 'fullstack';
  }
}

function mapRow(row: TodoRow): TodoItem {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: (VALID_STATUS.has(row.status as TodoStatus)
      ? row.status
      : 'todo') as TodoStatus,
    priority: (VALID_PRIORITY.has(row.priority as TodoPriority)
      ? row.priority
      : 'p2') as TodoPriority,
    costTier: (VALID_COST.has(row.cost_tier as TodoCostTier)
      ? row.cost_tier
      : 'medium') as TodoCostTier,
    category: normalizeCategory(row.category),
    assignedProviderId: row.assigned_provider_id,
    preferredModel: row.preferred_model,
    workspacePath: row.workspace_path,
    dueDate: row.due_date,
    sortOrder: row.sort_order,
    pomodoroCount: Number(row.pomodoro_count ?? 0) || 0,
    pomodoroMinutes: Number(row.pomodoro_minutes ?? 0) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export class TodoStore {
  constructor(private readonly database: AppDatabase) {}

  public list(): TodoItem[] {
    const rows = this.database.db
      .prepare(
        `SELECT * FROM todos
         ORDER BY
           CASE status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END,
           CASE priority WHEN 'p0' THEN 0 WHEN 'p1' THEN 1 WHEN 'p2' THEN 2 ELSE 3 END,
           sort_order ASC,
           created_at DESC`,
      )
      .all() as unknown as TodoRow[];
    return rows.map(mapRow);
  }

  public getById(id: string): TodoItem | null {
    const row = this.database.db
      .prepare('SELECT * FROM todos WHERE id = ?')
      .get(id) as unknown as TodoRow | undefined;
    return row ? mapRow(row) : null;
  }

  public create(input: CreateTodoInput): TodoItem {
    const title = input.title.trim();
    if (!title) {
      throw new Error('任务标题不能为空');
    }
    const now = new Date().toISOString();
    const id = randomUUID();
    const priority: TodoPriority =
      input.priority && VALID_PRIORITY.has(input.priority) ? input.priority : 'p2';
    const costTier: TodoCostTier =
      input.costTier && VALID_COST.has(input.costTier) ? input.costTier : 'medium';
    const category: TodoCategory = normalizeCategory(input.category);
    const maxRow = this.database.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM todos')
      .get() as unknown as { m: number };
    const sortOrder = (maxRow?.m ?? 0) + 10;

    this.database.db
      .prepare(
        `INSERT INTO todos (
          id, title, notes, status, priority, cost_tier, category,
          assigned_provider_id, preferred_model, workspace_path, due_date, sort_order,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        title,
        (input.notes ?? '').trim(),
        priority,
        costTier,
        category,
        input.assignedProviderId ?? null,
        input.preferredModel?.trim() || null,
        input.workspacePath?.trim() || null,
        input.dueDate?.trim() || null,
        sortOrder,
        now,
        now,
      );

    return this.getById(id)!;
  }

  public update(id: string, input: UpdateTodoInput): TodoItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextTitle =
      input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) {
      throw new Error('任务标题不能为空');
    }
    const nextStatus: TodoStatus =
      input.status && VALID_STATUS.has(input.status)
        ? input.status
        : existing.status;
    const nextPriority: TodoPriority =
      input.priority && VALID_PRIORITY.has(input.priority)
        ? input.priority
        : existing.priority;
    const nextCost: TodoCostTier =
      input.costTier && VALID_COST.has(input.costTier)
        ? input.costTier
        : existing.costTier;
    const nextCategory: TodoCategory =
      input.category !== undefined
        ? normalizeCategory(input.category)
        : existing.category;
    const nextAssigned =
      input.assignedProviderId !== undefined
        ? input.assignedProviderId
        : existing.assignedProviderId;
    const nextModel =
      input.preferredModel !== undefined
        ? input.preferredModel?.trim() || null
        : existing.preferredModel;
    const nextWorkspace =
      input.workspacePath !== undefined
        ? input.workspacePath?.trim() || null
        : existing.workspacePath;
    const nextDue =
      input.dueDate !== undefined ? input.dueDate?.trim() || null : existing.dueDate;
    const nextNotes =
      input.notes !== undefined ? input.notes.trim() : existing.notes;
    const nextSort =
      input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;

    let completedAt = existing.completedAt;
    if (nextStatus === 'done' && existing.status !== 'done') {
      completedAt = now;
    } else if (nextStatus !== 'done') {
      completedAt = null;
    }

    this.database.db
      .prepare(
        `UPDATE todos SET
          title = ?, notes = ?, status = ?, priority = ?, cost_tier = ?,
          category = ?, assigned_provider_id = ?, preferred_model = ?, workspace_path = ?,
          due_date = ?, sort_order = ?, updated_at = ?, completed_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextNotes,
        nextStatus,
        nextPriority,
        nextCost,
        nextCategory,
        nextAssigned,
        nextModel,
        nextWorkspace,
        nextDue,
        nextSort,
        now,
        completedAt,
        id,
      );

    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.database.db
      .prepare('DELETE FROM todos WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }
}

export function computeChannelLoads(
  todos: TodoItem[],
  snapshots: QuotaSnapshot[],
): ChannelLoadSummary[] {
  const weights: Record<TodoCostTier, number> = {
    light: 1,
    medium: 2,
    heavy: 4,
  };

  const map = new Map<string, ChannelLoadSummary>();
  for (const snap of snapshots) {
    map.set(snap.providerId, {
      providerId: snap.providerId,
      providerName: snap.name,
      accentColor: snap.accentColor,
      todoCount: 0,
      inProgressCount: 0,
      heavyCount: 0,
      weightedPoints: 0,
    });
  }

  for (const todo of todos) {
    if (todo.status === 'done' || !todo.assignedProviderId) continue;
    const entry = map.get(todo.assignedProviderId);
    if (!entry) continue;
    entry.todoCount += 1;
    if (todo.status === 'in_progress') entry.inProgressCount += 1;
    if (todo.costTier === 'heavy') entry.heavyCount += 1;
    entry.weightedPoints += weights[todo.costTier];
  }

  return Array.from(map.values());
}

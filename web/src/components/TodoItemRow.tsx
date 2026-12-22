import { useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Code2,
  CornerDownLeft,
  Disc,
  Flame,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  Pause,
  Pencil,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CreateWorkLogInput,
  TodoCategory,
  TodoCostTier,
  TodoItem,
  TodoPriority,
  TodoStatus,
  UpdateTodoInput,
  WorkLogEntry,
} from '@quota/shared';
import {
  TODO_CATEGORY_LABELS,
  TODO_COST_META,
  TODO_PRIORITY_META,
  TODO_STATUS_LABELS,
  formatDueDate,
  formatLocalDateTime,
  getWorkspaceBasename,
} from '../lib/format';

interface TodoItemRowProps {
  todo: TodoItem;
  workLogs: WorkLogEntry[];
  isPomodoroSelected: boolean;
  isPomodoroRunning: boolean;
  isPomodoroPaused: boolean;
  pomodoroRemainingLabel?: string;
  onStartPomodoro: (todo: TodoItem) => void;
  onCycleStatus: (todo: TodoItem) => void;
  onUpdate: (id: string, patch: UpdateTodoInput) => Promise<TodoItem | null>;
  onOpenInVscode: (dirPath: string) => void;
  onDelete: (id: string) => void;
  onAddWorkLog: (input: CreateWorkLogInput) => Promise<WorkLogEntry | null>;
  onDeleteWorkLog: (id: string) => Promise<boolean>;
}

const STATUS_OPTIONS: Array<{ value: TodoStatus; label: string }> = [
  { value: 'todo', label: '待办' },
  { value: 'in_progress', label: '进行中' },
  { value: 'done', label: '已完成' },
];

export function TodoItemRow({
  todo,
  workLogs,
  isPomodoroSelected,
  isPomodoroRunning,
  isPomodoroPaused,
  pomodoroRemainingLabel,
  onStartPomodoro,
  onCycleStatus,
  onUpdate,
  onOpenInVscode,
  onDelete,
  onAddWorkLog,
  onDeleteWorkLog,
}: TodoItemRowProps) {
  const [editing, setEditing] = useState(false);
  const [showWorkLogs, setShowWorkLogs] = useState(false);
  const [workLogInput, setWorkLogInput] = useState('');
  const [savingWorkLog, setSavingWorkLog] = useState(false);

  // Edit form state
  const [editTitle, setEditTitle] = useState(todo.title);
  const [editNotes, setEditNotes] = useState(todo.notes);
  const [editStatus, setEditStatus] = useState<TodoStatus>(todo.status);
  const [editPriority, setEditPriority] = useState<TodoPriority>(todo.priority);
  const [editCostTier, setEditCostTier] = useState<TodoCostTier>(todo.costTier);
  const [editCategory, setEditCategory] = useState<TodoCategory>(todo.category);
  const [editWorkspacePath, setEditWorkspacePath] = useState<string>(
    todo.workspacePath ?? '',
  );
  const [editDueDate, setEditDueDate] = useState<string>(todo.dueDate ?? '');
  const [saving, setSaving] = useState(false);

  const isElectron = Boolean(window.desktopApi?.isElectron);

  const priorityMeta = TODO_PRIORITY_META[todo.priority];
  const costMeta = TODO_COST_META[todo.costTier];
  const dueInfo = formatDueDate(todo.dueDate);
  const isDone = todo.status === 'done';

  const startEditing = () => {
    setEditTitle(todo.title);
    setEditNotes(todo.notes);
    setEditStatus(todo.status);
    setEditPriority(todo.priority);
    setEditCostTier(todo.costTier);
    setEditCategory(todo.category);
    setEditWorkspacePath(todo.workspacePath ?? '');
    setEditDueDate(todo.dueDate ?? '');
    setEditing(true);
  };

  const handlePickEditDir = async () => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron) return;
    try {
      const picked = await bridge.pickDirectory(editWorkspacePath || undefined);
      if (picked) setEditWorkspacePath(picked);
    } catch {
      // ignore cancel
    }
  };

  const handleQuickAddDirectory = async () => {
    const bridge = window.desktopApi;
    if (bridge?.isElectron) {
      try {
        const picked = await bridge.pickDirectory(todo.workspacePath || undefined);
        if (picked) {
          await onUpdate(todo.id, { workspacePath: picked });
        }
      } catch {
        // ignore cancel
      }
      return;
    }
    startEditing();
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = editTitle.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const updated = await onUpdate(todo.id, {
      title: trimmed,
      notes: editNotes.trim(),
      status: editStatus,
      priority: editPriority,
      costTier: editCostTier,
      category: editCategory,
      workspacePath: editWorkspacePath.trim() || null,
      dueDate: editDueDate || null,
    });
    setSaving(false);
    if (updated) {
      setEditing(false);
    }
  };

  const handleSubmitWorkLog = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = workLogInput.trim();
    if (!trimmed || savingWorkLog) return;
    setSavingWorkLog(true);
    const created = await onAddWorkLog({
      todoId: todo.id,
      content: trimmed,
    });
    setSavingWorkLog(false);
    if (created) {
      setWorkLogInput('');
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={handleSaveEdit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            setEditing(false);
          }
        }}
        className="surface-elevated space-y-2.5 rounded-xl border-emerald-500/35 p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-emerald-300">
            编辑任务
          </span>
          {/* Status segmented selector */}
          <div
            role="group"
            aria-label="任务状态"
            className="inline-flex overflow-hidden rounded-md border border-white/[0.09] bg-[#101319] p-0.5 text-[11.5px]"
          >
            {STATUS_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={editStatus === opt.value}
                onClick={() => setEditStatus(opt.value)}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  editStatus === opt.value
                    ? opt.value === 'done'
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : opt.value === 'in_progress'
                        ? 'bg-sky-500/25 text-sky-200'
                        : 'bg-white/[0.12] text-white'
                    : 'text-[#8b95a8] hover:text-[#d4d9e5]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <input
          type="text"
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          placeholder="任务标题"
          autoFocus
          className="w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 py-1.5 text-[13px] text-[#edf0f7] outline-none focus:border-emerald-500/50"
        />

        <textarea
          value={editNotes}
          onChange={(e) => setEditNotes(e.target.value)}
          placeholder="补充说明 / 上下文备注（可选）"
          rows={2}
          className="w-full resize-none rounded-md border border-white/[0.08] bg-[#101319] px-2.5 py-1.5 text-[12px] text-[#c7cddb] outline-none focus:border-emerald-500/50"
        />

        {/* Workspace path editor */}
        <div className="flex items-center gap-1.5">
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#667085]" />
          <input
            type="text"
            value={editWorkspacePath}
            onChange={(e) => setEditWorkspacePath(e.target.value)}
            placeholder="工作目录路径（如 D:\workspace\my-project）"
            className="h-7 min-w-0 flex-1 rounded-md border border-white/[0.09] bg-[#101319] px-2 font-mono-num text-[12px] text-[#d4d9e5] outline-none focus:border-emerald-500/50"
          />
          {editWorkspacePath && (
            <button
              type="button"
              onClick={() => setEditWorkspacePath('')}
              title="清空目录"
              aria-label="清空目录"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#7c8599] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {isElectron && (
            <button
              type="button"
              onClick={() => void handlePickEditDir()}
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-white/[0.09] bg-[#15181f] px-2.5 text-[11.5px] text-[#c7cddb] hover:border-emerald-500/40 hover:text-white"
            >
              选择目录
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <select
            value={editPriority}
            onChange={(e) => setEditPriority(e.target.value as TodoPriority)}
            aria-label="优先级"
            className="h-7 rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[#d4d9e5] outline-none"
          >
            <option value="p0">P0 紧急</option>
            <option value="p1">P1 高优</option>
            <option value="p2">P2 常规</option>
            <option value="p3">P3 低优</option>
          </select>

          <select
            value={editCategory}
            onChange={(e) => setEditCategory(e.target.value as TodoCategory)}
            aria-label="任务类型"
            className="h-7 rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[#d4d9e5] outline-none"
          >
            {(Object.keys(TODO_CATEGORY_LABELS) as TodoCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {TODO_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>

          <select
            value={editCostTier}
            onChange={(e) => setEditCostTier(e.target.value as TodoCostTier)}
            aria-label="任务难度"
            className="h-7 rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[#d4d9e5] outline-none"
          >
            <option value="light">低难度</option>
            <option value="medium">中难度</option>
            <option value="heavy">高难度</option>
          </select>

          <input
            type="date"
            value={editDueDate}
            onChange={(e) => setEditDueDate(e.target.value)}
            aria-label="截止日期"
            className="h-7 rounded-md border border-white/[0.09] bg-[#101319] px-2 font-mono-num text-[#d4d9e5] outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.09] px-2.5 text-[12px] text-[#98a2b3] hover:bg-white/[0.05] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !editTitle.trim()}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-500/90 px-2.5 text-[12px] font-medium text-[#08130d] hover:bg-emerald-400 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存修改'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div
      className={`group surface-card rounded-xl px-3 py-2.5 ${
        isDone ? 'opacity-70' : ''
      } ${
        isPomodoroRunning
          ? 'border-rose-500/45 bg-[#17161d]'
          : isPomodoroPaused
            ? 'border-amber-500/35'
            : todo.status === 'in_progress'
              ? 'border-sky-500/25'
              : ''
      }`}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() => onCycleStatus(todo)}
          title={`当前状态：${TODO_STATUS_LABELS[todo.status]}（点击切换：待办 → 进行中 → 已完成）`}
          aria-label={`切换任务状态：${todo.title}`}
          className="mt-0.5 shrink-0 text-[#7c8599] transition hover:text-emerald-400"
        >
          {todo.status === 'done' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          ) : todo.status === 'in_progress' ? (
            <Disc className="h-4 w-4 text-sky-400" />
          ) : (
            <Circle className="h-4 w-4" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${priorityMeta.dotClass}`}
                  title={`优先级 ${priorityMeta.label}`}
                />
                <span
                  onDoubleClick={startEditing}
                  title="双击或点击右侧「编辑」修改任务"
                  className={`cursor-text text-[13px] font-medium leading-snug ${
                    isDone ? 'text-[#7e8799] line-through' : 'text-[#edf0f7]'
                  }`}
                >
                  {todo.title}
                </span>
              </div>

              {todo.notes && (
                <p className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-[#7f899d]">
                  {todo.notes}
                </p>
              )}
            </div>

            {/* Actions: Pomodoro + Progress note + VS Code + always-visible Edit + Delete */}
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              {!isDone && (
                <button
                  type="button"
                  onClick={() => onStartPomodoro(todo)}
                  title={
                    isPomodoroRunning
                      ? '正在为该任务专注计时（点击暂停）'
                      : isPomodoroPaused
                        ? '番茄钟已暂停（点击继续）'
                        : '选中该任务并立即开始番茄钟'
                  }
                  className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition ${
                    isPomodoroRunning
                      ? 'border-rose-400/50 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                      : isPomodoroPaused
                        ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        : isPomodoroSelected
                          ? 'border-rose-500/35 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22'
                          : 'border-white/[0.08] bg-[#101319] text-[#8b95a8] hover:border-rose-500/40 hover:bg-rose-500/12 hover:text-rose-200'
                  }`}
                >
                  {isPomodoroRunning ? (
                    <>
                      <Pause className="h-3 w-3 shrink-0 text-rose-300" />
                      <span className="font-mono-num">
                        {pomodoroRemainingLabel}
                      </span>
                    </>
                  ) : isPomodoroPaused ? (
                    <>
                      <Timer className="h-3 w-3 shrink-0 text-amber-300" />
                      <span className="font-mono-num">
                        {pomodoroRemainingLabel}
                      </span>
                    </>
                  ) : (
                    <>
                      <Timer className="h-3.5 w-3.5 shrink-0" />
                      <span>番茄</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowWorkLogs((v) => !v)}
                title={
                  workLogs.length > 0
                    ? `随手记进展（已有 ${workLogs.length} 条记录）`
                    : '随手记一句当前进展'
                }
                className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition ${
                  showWorkLogs
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : workLogs.length > 0
                      ? 'border-white/[0.11] bg-white/[0.04] text-[#cfd5e2] hover:border-emerald-500/35 hover:text-emerald-300'
                      : 'border-white/[0.08] bg-[#101319] text-[#8b95a8] hover:border-white/[0.18] hover:text-[#edf0f7]'
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>记进展</span>
                {workLogs.length > 0 && (
                  <span className="font-mono-num rounded bg-emerald-500/18 px-1 py-[0.5px] text-[10.5px] leading-none text-emerald-300">
                    {workLogs.length}
                  </span>
                )}
              </button>

              {todo.workspacePath && (
                <button
                  type="button"
                  onClick={() => onOpenInVscode(todo.workspacePath!)}
                  title={`在 VS Code 中打开：${todo.workspacePath}`}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/12 px-2 text-[11.5px] font-medium text-sky-300 transition hover:border-sky-400/50 hover:bg-sky-500/20 hover:text-sky-200"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>VS Code</span>
                </button>
              )}

              <button
                type="button"
                onClick={startEditing}
                title="编辑任务（标题、状态、工作目录、优先级、备注等）"
                className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.08] bg-[#101319] px-2 text-[11.5px] font-medium text-[#98a2b3] transition hover:border-white/[0.2] hover:bg-white/[0.06] hover:text-white"
              >
                <Pencil className="h-3 w-3" />
                <span>编辑</span>
              </button>

              <button
                type="button"
                onClick={() => onDelete(todo.id)}
                title="删除任务"
                aria-label={`删除任务：${todo.title}`}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[#6f798c] transition hover:border-rose-500/30 hover:bg-rose-500/15 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Metadata pills row: Quick status selector, Priority, Category, Difficulty, Pomodoro, Workspace dir, Due date */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <select
              value={todo.status}
              onChange={(e) =>
                void onUpdate(todo.id, { status: e.target.value as TodoStatus })
              }
              aria-label={`更改任务状态：${todo.title}`}
              title="直接切换任务状态"
              className={`h-5 cursor-pointer rounded border px-1.5 text-[11px] font-medium outline-none transition ${
                todo.status === 'done'
                  ? 'border-emerald-500/35 bg-emerald-500/14 text-emerald-300'
                  : todo.status === 'in_progress'
                    ? 'border-sky-500/35 bg-sky-500/14 text-sky-300'
                    : 'border-white/[0.1] bg-white/[0.04] text-[#b5bece] hover:border-white/[0.2]'
              }`}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <span
              className={`rounded border px-1.5 py-[1px] font-mono-num font-medium ${priorityMeta.badgeClass}`}
            >
              {priorityMeta.label}
            </span>
            <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[1px] text-[#b5bece]">
              {TODO_CATEGORY_LABELS[todo.category]}
            </span>
            <span
              className={`rounded border px-1.5 py-[1px] font-medium ${costMeta.badgeClass}`}
            >
              {costMeta.label}
            </span>
            {todo.pomodoroCount > 0 && (
              <span
                title={`该任务已使用 ${todo.pomodoroCount} 个番茄钟，累计专注 ${todo.pomodoroMinutes} 分钟`}
                className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/12 px-1.5 py-[1px] font-mono-num font-medium text-rose-300"
              >
                <Flame className="h-3 w-3 shrink-0 text-rose-400" />
                <span>{todo.pomodoroCount} 番茄</span>
                {todo.pomodoroMinutes > 0 && (
                  <span className="text-rose-300/75">
                    · {todo.pomodoroMinutes}m
                  </span>
                )}
              </span>
            )}
            {todo.workspacePath ? (
              <span
                title={todo.workspacePath}
                className="inline-flex max-w-[200px] items-center gap-1 rounded border border-white/[0.07] bg-white/[0.025] px-1.5 py-[1px] font-mono-num text-[#98a2b3]"
              >
                <FolderOpen className="h-3 w-3 shrink-0 text-[#6d768a]" />
                <span className="truncate">
                  {getWorkspaceBasename(todo.workspacePath)}
                </span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleQuickAddDirectory()}
                title="为该任务添加工作目录"
                className="inline-flex items-center gap-1 rounded border border-dashed border-white/[0.1] bg-white/[0.015] px-1.5 py-[1px] text-[#7c8599] transition hover:border-emerald-500/35 hover:text-emerald-300"
              >
                <FolderPlus className="h-3 w-3 shrink-0" />
                <span>添加目录</span>
              </button>
            )}
            {dueInfo && (
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] font-mono-num ${
                  dueInfo.isOverdue
                    ? 'border-rose-500/30 bg-rose-500/12 text-rose-300'
                    : dueInfo.isToday
                      ? 'border-amber-500/30 bg-amber-500/12 text-amber-300'
                      : 'border-white/[0.07] bg-white/[0.025] text-[#8b95a8]'
                }`}
              >
                <Calendar className="h-3 w-3" />
                {dueInfo.label}
              </span>
            )}
          </div>

          {/* Inline Progress Notes ("随手记进展") drawer */}
          {showWorkLogs && (
            <div className="mt-2 rounded-lg border border-white/[0.08] bg-[#101319] p-2">
              <form
                onSubmit={handleSubmitWorkLog}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={workLogInput}
                  onChange={(e) => setWorkLogInput(e.target.value)}
                  placeholder="顺手记一句当前进展，按 Enter 保存…"
                  autoFocus
                  className="h-7 min-w-0 flex-1 rounded-md border border-white/[0.08] bg-[#15181f] px-2 text-[12px] text-[#edf0f7] placeholder-[#667085] outline-none focus:border-emerald-500/45"
                />
                <button
                  type="submit"
                  disabled={!workLogInput.trim() || savingWorkLog}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-emerald-500/90 px-2.5 text-[11.5px] font-medium text-[#07130c] transition hover:bg-emerald-400 disabled:opacity-45"
                >
                  <CornerDownLeft className="h-3 w-3" />
                  <span>{savingWorkLog ? '保存…' : '记录'}</span>
                </button>
              </form>

              {workLogs.length > 0 ? (
                <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto border-t border-white/[0.06] pt-1.5">
                  {workLogs.map((log) => (
                    <li
                      key={log.id}
                      className="group/log flex items-start justify-between gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-mono-num mr-2 text-[11px] text-[#737d91]">
                          {formatLocalDateTime(log.createdAt) || log.logDate}
                        </span>
                        <span className="break-words text-[#cfd5e2]">
                          {log.content}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void onDeleteWorkLog(log.id)}
                        title="删除该条进展"
                        aria-label="删除该条进展"
                        className="shrink-0 rounded p-0.5 text-[#6d768a] opacity-0 transition hover:bg-rose-500/15 hover:text-rose-300 group-hover/log:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 px-1 text-[11.5px] text-[#6d768a]">
                  还没有记录进展，随时记一句，晚上生成日报时会自动汇总
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

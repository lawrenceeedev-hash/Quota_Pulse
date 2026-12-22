import { useMemo, useState } from 'react';
import {
  Calendar,
  FileText,
  FolderOpen,
  ListTodo,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  CreateTodoInput,
  CreateWorkLogInput,
  PomodoroSettings,
  PomodoroTodayStats,
  TodoCategory,
  TodoCostTier,
  TodoItem,
  TodoPriority,
  UpdateTodoInput,
  WorkLogEntry,
} from '@quota/shared';
import type { PomodoroController } from '../hooks/usePomodoro';
import { TODO_CATEGORY_LABELS } from '../lib/format';
import { PomodoroPanel } from './PomodoroPanel';
import { TodoItemRow } from './TodoItemRow';

type TodoFilterTab = 'active' | 'all' | 'done';

interface TodoPanelProps {
  todos: TodoItem[];
  recentWorkLogs: WorkLogEntry[];
  settings: AppSettings;
  pomodoro: PomodoroController;
  pomodoroToday: PomodoroTodayStats;
  onUpdatePomodoroSettings: (patch: Partial<PomodoroSettings>) => Promise<void>;
  onCreateTodo: (input: CreateTodoInput) => Promise<TodoItem | null>;
  onUpdateTodo: (id: string, patch: UpdateTodoInput) => Promise<TodoItem | null>;
  onCycleTodoStatus: (todo: TodoItem) => void;
  onOpenInVscode: (dirPath: string) => void;
  onDeleteTodo: (id: string) => void;
  onAddWorkLog: (input: CreateWorkLogInput) => Promise<WorkLogEntry | null>;
  onDeleteWorkLog: (id: string) => Promise<boolean>;
}

export function TodoPanel({
  todos,
  recentWorkLogs,
  settings,
  pomodoro,
  pomodoroToday,
  onUpdatePomodoroSettings,
  onCreateTodo,
  onUpdateTodo,
  onCycleTodoStatus,
  onOpenInVscode,
  onDeleteTodo,
  onAddWorkLog,
  onDeleteWorkLog,
}: TodoPanelProps) {
  const [filterTab, setFilterTab] = useState<TodoFilterTab>('active');
  const [searchQuery, setSearchQuery] = useState('');

  // Quick-add form state
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TodoPriority>('p2');
  const [costTier, setCostTier] = useState<TodoCostTier>('medium');
  const [category, setCategory] = useState<TodoCategory>('fullstack');
  const [workspacePath, setWorkspacePath] = useState('');
  const [notes, setNotes] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [showExtraFields, setShowExtraFields] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isElectron = Boolean(window.desktopApi?.isElectron);

  const workLogsByTodoId = useMemo(() => {
    const map = new Map<string, WorkLogEntry[]>();
    for (const log of recentWorkLogs) {
      if (!log.todoId) continue;
      const list = map.get(log.todoId);
      if (list) list.push(log);
      else map.set(log.todoId, [log]);
    }
    return map;
  }, [recentWorkLogs]);

  const counts = useMemo(() => {
    let active = 0;
    let done = 0;
    for (const t of todos) {
      if (t.status === 'done') done += 1;
      else active += 1;
    }
    return { active, done, all: todos.length };
  }, [todos]);

  const filteredTodos = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return todos.filter((todo) => {
      if (filterTab === 'active' && todo.status === 'done') return false;
      if (filterTab === 'done' && todo.status !== 'done') return false;

      if (query) {
        const inTitle = todo.title.toLowerCase().includes(query);
        const inNotes = todo.notes.toLowerCase().includes(query);
        const inPath = (todo.workspacePath ?? '').toLowerCase().includes(query);
        if (!inTitle && !inNotes && !inPath) return false;
      }

      return true;
    });
  }, [filterTab, searchQuery, todos]);

  const handlePickDirectory = async () => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron) return;
    try {
      const picked = await bridge.pickDirectory(workspacePath || undefined);
      if (picked) setWorkspacePath(picked);
    } catch {
      // ignore cancel
    }
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const created = await onCreateTodo({
      title: trimmed,
      notes: notes.trim() || undefined,
      priority,
      costTier,
      category,
      workspacePath: workspacePath.trim() || null,
      dueDate: dueDate || null,
    });
    setSubmitting(false);
    if (created) {
      setTitle('');
      setWorkspacePath('');
      setNotes('');
      setDueDate('');
      setShowExtraFields(false);
    }
  };

  return (
    <section className="flex min-h-0 flex-col p-3.5">
      {/* Header */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListTodo className="h-4 w-4 text-emerald-400" />
          <h2 className="text-[13px] font-semibold tracking-tight text-[#edf0f7]">
            任务清单与 TODO
          </h2>
          <span className="font-mono-num rounded bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-[#8b95a8]">
            {counts.active} 进行中 / 待办
          </span>
        </div>

        {/* Search input */}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-[#667085]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索任务或目录..."
            className="h-7 w-40 rounded-md border border-white/[0.08] bg-[#15181f] pr-6 pl-7 text-[12px] text-[#d4d9e5] placeholder-[#667085] outline-none transition focus:w-52 focus:border-white/[0.2]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="清空搜索"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 text-[#667085] hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Pomodoro Timer linked with Todo List */}
      <PomodoroPanel
        pomodoro={pomodoro}
        todos={todos}
        settings={settings.pomodoro}
        todayStats={pomodoroToday}
        onUpdatePomodoroSettings={onUpdatePomodoroSettings}
      />

      {/* Quick-add bar */}
      <form
        onSubmit={handleQuickAdd}
        className="mb-3 rounded-xl border border-white/[0.09] bg-[#15181f] p-2.5 transition focus-within:border-emerald-500/40"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="输入新任务，按 Enter 添加…"
            className="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-[13px] text-[#edf0f7] placeholder-[#667085] outline-none"
          />
          <button
            type="submit"
            disabled={!title.trim() || submitting}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-emerald-500 px-2.5 text-[12px] font-semibold text-[#06130c] transition hover:bg-emerald-400 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2.5} />
            添加
          </button>
        </div>

        {/* Inline compact selectors: Priority + Category + Difficulty */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as TodoPriority)}
              aria-label="优先级"
              className="h-6 rounded border border-white/[0.08] bg-[#101319] px-1.5 font-mono-num text-[#d4d9e5] outline-none focus:border-emerald-500/40"
            >
              <option value="p0">P0</option>
              <option value="p1">P1</option>
              <option value="p2">P2</option>
              <option value="p3">P3</option>
            </select>

            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as TodoCategory)}
              aria-label="任务类型"
              className="h-6 rounded border border-white/[0.08] bg-[#101319] px-1.5 text-[#d4d9e5] outline-none focus:border-emerald-500/40"
            >
              {(Object.keys(TODO_CATEGORY_LABELS) as TodoCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {TODO_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>

            <div
              title="任务难度（低 / 中 / 高）"
              className="inline-flex overflow-hidden rounded border border-white/[0.08] bg-[#101319]"
            >
              {(
                [
                  ['light', '低'],
                  ['medium', '中'],
                  ['heavy', '高'],
                ] as const
              ).map(([tier, label]) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setCostTier(tier)}
                  className={`px-2 py-0.5 text-[11.5px] font-medium transition ${
                    costTier === tier
                      ? tier === 'heavy'
                        ? 'bg-amber-500/25 text-amber-200'
                        : 'bg-emerald-500/22 text-emerald-200'
                      : 'text-[#7e8799] hover:text-[#cfd5e2]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowExtraFields((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] transition ${
              showExtraFields || notes || dueDate
                ? 'bg-white/[0.07] text-[#e8ebf2]'
                : 'text-[#7c8599] hover:bg-white/[0.04] hover:text-[#cfd5e2]'
            }`}
          >
            <FileText className="h-3 w-3" />
            备注 / 截止
          </button>
        </div>

        {/* Compact Workspace Directory row */}
        <div className="mt-2 flex items-center gap-1.5 border-t border-white/[0.06] pt-2">
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#667085]" />
          <input
            type="text"
            value={workspacePath}
            onChange={(e) => setWorkspacePath(e.target.value)}
            placeholder="工作目录路径（可选，如 D:\workspace\project，保存后可一键用 VS Code 打开）"
            className="h-6 min-w-0 flex-1 bg-transparent font-mono-num text-[11.5px] text-[#cfd5e2] placeholder-[#5c6578] outline-none"
          />
          {workspacePath && (
            <button
              type="button"
              onClick={() => setWorkspacePath('')}
              title="清空目录"
              aria-label="清空目录"
              className="rounded p-0.5 text-[#667085] hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          {isElectron && (
            <button
              type="button"
              onClick={() => void handlePickDirectory()}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-white/[0.08] bg-[#101319] px-2 text-[11.5px] text-[#b5bece] transition hover:border-white/[0.2] hover:text-white"
            >
              选择目录
            </button>
          )}
        </div>

        {showExtraFields && (
          <div className="mt-2 flex flex-col gap-2 border-t border-white/[0.06] pt-2 sm:flex-row">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="补充备注（可选）"
              className="h-7 flex-1 rounded border border-white/[0.08] bg-[#101319] px-2 text-[12px] text-[#d4d9e5] placeholder-[#667085] outline-none focus:border-emerald-500/40"
            />
            <div className="flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-[#667085]" />
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="h-7 rounded border border-white/[0.08] bg-[#101319] px-2 font-mono-num text-[12px] text-[#d4d9e5] outline-none focus:border-emerald-500/40"
              />
            </div>
          </div>
        )}
      </form>

      {/* Filter Tabs */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#15181f] p-0.5 text-[12px]">
          {(
            [
              ['active', '待办 & 进行中', counts.active],
              ['all', '全部', counts.all],
              ['done', '已完成', counts.done],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                filterTab === key
                  ? 'bg-[#222735] text-white'
                  : 'text-[#8b95a8] hover:text-[#d4d9e5]'
              }`}
            >
              <span>{label}</span>
              <span className="font-mono-num text-[11px] text-[#7c8599]">
                {count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Todo list */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
        {filteredTodos.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#15181f]/50 px-4 py-10 text-center">
            <p className="text-[13px] font-medium text-[#98a2b3]">
              {todos.length === 0
                ? '还没有任务，先在上方添加一条试试'
                : '当前筛选条件下暂无任务'}
            </p>
            <p className="mt-1 text-[12px] text-[#667085]">
              添加后可随时编辑状态、工作目录与备注，并一键绑定番茄钟专注统计
            </p>
          </div>
        ) : (
          filteredTodos.map((todo) => {
            const isSelected = pomodoro.selectedTodoId === todo.id;
            const isWorkMode = pomodoro.mode === 'work';
            const isRunningForThis =
              isSelected && isWorkMode && pomodoro.phase === 'running';
            const isPausedForThis =
              isSelected && isWorkMode && pomodoro.phase === 'paused';
            return (
              <TodoItemRow
                key={todo.id}
                todo={todo}
                workLogs={workLogsByTodoId.get(todo.id) ?? []}
                isPomodoroSelected={isSelected}
                isPomodoroRunning={isRunningForThis}
                isPomodoroPaused={isPausedForThis}
                pomodoroRemainingLabel={
                  isRunningForThis || isPausedForThis
                    ? pomodoro.formattedTime
                    : undefined
                }
                onStartPomodoro={pomodoro.startForTodo}
                onCycleStatus={onCycleTodoStatus}
                onUpdate={onUpdateTodo}
                onOpenInVscode={onOpenInVscode}
                onDelete={onDeleteTodo}
                onAddWorkLog={onAddWorkLog}
                onDeleteWorkLog={onDeleteWorkLog}
              />
            );
          })
        )}
      </div>
    </section>
  );
}

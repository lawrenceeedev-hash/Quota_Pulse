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
  ChannelLoadSummary,
  CreateTodoInput,
  CreateWorkLogInput,
  ModelCatalogEntry,
  PomodoroSettings,
  PomodoroTodayStats,
  QuotaSnapshot,
  TodoCategory,
  TodoCostTier,
  TodoItem,
  TodoPriority,
  TodoRecommendation,
  UpdateTodoInput,
  WorkLogEntry,
} from '@quota/shared';
import type { PomodoroController } from '../hooks/usePomodoro';
import {
  TODO_CATEGORY_LABELS,
  formatPercent,
  getPercentTextClass,
  getWeeklyAndFiveHourWindows,
} from '../lib/format';
import { PomodoroPanel } from './PomodoroPanel';
import { TodoItemRow } from './TodoItemRow';

type TodoFilterTab = 'active' | 'all' | 'done';

interface TodoPanelProps {
  todos: TodoItem[];
  recentWorkLogs: WorkLogEntry[];
  snapshots: QuotaSnapshot[];
  recommendations: Record<string, TodoRecommendation>;
  channelLoads: ChannelLoadSummary[];
  modelCatalog: ModelCatalogEntry[];
  settings: AppSettings;
  pomodoro: PomodoroController;
  pomodoroToday: PomodoroTodayStats;
  selectedProviderFilter: string | null;
  onUpdatePomodoroSettings: (patch: Partial<PomodoroSettings>) => Promise<void>;
  onToggleProviderFilter: (providerId: string) => void;
  onCreateTodo: (input: CreateTodoInput) => Promise<TodoItem | null>;
  onUpdateTodo: (id: string, patch: UpdateTodoInput) => Promise<TodoItem | null>;
  onCycleTodoStatus: (todo: TodoItem) => void;
  onAdoptRecommendation: (
    todoId: string,
    modelId: string,
    modelName: string,
    providerId: string,
  ) => void;
  onOpenInVscode: (dirPath: string) => void;
  onDeleteTodo: (id: string) => void;
  onAddWorkLog: (input: CreateWorkLogInput) => Promise<WorkLogEntry | null>;
  onDeleteWorkLog: (id: string) => Promise<boolean>;
}

export function TodoPanel({
  todos,
  recentWorkLogs,
  snapshots,
  recommendations,
  channelLoads,
  modelCatalog,
  settings,
  pomodoro,
  pomodoroToday,
  selectedProviderFilter,
  onUpdatePomodoroSettings,
  onToggleProviderFilter,
  onCreateTodo,
  onUpdateTodo,
  onCycleTodoStatus,
  onAdoptRecommendation,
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
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [workspacePath, setWorkspacePath] = useState('');
  const [notes, setNotes] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [showExtraFields, setShowExtraFields] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isElectron = Boolean(window.desktopApi?.isElectron);

  const snapshotsById = useMemo(() => {
    const map = new Map<string, QuotaSnapshot>();
    for (const snap of snapshots) {
      map.set(snap.providerId, snap);
    }
    return map;
  }, [snapshots]);

  const modelsById = useMemo(() => {
    const map = new Map<string, ModelCatalogEntry>();
    for (const m of modelCatalog) {
      map.set(m.id, m);
    }
    return map;
  }, [modelCatalog]);

  const loadsById = useMemo(() => {
    const map = new Map<string, ChannelLoadSummary>();
    for (const load of channelLoads) {
      map.set(load.providerId, load);
    }
    return map;
  }, [channelLoads]);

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

      if (selectedProviderFilter) {
        const rec = recommendations[todo.id];
        const boundModel = todo.preferredModel
          ? modelsById.get(todo.preferredModel)
          : undefined;
        const effectiveProvider =
          todo.assignedProviderId ?? boundModel?.providerId ?? null;
        const matchesAssigned = effectiveProvider === selectedProviderFilter;
        const matchesRecommended =
          effectiveProvider === null &&
          rec?.recommendedProviderId === selectedProviderFilter;
        if (!matchesAssigned && !matchesRecommended) return false;
      }

      if (query) {
        const inTitle = todo.title.toLowerCase().includes(query);
        const inNotes = todo.notes.toLowerCase().includes(query);
        const inPath = (todo.workspacePath ?? '').toLowerCase().includes(query);
        if (!inTitle && !inNotes && !inPath) return false;
      }

      return true;
    });
  }, [
    filterTab,
    modelsById,
    recommendations,
    searchQuery,
    selectedProviderFilter,
    todos,
  ]);

  const selectedProviderSnap = selectedProviderFilter
    ? snapshotsById.get(selectedProviderFilter) ?? null
    : null;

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
    const chosenModel = selectedModelId ? modelsById.get(selectedModelId) : undefined;
    const created = await onCreateTodo({
      title: trimmed,
      notes: notes.trim() || undefined,
      priority,
      costTier,
      category,
      preferredModel: chosenModel ? chosenModel.id : null,
      assignedProviderId: chosenModel ? chosenModel.providerId : null,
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
            任务调度与 TODO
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
              className="absolute top-1/2 right-1.5 -translate-y-1/2 text-[#667085] hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Top Channel Load Strip */}
      {snapshots.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {snapshots
            .filter((s) => s.enabled)
            .map((snap) => {
              const load = loadsById.get(snap.providerId);
              const { weekly, fiveHour, fallback } =
                getWeeklyAndFiveHourWindows(snap);
              const mainWin = weekly ?? fallback;
              const activeCount = load?.todoCount ?? 0;
              const heavyCount = load?.heavyCount ?? 0;
              const isSelected = selectedProviderFilter === snap.providerId;
              const mainPctClass = getPercentTextClass(
                mainWin?.remainingPercent,
                settings.warningThresholdPercent,
                settings.criticalThresholdPercent,
              );
              const fiveHourRem = fiveHour?.remainingPercent;
              const fiveHourPctClass =
                fiveHourRem === null || fiveHourRem === undefined
                  ? 'text-zinc-400'
                  : fiveHourRem <= settings.criticalThresholdPercent
                    ? 'text-rose-400'
                    : fiveHourRem <= settings.warningThresholdPercent
                      ? 'text-amber-300'
                      : 'text-sky-400';
              const quotaTooltip = [
                weekly ? `每周剩余 ${formatPercent(weekly.remainingPercent)}` : null,
                fiveHour ? `5h 剩余 ${formatPercent(fiveHour.remainingPercent)}` : null,
              ]
                .filter(Boolean)
                .join(' · ');

              return (
                <button
                  key={snap.providerId}
                  type="button"
                  onClick={() => onToggleProviderFilter(snap.providerId)}
                  title={`点击按 ${snap.name} 筛选${quotaTooltip ? ` · ${quotaTooltip}` : ''} · 当前排期 ${activeCount} 项（高难度 ${heavyCount} 项）`}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition ${
                    isSelected
                      ? 'border-emerald-500/45 bg-emerald-500/14 text-white'
                      : 'border-white/[0.08] bg-[#15181f] text-[#c7cddb] hover:border-white/[0.18] hover:bg-[#1b1f29]'
                  }`}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: snap.accentColor || '#34d399' }}
                  />
                  <span className="max-w-[110px] truncate font-medium">
                    {snap.name}
                  </span>

                  {/* Primary: Weekly quota */}
                  <span className="inline-flex items-baseline gap-0.5 font-mono-num">
                    {weekly && (
                      <span className="text-[10.5px] text-[#7c8599]">周</span>
                    )}
                    <span className={`font-semibold ${mainPctClass}`}>
                      {formatPercent(mainWin?.remainingPercent)}
                    </span>
                  </span>

                  {/* Secondary: 5h quota right after weekly */}
                  {fiveHour && fiveHour !== mainWin && (
                    <span className="inline-flex items-baseline gap-0.5 font-mono-num text-[11px] text-[#7c8599]">
                      <span>·</span>
                      <span className="text-[10.5px]">5h</span>
                      <span className={`font-medium opacity-85 ${fiveHourPctClass}`}>
                        {formatPercent(fiveHour.remainingPercent)}
                      </span>
                    </span>
                  )}

                  <span className="h-3 w-px bg-white/[0.08]" />
                  <span className="font-mono-num text-[11.5px] text-[#98a2b3]">
                    {activeCount} 项
                  </span>
                  {heavyCount > 0 && (
                    <span className="font-mono-num rounded bg-amber-500/15 px-1 py-[0.5px] text-[10.5px] font-medium text-amber-300">
                      高×{heavyCount}
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      )}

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
            placeholder="输入新任务，按 Enter 添加并获取评测推荐模型…"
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

        {/* Inline compact selectors: Priority + Difficulty (低/中/高) + Category (3类) + Model */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
            {/* Priority */}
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

            {/* Category (材料撰写 / 方法科研 / 前后端开发) */}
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

            {/* Difficulty segmented pills (低 / 中 / 高) */}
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

            {/* Preferred Model selector */}
            <select
              value={selectedModelId}
              onChange={(e) => setSelectedModelId(e.target.value)}
              aria-label="指定模型"
              className="h-6 max-w-[190px] rounded border border-white/[0.08] bg-[#101319] px-1.5 text-[#d4d9e5] outline-none focus:border-emerald-500/40"
            >
              <option value="">自动推荐模型</option>
              {modelCatalog.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.providerName})
                </option>
              ))}
            </select>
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

      {/* Filter Tabs + Provider Filter Chip */}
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

        {selectedProviderSnap && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-0.5 text-[11.5px] text-emerald-200">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: selectedProviderSnap.accentColor }}
            />
            仅看：{selectedProviderSnap.name}
            <button
              type="button"
              onClick={() => onToggleProviderFilter(selectedProviderSnap.providerId)}
              className="rounded-full p-0.5 hover:bg-emerald-500/25"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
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
              系统会结合任务类型（材料撰写 / 方法科研 / 前后端开发）、难度与实时额度，为每条任务推荐最合适的具体模型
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
                recommendation={recommendations[todo.id]}
                workLogs={workLogsByTodoId.get(todo.id) ?? []}
                snapshotsById={snapshotsById}
                modelCatalog={modelCatalog}
                modelsById={modelsById}
                settings={settings}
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
                onAdoptRecommendation={onAdoptRecommendation}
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

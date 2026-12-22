import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Code2,
  CornerDownLeft,
  Disc,
  Flame,
  FolderOpen,
  MessageSquarePlus,
  Pause,
  Pencil,
  Sparkles,
  Timer,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  CreateWorkLogInput,
  ModelCatalogEntry,
  QuotaSnapshot,
  TodoCategory,
  TodoCostTier,
  TodoItem,
  TodoPriority,
  TodoRecommendation,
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
  formatPercent,
  getPercentTextClass,
  getPrimaryWindow,
  getWorkspaceBasename,
} from '../lib/format';
import { formatCountdown, useLiveNow } from '../hooks/useLiveCountdown';

interface TodoItemRowProps {
  todo: TodoItem;
  recommendation?: TodoRecommendation;
  workLogs: WorkLogEntry[];
  snapshotsById: Map<string, QuotaSnapshot>;
  modelCatalog: ModelCatalogEntry[];
  modelsById: Map<string, ModelCatalogEntry>;
  settings: AppSettings;
  isPomodoroSelected: boolean;
  isPomodoroRunning: boolean;
  isPomodoroPaused: boolean;
  pomodoroRemainingLabel?: string;
  onStartPomodoro: (todo: TodoItem) => void;
  onCycleStatus: (todo: TodoItem) => void;
  onUpdate: (id: string, patch: UpdateTodoInput) => Promise<TodoItem | null>;
  onAdoptRecommendation: (
    todoId: string,
    modelId: string,
    modelName: string,
    providerId: string,
  ) => void;
  onOpenInVscode: (dirPath: string) => void;
  onDelete: (id: string) => void;
  onAddWorkLog: (input: CreateWorkLogInput) => Promise<WorkLogEntry | null>;
  onDeleteWorkLog: (id: string) => Promise<boolean>;
}

export function TodoItemRow({
  todo,
  recommendation,
  workLogs,
  snapshotsById,
  modelCatalog,
  modelsById,
  settings,
  isPomodoroSelected,
  isPomodoroRunning,
  isPomodoroPaused,
  pomodoroRemainingLabel,
  onStartPomodoro,
  onCycleStatus,
  onUpdate,
  onAdoptRecommendation,
  onOpenInVscode,
  onDelete,
  onAddWorkLog,
  onDeleteWorkLog,
}: TodoItemRowProps) {
  const [editing, setEditing] = useState(false);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const [showWorkLogs, setShowWorkLogs] = useState(false);
  const [workLogInput, setWorkLogInput] = useState('');
  const [savingWorkLog, setSavingWorkLog] = useState(false);

  // Edit form state
  const [editTitle, setEditTitle] = useState(todo.title);
  const [editNotes, setEditNotes] = useState(todo.notes);
  const [editPriority, setEditPriority] = useState<TodoPriority>(todo.priority);
  const [editCostTier, setEditCostTier] = useState<TodoCostTier>(todo.costTier);
  const [editCategory, setEditCategory] = useState<TodoCategory>(todo.category);
  const [editModelId, setEditModelId] = useState<string>(todo.preferredModel ?? '');
  const [editWorkspacePath, setEditWorkspacePath] = useState<string>(
    todo.workspacePath ?? '',
  );
  const [editDueDate, setEditDueDate] = useState<string>(todo.dueDate ?? '');
  const [saving, setSaving] = useState(false);

  const nowMs = useLiveNow();
  const isElectron = Boolean(window.desktopApi?.isElectron);

  const priorityMeta = TODO_PRIORITY_META[todo.priority];
  const costMeta = TODO_COST_META[todo.costTier];
  const dueInfo = formatDueDate(todo.dueDate);
  const isDone = todo.status === 'done';

  const boundModel = todo.preferredModel
    ? modelsById.get(todo.preferredModel) ?? null
    : null;
  const effectiveBoundProviderId =
    todo.assignedProviderId ?? boundModel?.providerId ?? null;
  const hasManualBinding = Boolean(todo.preferredModel || todo.assignedProviderId);

  const assignedSnapshot = effectiveBoundProviderId
    ? snapshotsById.get(effectiveBoundProviderId) ?? null
    : null;
  const assignedWindow = assignedSnapshot
    ? getPrimaryWindow(assignedSnapshot, boundModel?.windowGroup)
    : null;

  const recommendedSnapshot = recommendation
    ? snapshotsById.get(recommendation.recommendedProviderId) ?? null
    : null;
  const recommendedWindow = recommendedSnapshot
    ? getPrimaryWindow(recommendedSnapshot, recommendation?.recommendedWindowGroup)
    : null;

  const assignedIsStrained =
    hasManualBinding &&
    (Boolean(recommendation?.warning) ||
      (assignedWindow?.remainingPercent !== null &&
        assignedWindow?.remainingPercent !== undefined &&
        assignedWindow.remainingPercent <= settings.criticalThresholdPercent));

  const switchTarget =
    recommendation &&
    (recommendation.recommendedModelId !== todo.preferredModel ||
      recommendation.recommendedProviderId !== effectiveBoundProviderId)
      ? {
          modelId: recommendation.recommendedModelId,
          modelName: recommendation.recommendedModelName,
          providerId: recommendation.recommendedProviderId,
        }
      : recommendation?.alternatives.find(
          (alt) => alt.modelId !== todo.preferredModel,
        )
        ? (() => {
            const alt = recommendation.alternatives.find(
              (a) => a.modelId !== todo.preferredModel,
            )!;
            return {
              modelId: alt.modelId,
              modelName: alt.modelName,
              providerId: alt.providerId,
            };
          })()
        : null;

  const startEditing = () => {
    setEditTitle(todo.title);
    setEditNotes(todo.notes);
    setEditPriority(todo.priority);
    setEditCostTier(todo.costTier);
    setEditCategory(todo.category);
    setEditModelId(todo.preferredModel ?? '');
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

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = editTitle.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const chosenModel = editModelId ? modelsById.get(editModelId) : undefined;
    const updated = await onUpdate(todo.id, {
      title: trimmed,
      notes: editNotes.trim(),
      priority: editPriority,
      costTier: editCostTier,
      category: editCategory,
      preferredModel: chosenModel ? chosenModel.id : null,
      assignedProviderId: chosenModel ? chosenModel.providerId : null,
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
        className="surface-elevated space-y-2.5 rounded-xl border-emerald-500/35 p-3"
      >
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
          {isElectron && (
            <button
              type="button"
              onClick={() => void handlePickEditDir()}
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-white/[0.09] bg-[#15181f] px-2 text-[11.5px] text-[#c7cddb] hover:border-white/[0.2] hover:text-white"
            >
              选择目录
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <select
            value={editPriority}
            onChange={(e) => setEditPriority(e.target.value as TodoPriority)}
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
            className="h-7 rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[#d4d9e5] outline-none"
          >
            <option value="light">低难度</option>
            <option value="medium">中难度</option>
            <option value="heavy">高难度</option>
          </select>

          <select
            value={editModelId}
            onChange={(e) => setEditModelId(e.target.value)}
            className="h-7 max-w-[210px] rounded-md border border-white/[0.09] bg-[#101319] px-2 text-[#d4d9e5] outline-none"
          >
            <option value="">自动推荐模型</option>
            {modelCatalog.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.providerName})
              </option>
            ))}
          </select>

          <input
            type="date"
            value={editDueDate}
            onChange={(e) => setEditDueDate(e.target.value)}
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
            保存
          </button>
        </div>
      </form>
    );
  }

  return (
    <div
      className={`group surface-card rounded-xl px-3 py-2.5 ${
        isDone ? 'opacity-60' : ''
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
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${priorityMeta.dotClass}`}
                  title={`优先级 ${priorityMeta.label}`}
                />
                <span
                  onDoubleClick={startEditing}
                  className={`cursor-text text-[13px] font-medium leading-snug ${
                    isDone ? 'text-[#7e8799] line-through' : 'text-[#edf0f7]'
                  }`}
                >
                  {todo.title}
                </span>

                {todo.status === 'in_progress' && (
                  <span className="rounded border border-sky-500/30 bg-sky-500/12 px-1.5 py-[1px] text-[11px] font-medium text-sky-300">
                    进行中
                  </span>
                )}
              </div>

              {todo.notes && (
                <p className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-[#7f899d]">
                  {todo.notes}
                </p>
              )}
            </div>

            {/* Actions: Pomodoro + Progress note + VS Code button + hover edit/delete */}
            <div className="flex shrink-0 items-center gap-1">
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

              <div className="flex items-center gap-0.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                <button
                  type="button"
                  onClick={startEditing}
                  title="编辑任务"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-[#7c8599] hover:bg-white/[0.06] hover:text-white"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(todo.id)}
                  title="删除任务"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-[#7c8599] hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Metadata pills row: Priority, Category, Difficulty, Workspace dir, Due date */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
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
            {todo.workspacePath && (
              <span
                title={todo.workspacePath}
                className="inline-flex max-w-[200px] items-center gap-1 rounded border border-white/[0.07] bg-white/[0.025] px-1.5 py-[1px] font-mono-num text-[#98a2b3]"
              >
                <FolderOpen className="h-3 w-3 shrink-0 text-[#6d768a]" />
                <span className="truncate">
                  {getWorkspaceBasename(todo.workspacePath)}
                </span>
              </span>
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

          {/* Model Recommendation / Selection Strip for active todos */}
          {!isDone && (
            <div className="mt-2">
              {!hasManualBinding ? (
                recommendation ? (
                  <div className="rounded-lg border border-white/[0.07] bg-[#101319] px-2.5 py-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[12px]">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span className="text-[#8b95a8]">推荐模型</span>
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            backgroundColor:
                              recommendedSnapshot?.accentColor || '#34d399',
                          }}
                        />
                        <span className="font-semibold text-[#edf0f7]">
                          {recommendation.recommendedModelName}
                        </span>
                        <span className="text-[11.5px] text-[#7c8599]">
                          ({recommendation.recommendedProviderName}
                          {recommendation.recommendedWindowGroup
                            ? ` · ${recommendation.recommendedWindowGroup}`
                            : ''}
                          )
                        </span>

                        {recommendedWindow && (
                          <span className="font-mono-num text-[11.5px] text-[#98a2b3]">
                            · 剩{' '}
                            <span
                              className={getPercentTextClass(
                                recommendedWindow.remainingPercent,
                                settings.warningThresholdPercent,
                                settings.criticalThresholdPercent,
                              )}
                            >
                              {formatPercent(recommendedWindow.remainingPercent)}
                            </span>
                            {recommendedWindow.resetsAt && (
                              <span className="text-[#737d91]">
                                {' '}
                                ({formatCountdown(recommendedWindow.resetsAt, nowMs)})
                              </span>
                            )}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {recommendation.alternatives.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowAlternatives((v) => !v)}
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[#8b95a8] transition hover:bg-white/[0.06] hover:text-white"
                          >
                            备选
                            <ChevronDown
                              className={`h-3 w-3 transition-transform ${
                                showAlternatives ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onAdoptRecommendation(
                              todo.id,
                              recommendation.recommendedModelId,
                              recommendation.recommendedModelName,
                              recommendation.recommendedProviderId,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/14 px-2 py-0.5 text-[11.5px] font-medium text-emerald-300 transition hover:bg-emerald-500/24"
                        >
                          <Check className="h-3 w-3" />
                          采纳
                        </button>
                      </div>
                    </div>

                    {recommendation.reason && (
                      <p className="mt-1 text-[11.5px] text-[#7c8599]">
                        {recommendation.reason}
                      </p>
                    )}

                    {/* Expandable alternative models */}
                    {showAlternatives && recommendation.alternatives.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-white/[0.06] pt-1.5">
                        {recommendation.alternatives.map((alt) => {
                          const altSnap = snapshotsById.get(alt.providerId);
                          const altWin = altSnap
                            ? getPrimaryWindow(altSnap, alt.windowGroup)
                            : null;
                          return (
                            <div
                              key={alt.modelId}
                              className="flex items-center justify-between gap-2 rounded bg-white/[0.02] px-2 py-1 text-[11.5px]"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor:
                                      altSnap?.accentColor || '#98a2b3',
                                  }}
                                />
                                <span className="shrink-0 font-medium text-[#d4d9e5]">
                                  {alt.modelName}
                                </span>
                                <span className="shrink-0 text-[11px] text-[#737d91]">
                                  {alt.providerName}
                                </span>
                                {altWin?.remainingPercent !== null &&
                                  altWin?.remainingPercent !== undefined && (
                                    <span className="shrink-0 font-mono-num text-[11px] text-[#98a2b3]">
                                      {formatPercent(altWin.remainingPercent)}
                                    </span>
                                  )}
                                <span className="truncate text-[11px] text-[#6d768a]">
                                  {alt.reason}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  onAdoptRecommendation(
                                    todo.id,
                                    alt.modelId,
                                    alt.modelName,
                                    alt.providerId,
                                  );
                                  setShowAlternatives(false);
                                }}
                                className="shrink-0 rounded border border-white/[0.1] px-1.5 py-0.5 text-[11px] text-[#b9c1d1] hover:border-emerald-500/40 hover:text-emerald-300"
                              >
                                选用
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null
              ) : (
                /* Manually selected model state */
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#101319] px-2.5 py-1.5 text-[12px]">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor:
                            assignedSnapshot?.accentColor || '#667085',
                        }}
                      />
                      <span className="text-[#8b95a8]">已选模型</span>
                      <span className="font-semibold text-[#edf0f7]">
                        {boundModel?.name ??
                          todo.preferredModel ??
                          assignedSnapshot?.name ??
                          todo.assignedProviderId}
                      </span>
                      {assignedSnapshot && (
                        <span className="text-[11.5px] text-[#7c8599]">
                          ({assignedSnapshot.name}
                          {boundModel?.windowGroup
                            ? ` · ${boundModel.windowGroup}`
                            : ''}
                          )
                        </span>
                      )}

                      {assignedWindow && (
                        <span className="inline-flex items-center gap-1.5 font-mono-num text-[11.5px]">
                          <span
                            className={`font-semibold ${getPercentTextClass(
                              assignedWindow.remainingPercent,
                              settings.warningThresholdPercent,
                              settings.criticalThresholdPercent,
                            )}`}
                          >
                            {formatPercent(assignedWindow.remainingPercent)}
                          </span>
                          {assignedWindow.resetsAt && (
                            <span className="inline-flex items-center gap-0.5 text-[#737d91]">
                              <Clock className="h-3 w-3" />
                              {formatCountdown(assignedWindow.resetsAt, nowMs)}
                            </span>
                          )}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        void onUpdate(todo.id, {
                          preferredModel: null,
                          assignedProviderId: null,
                        })
                      }
                      title="取消手动指定，恢复自动模型推荐"
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#7c8599] transition hover:bg-white/[0.06] hover:text-[#d4d9e5]"
                    >
                      <Unlock className="h-3 w-3" />
                      自动
                    </button>
                  </div>

                  {/* Warning if selected model's quota bucket is strained */}
                  {assignedIsStrained && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.09] px-2.5 py-1.5 text-[11.5px] text-amber-200">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span className="truncate">
                          {recommendation?.warning ||
                            `当前模型额度紧张${switchTarget ? `，建议切换为 ${switchTarget.modelName}` : ''}`}
                        </span>
                      </div>
                      {switchTarget && (
                        <button
                          type="button"
                          onClick={() =>
                            onAdoptRecommendation(
                              todo.id,
                              switchTarget.modelId,
                              switchTarget.modelName,
                              switchTarget.providerId,
                            )
                          }
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-100 transition hover:bg-amber-500/30"
                        >
                          <ArrowRightLeft className="h-3 w-3" />
                          切至 {switchTarget.modelName}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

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
                        className="shrink-0 rounded p-0.5 text-[#6d768a] opacity-0 transition hover:bg-rose-500/15 hover:text-rose-300 group-hover/log:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 px-0.5 text-[11.5px] text-[#6d768a]">
                  暂无进展记录，记下的内容会自动汇总进日报与周报。
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Code2,
  Disc,
  Flame,
  Pause,
  Play,
  Plus,
  Timer,
  X,
} from 'lucide-react';
import type { CreateTodoInput, TodoItem } from '@quota/shared';
import type { PomodoroController } from '../hooks/usePomodoro';
import { TODO_PRIORITY_META, TODO_STATUS_LABELS } from '../lib/format';

interface MiniTodoViewProps {
  todos: TodoItem[];
  pomodoro: PomodoroController;
  onCreateTodo: (input: CreateTodoInput) => Promise<TodoItem | null>;
  onCycleTodoStatus: (todo: TodoItem) => void;
  onOpenInVscode: (dirPath: string) => void;
}

export function MiniTodoView({
  todos,
  pomodoro,
  onCreateTodo,
  onCycleTodoStatus,
  onOpenInVscode,
}: MiniTodoViewProps) {
  const [filter, setFilter] = useState<'active' | 'done'>('active');
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [adding, setAdding] = useState(false);

  const counts = useMemo(() => {
    let active = 0;
    let done = 0;
    for (const t of todos) {
      if (t.status === 'done') done += 1;
      else active += 1;
    }
    return { active, done };
  }, [todos]);

  const visibleTodos = useMemo(
    () =>
      todos.filter((t) =>
        filter === 'active' ? t.status !== 'done' : t.status === 'done',
      ),
    [filter, todos],
  );

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    const created = await onCreateTodo({ title: trimmed });
    setAdding(false);
    if (created) {
      setNewTitle('');
      setFilter('active');
      setShowAdd(false);
    }
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0d0f13]">
      {/* Ultra-slim control strip */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-white/[0.06] bg-[#12151c] px-2 py-1">
        <div className="inline-flex items-center rounded bg-[#0d0f13] p-0.5 text-[10.5px]">
          <button
            type="button"
            onClick={() => setFilter('active')}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              filter === 'active'
                ? 'bg-[#222735] text-[#edf0f7]'
                : 'text-[#7c8599] hover:text-[#cfd5e2]'
            }`}
          >
            待办 <span className="font-mono-num">{counts.active}</span>
          </button>
          <button
            type="button"
            onClick={() => setFilter('done')}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              filter === 'done'
                ? 'bg-[#222735] text-[#edf0f7]'
                : 'text-[#7c8599] hover:text-[#cfd5e2]'
            }`}
          >
            已完成 <span className="font-mono-num">{counts.done}</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {pomodoro.phase === 'idle' && (
            <button
              type="button"
              onClick={pomodoro.toggleStartPause}
              title={`开始${pomodoro.mode === 'work' ? '专注' : '休息'}番茄钟 (${pomodoro.formattedTime})`}
              className="inline-flex h-5 items-center gap-1 rounded border border-white/[0.08] bg-[#15181f] px-1.5 font-mono-num text-[10.5px] text-[#98a2b3] transition hover:border-rose-500/40 hover:text-rose-200"
            >
              <Play className="h-2.5 w-2.5 fill-current text-rose-400" />
              <span>{pomodoro.formattedTime}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            aria-label={showAdd ? '收起快速添加' : '快速添加任务'}
            title={showAdd ? '收起快速添加' : '快速添加任务'}
            className={`inline-flex h-5 w-5 items-center justify-center rounded border transition ${
              showAdd
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-emerald-500/40 hover:text-emerald-300'
            }`}
          >
            {showAdd ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Collapsible 1-line quick add */}
      {showAdd && (
        <form
          onSubmit={handleQuickAdd}
          className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] bg-[#15181f] px-2 py-1"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="输入任务，Enter 添加…"
            autoFocus
            className="h-6 min-w-0 flex-1 bg-transparent text-[11.5px] text-[#edf0f7] placeholder-[#667085] outline-none"
          />
          <button
            type="submit"
            disabled={!newTitle.trim() || adding}
            className="h-5.5 shrink-0 rounded bg-emerald-500 px-2 text-[10.5px] font-semibold text-[#06130c] hover:bg-emerald-400 disabled:opacity-40"
          >
            添加
          </button>
        </form>
      )}

      {/* Ultra-compact task list */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {visibleTodos.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-3 py-6 text-center">
            <p className="text-[11.5px] text-[#7c8599]">
              {filter === 'active' ? '当前没有待办任务' : '暂无已完成任务'}
            </p>
            {filter === 'active' && !showAdd && (
              <button
                type="button"
                onClick={() => setShowAdd(true)}
                className="mt-1.5 inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#15181f] px-2 py-0.5 text-[11px] text-emerald-300 hover:border-emerald-500/40"
              >
                <Plus className="h-3 w-3" />
                添加一条
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.045]">
            {visibleTodos.map((todo) => {
              const isDone = todo.status === 'done';
              const priorityMeta = TODO_PRIORITY_META[todo.priority];
              const isSelected = pomodoro.selectedTodoId === todo.id;
              const isWorkMode = pomodoro.mode === 'work';
              const isRunning =
                isSelected && isWorkMode && pomodoro.phase === 'running';
              const isPaused =
                isSelected && isWorkMode && pomodoro.phase === 'paused';

              return (
                <li
                  key={todo.id}
                  className={`group flex items-center gap-1.5 px-2 py-1.5 transition hover:bg-white/[0.03] ${
                    isRunning
                      ? 'bg-rose-500/[0.08]'
                      : isPaused
                        ? 'bg-amber-500/[0.06]'
                        : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onCycleTodoStatus(todo)}
                    title={`状态：${TODO_STATUS_LABELS[todo.status]}（点击切换）`}
                    aria-label={`切换任务状态：${todo.title}`}
                    className="shrink-0 text-[#7c8599] transition hover:text-emerald-400"
                  >
                    {todo.status === 'done' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : todo.status === 'in_progress' ? (
                      <Disc className="h-3.5 w-3.5 text-sky-400" />
                    ) : (
                      <Circle className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${priorityMeta.dotClass}`}
                    title={`优先级 ${priorityMeta.label}`}
                  />

                  <span
                    title={[
                      todo.title,
                      todo.notes ? `备注：${todo.notes}` : null,
                      todo.workspacePath ? `目录：${todo.workspacePath}` : null,
                    ]
                      .filter(Boolean)
                      .join('\n')}
                    className={`min-w-0 flex-1 truncate text-[12px] leading-tight ${
                      isDone
                        ? 'text-[#6d768a] line-through'
                        : todo.status === 'in_progress'
                          ? 'font-medium text-[#edf0f7]'
                          : 'text-[#cfd5e2]'
                    }`}
                  >
                    {todo.title}
                  </span>

                  {/* Right micro actions */}
                  <div className="flex shrink-0 items-center gap-1">
                    {todo.pomodoroCount > 0 && !isRunning && !isPaused && (
                      <span
                        title={`已完成 ${todo.pomodoroCount} 个番茄钟（${todo.pomodoroMinutes}m）`}
                        className="inline-flex items-center gap-0.5 font-mono-num text-[10px] text-rose-300/85"
                      >
                        <Flame className="h-2.5 w-2.5 text-rose-400" />
                        {todo.pomodoroCount}
                      </span>
                    )}

                    {!isDone && (
                      <button
                        type="button"
                        onClick={() => pomodoro.startForTodo(todo)}
                        title={
                          isRunning
                            ? '暂停番茄钟'
                            : isPaused
                              ? '继续番茄钟'
                              : '开始番茄钟'
                        }
                        aria-label={
                          isRunning
                            ? `暂停 ${todo.title} 的番茄钟`
                            : `开始 ${todo.title} 的番茄钟`
                        }
                        className={`inline-flex h-5 items-center gap-0.5 rounded px-1 text-[10px] font-medium transition ${
                          isRunning
                            ? 'bg-rose-500/20 text-rose-200'
                            : isPaused
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'text-[#6f798c] opacity-65 hover:bg-rose-500/15 hover:text-rose-200 hover:opacity-100'
                        }`}
                      >
                        {isRunning ? (
                          <>
                            <Pause className="h-2.5 w-2.5" />
                            <span className="font-mono-num">
                              {pomodoro.formattedTime}
                            </span>
                          </>
                        ) : isPaused ? (
                          <>
                            <Play className="h-2.5 w-2.5 fill-current" />
                            <span className="font-mono-num">
                              {pomodoro.formattedTime}
                            </span>
                          </>
                        ) : (
                          <Timer className="h-3 w-3" />
                        )}
                      </button>
                    )}

                    {todo.workspacePath && (
                      <button
                        type="button"
                        onClick={() => onOpenInVscode(todo.workspacePath!)}
                        title={`在 VS Code 中打开：${todo.workspacePath}`}
                        aria-label={`在 VS Code 中打开 ${todo.title}`}
                        className="inline-flex h-5 w-5 items-center justify-center rounded text-[#6f798c] opacity-65 transition hover:bg-sky-500/15 hover:text-sky-300 hover:opacity-100"
                      >
                        <Code2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CreatePomodoroSessionInput,
  PomodoroMode,
  PomodoroSettings,
  TodoItem,
} from '@quota/shared';
import {
  playPomodoroChime,
  unlockPomodoroAudio,
} from '../lib/pomodoroSound';

export type PomodoroPhase = 'idle' | 'running' | 'paused';

export interface UsePomodoroOptions {
  todos: TodoItem[];
  settings: PomodoroSettings;
  onRecordSession: (input: CreatePomodoroSessionInput) => Promise<boolean>;
  onAutoStartTodo: (todoId: string) => Promise<void>;
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export interface PomodoroController {
  mode: PomodoroMode;
  phase: PomodoroPhase;
  selectedTodoId: string | null;
  selectedTodo: TodoItem | null;
  remainingMs: number;
  totalMs: number;
  progress: number;
  formattedTime: string;
  selectTodo: (todoId: string | null) => void;
  startForTodo: (todo: TodoItem) => void;
  toggleStartPause: () => void;
  reset: () => void;
  skipPhase: () => void;
  switchMode: (nextMode: PomodoroMode) => void;
}

const DEFAULT_DOC_TITLE = 'QuotaPulse — AI 订阅额度监控与任务调度';

export function formatPomodoroClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function sendDesktopNotification(
  title: string,
  body: string,
  silent: boolean,
): void {
  if (window.desktopApi?.isElectron && window.desktopApi.showNotification) {
    void window.desktopApi
      .showNotification(title, body, { silent })
      .catch(() => {});
    return;
  }
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      try {
        new Notification(title, { body, silent });
      } catch {
        // ignore browser notification error
      }
    } else if (Notification.permission === 'default') {
      void Notification.requestPermission()
        .then((perm) => {
          if (perm === 'granted') {
            try {
              new Notification(title, { body, silent });
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {});
    }
  }
}

export function usePomodoro({
  todos,
  settings,
  onRecordSession,
  onAutoStartTodo,
  onToast,
}: UsePomodoroOptions): PomodoroController {
  const [mode, setMode] = useState<PomodoroMode>('work');
  const [phase, setPhase] = useState<PomodoroPhase>('idle');
  const [selectedTodoId, setSelectedTodoId] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(
    settings.workMinutes * 60_000,
  );
  const [totalMs, setTotalMs] = useState<number>(settings.workMinutes * 60_000);

  const endsAtMsRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<string | null>(null);
  const plannedMinutesRef = useRef<number>(settings.workMinutes);
  const completingRef = useRef<boolean>(false);

  // Latest props refs for timer completion callback without stale closures
  const latestRef = useRef({
    mode,
    selectedTodoId,
    todos,
    settings,
    onRecordSession,
    onAutoStartTodo,
    onToast,
  });
  latestRef.current = {
    mode,
    selectedTodoId,
    todos,
    settings,
    onRecordSession,
    onAutoStartTodo,
    onToast,
  };

  const selectedTodo = useMemo(
    () =>
      selectedTodoId
        ? todos.find((t) => t.id === selectedTodoId) ?? null
        : null,
    [selectedTodoId, todos],
  );

  // If the bound todo gets deleted, detach selection cleanly without killing an active timer
  useEffect(() => {
    if (selectedTodoId && !todos.some((t) => t.id === selectedTodoId)) {
      setSelectedTodoId(null);
    }
  }, [selectedTodoId, todos]);

  // Sync idle countdown when settings or mode change
  useEffect(() => {
    if (phase !== 'idle') return;
    const mins = mode === 'work' ? settings.workMinutes : settings.breakMinutes;
    const ms = mins * 60_000;
    setRemainingMs(ms);
    setTotalMs(ms);
    plannedMinutesRef.current = mins;
  }, [mode, phase, settings.breakMinutes, settings.workMinutes]);

  const startSessionInternal = useCallback(
    (targetMode: PomodoroMode, targetTodo: TodoItem | null) => {
      const { settings: curSettings, onAutoStartTodo: autoStart } =
        latestRef.current;
      const mins =
        targetMode === 'work'
          ? curSettings.workMinutes
          : curSettings.breakMinutes;
      const ms = mins * 60_000;
      const nowMs = Date.now();

      plannedMinutesRef.current = mins;
      sessionStartedAtRef.current = new Date(nowMs).toISOString();
      endsAtMsRef.current = nowMs + ms;
      completingRef.current = false;

      setMode(targetMode);
      setTotalMs(ms);
      setRemainingMs(ms);
      setPhase('running');

      if (targetMode === 'work' && targetTodo && targetTodo.status === 'todo') {
        void autoStart(targetTodo.id);
      }
    },
    [],
  );

  const handlePhaseCompleted = useCallback(async () => {
    if (completingRef.current) return;
    completingRef.current = true;
    endsAtMsRef.current = null;

    const {
      mode: finishedMode,
      selectedTodoId: boundId,
      todos: curTodos,
      settings: curSettings,
      onRecordSession: recordSession,
      onToast: toast,
    } = latestRef.current;

    const boundTodo = boundId
      ? curTodos.find((t) => t.id === boundId) ?? null
      : null;
    const durationMinutes = Math.max(
      1,
      Math.round(
        plannedMinutesRef.current ||
          (finishedMode === 'work'
            ? curSettings.workMinutes
            : curSettings.breakMinutes),
      ),
    );
    const completedAt = new Date().toISOString();
    const startedAt =
      sessionStartedAtRef.current ??
      new Date(Date.now() - durationMinutes * 60_000).toISOString();
    sessionStartedAtRef.current = null;

    if (curSettings.soundEnabled) {
      playPomodoroChime(finishedMode === 'work' ? 'work_done' : 'break_done');
    }

    // Record session to backend
    const saved = await recordSession({
      todoId: finishedMode === 'work' && boundTodo ? boundTodo.id : null,
      mode: finishedMode,
      durationMinutes,
      startedAt,
      completedAt,
    });

    const nextMode: PomodoroMode = finishedMode === 'work' ? 'break' : 'work';

    if (finishedMode === 'work') {
      const nextCount = boundTodo ? boundTodo.pomodoroCount + 1 : null;
      const msg = !saved
        ? '本轮番茄钟已结束，但保存记录失败（未计入统计）'
        : boundTodo
          ? `完成 1 个番茄钟！「${boundTodo.title}」累计 ${nextCount} 个，休息 ${curSettings.breakMinutes} 分钟吧`
          : `完成 1 个自由专注番茄钟（${durationMinutes} 分钟），休息 ${curSettings.breakMinutes} 分钟吧`;
      if (saved) {
        toast(msg, 'success');
      }
      if (curSettings.desktopNotify) {
        // Silence OS built-in notification sound so only our custom chime plays
        sendDesktopNotification('QuotaPulse · 番茄钟完成', msg, true);
      }
    } else {
      const msg = boundTodo
        ? `休息结束，准备继续专注「${boundTodo.title}」`
        : '休息结束，准备开始下一个番茄钟';
      toast(msg, 'info');
      if (curSettings.desktopNotify) {
        sendDesktopNotification('QuotaPulse · 休息结束', msg, true);
      }
    }

    const shouldAutoStart =
      nextMode === 'break'
        ? curSettings.autoStartBreak
        : curSettings.autoStartWork;

    if (shouldAutoStart) {
      startSessionInternal(nextMode, boundTodo);
    } else {
      const nextMins =
        nextMode === 'work'
          ? curSettings.workMinutes
          : curSettings.breakMinutes;
      const nextMs = nextMins * 60_000;
      plannedMinutesRef.current = nextMins;
      setMode(nextMode);
      setTotalMs(nextMs);
      setRemainingMs(nextMs);
      setPhase('idle');
      completingRef.current = false;
    }
  }, [startSessionInternal]);

  // High-accuracy wall-clock ticker while running
  useEffect(() => {
    if (phase !== 'running') return;
    const tick = () => {
      const target = endsAtMsRef.current;
      if (target === null) return;
      const rem = Math.max(0, target - Date.now());
      setRemainingMs(rem);
      if (rem <= 0) {
        void handlePhaseCompleted();
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [handlePhaseCompleted, phase]);

  const formattedTime = useMemo(
    () => formatPomodoroClock(remainingMs),
    [remainingMs],
  );

  // Reflect live countdown in window title while active (only when second/phase/mode changes)
  useEffect(() => {
    if (phase === 'idle') {
      if (document.title !== DEFAULT_DOC_TITLE) {
        document.title = DEFAULT_DOC_TITLE;
      }
      return;
    }
    const label =
      phase === 'paused'
        ? '已暂停'
        : mode === 'work'
          ? '专注'
          : '休息';
    const nextTitle = `${formattedTime} ${label} · QuotaPulse`;
    if (document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, [formattedTime, mode, phase]);

  // Restore default title only on unmount
  useEffect(() => {
    return () => {
      document.title = DEFAULT_DOC_TITLE;
    };
  }, []);

  const selectTodo = useCallback((todoId: string | null) => {
    setSelectedTodoId(todoId);
  }, []);

  const startForTodo = useCallback(
    (todo: TodoItem) => {
      unlockPomodoroAudio();
      // Clicking the same active task toggles pause/resume
      if (selectedTodoId === todo.id && mode === 'work') {
        if (phase === 'running') {
          const rem =
            endsAtMsRef.current !== null
              ? Math.max(0, endsAtMsRef.current - Date.now())
              : remainingMs;
          endsAtMsRef.current = null;
          setRemainingMs(rem);
          if (rem <= 0) {
            void handlePhaseCompleted();
            return;
          }
          setPhase('paused');
          return;
        }
        if (phase === 'paused') {
          if (remainingMs <= 0) {
            void handlePhaseCompleted();
            return;
          }
          endsAtMsRef.current = Date.now() + remainingMs;
          setPhase('running');
          return;
        }
      }

      setSelectedTodoId(todo.id);
      startSessionInternal('work', todo);
    },
    [handlePhaseCompleted, mode, phase, remainingMs, selectedTodoId, startSessionInternal],
  );

  const toggleStartPause = useCallback(() => {
    unlockPomodoroAudio();
    if (phase === 'running') {
      const rem =
        endsAtMsRef.current !== null
          ? Math.max(0, endsAtMsRef.current - Date.now())
          : remainingMs;
      endsAtMsRef.current = null;
      setRemainingMs(rem);
      if (rem <= 0) {
        void handlePhaseCompleted();
        return;
      }
      setPhase('paused');
      return;
    }
    if (phase === 'paused') {
      if (remainingMs <= 0) {
        void handlePhaseCompleted();
        return;
      }
      endsAtMsRef.current = Date.now() + remainingMs;
      setPhase('running');
      return;
    }
    // idle -> start fresh
    startSessionInternal(mode, selectedTodo);
  }, [handlePhaseCompleted, mode, phase, remainingMs, selectedTodo, startSessionInternal]);

  const reset = useCallback(() => {
    endsAtMsRef.current = null;
    sessionStartedAtRef.current = null;
    completingRef.current = false;
    const mins = mode === 'work' ? settings.workMinutes : settings.breakMinutes;
    const ms = mins * 60_000;
    plannedMinutesRef.current = mins;
    setPhase('idle');
    setTotalMs(ms);
    setRemainingMs(ms);
  }, [mode, settings.breakMinutes, settings.workMinutes]);

  const switchMode = useCallback(
    (nextMode: PomodoroMode) => {
      if (nextMode === mode) return;
      endsAtMsRef.current = null;
      sessionStartedAtRef.current = null;
      completingRef.current = false;
      const mins =
        nextMode === 'work' ? settings.workMinutes : settings.breakMinutes;
      const ms = mins * 60_000;
      plannedMinutesRef.current = mins;
      setMode(nextMode);
      setPhase('idle');
      setTotalMs(ms);
      setRemainingMs(ms);
    },
    [mode, settings.breakMinutes, settings.workMinutes],
  );

  const skipPhase = useCallback(() => {
    switchMode(mode === 'work' ? 'break' : 'work');
  }, [mode, switchMode]);

  const progress = useMemo(() => {
    if (totalMs <= 0) return 0;
    return Math.max(0, Math.min(1, 1 - remainingMs / totalMs));
  }, [remainingMs, totalMs]);

  return {
    mode,
    phase,
    selectedTodoId,
    selectedTodo,
    remainingMs,
    totalMs,
    progress,
    formattedTime,
    selectTodo,
    startForTodo,
    toggleStartPause,
    reset,
    skipPhase,
    switchMode,
  };
}

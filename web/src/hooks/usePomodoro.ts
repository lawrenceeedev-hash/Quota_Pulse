import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CreatePomodoroSessionInput,
  PomodoroAlertAction,
  PomodoroAlertPayload,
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
  activeAlert: PomodoroAlertPayload | null;
  showInAppAlert: boolean;
  selectTodo: (todoId: string | null) => void;
  startForTodo: (todo: TodoItem) => void;
  toggleStartPause: () => void;
  reset: () => void;
  skipPhase: () => void;
  switchMode: (nextMode: PomodoroMode) => void;
  handleAlertAction: (action: PomodoroAlertAction) => void;
  dismissAlert: () => void;
  previewAlert: (finishedMode: PomodoroMode) => void;
}

const DEFAULT_DOC_TITLE = 'QuotaPulse — AI 订阅额度监控与任务调度';
const REPEAT_CHIME_INTERVAL_MS = 20_000;
const MAX_REPEAT_CHIMES = 3;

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
  const [activeAlert, setActiveAlert] = useState<PomodoroAlertPayload | null>(
    null,
  );
  const [showInAppAlert, setShowInAppAlert] = useState(false);

  const endsAtMsRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<string | null>(null);
  const plannedMinutesRef = useRef<number>(settings.workMinutes);
  const completingRef = useRef<boolean>(false);
  const repeatChimeTimerRef = useRef<number | null>(null);
  const repeatChimeCountRef = useRef<number>(0);
  const activeAlertRef = useRef<PomodoroAlertPayload | null>(null);
  activeAlertRef.current = activeAlert;

  // Latest props refs for timer completion callback without stale closures
  const latestRef = useRef({
    mode,
    phase,
    selectedTodoId,
    todos,
    settings,
    onRecordSession,
    onAutoStartTodo,
    onToast,
  });
  latestRef.current = {
    mode,
    phase,
    selectedTodoId,
    todos,
    settings,
    onRecordSession,
    onAutoStartTodo,
    onToast,
  };

  const clearRepeatChime = useCallback(() => {
    if (repeatChimeTimerRef.current !== null) {
      window.clearInterval(repeatChimeTimerRef.current);
      repeatChimeTimerRef.current = null;
    }
    repeatChimeCountRef.current = 0;
  }, []);

  const dismissAlert = useCallback(
    (notifyNative = true) => {
      clearRepeatChime();
      setActiveAlert(null);
      setShowInAppAlert(false);
      if (
        notifyNative &&
        window.desktopApi?.isElectron &&
        window.desktopApi.dismissPomodoroAlert
      ) {
        void window.desktopApi.dismissPomodoroAlert().catch(() => {});
      }
    },
    [clearRepeatChime],
  );

  const presentPhaseAlert = useCallback(
    (
      payload: PomodoroAlertPayload,
      options: {
        soundEnabled: boolean;
        strongAlertPopup: boolean;
        bringToFront: boolean;
        allowRepeatChime: boolean;
      },
    ) => {
      clearRepeatChime();
      setActiveAlert(payload);

      if (options.soundEnabled) {
        const chimeKind =
          payload.finishedMode === 'work' ? 'work_done' : 'break_done';
        playPomodoroChime(chimeKind);

        if (
          options.allowRepeatChime &&
          (options.strongAlertPopup || options.bringToFront)
        ) {
          repeatChimeCountRef.current = 0;
          repeatChimeTimerRef.current = window.setInterval(() => {
            if (!activeAlertRef.current || activeAlertRef.current.id !== payload.id) {
              clearRepeatChime();
              return;
            }
            repeatChimeCountRef.current += 1;
            if (repeatChimeCountRef.current > MAX_REPEAT_CHIMES) {
              clearRepeatChime();
              return;
            }
            playPomodoroChime(chimeKind);
          }, REPEAT_CHIME_INTERVAL_MS);
        }
      }

      const bridge = window.desktopApi;
      if (bridge?.isElectron && bridge.triggerPomodoroAlert) {
        // Optimistically keep in-app overlay off when native standalone popup is requested;
        // if native popup fails/declines, fall back to in-app centered dialog.
        setShowInAppAlert(false);
        void bridge
          .triggerPomodoroAlert(payload, {
            strongAlertPopup: options.strongAlertPopup,
            bringToFront: options.bringToFront,
          })
          .then((openedStandalone) => {
            if (
              !openedStandalone &&
              options.strongAlertPopup &&
              activeAlertRef.current?.id === payload.id
            ) {
              setShowInAppAlert(true);
            }
          })
          .catch(() => {
            if (
              options.strongAlertPopup &&
              activeAlertRef.current?.id === payload.id
            ) {
              setShowInAppAlert(true);
            }
          });
        return;
      }

      if (options.bringToFront) {
        try {
          window.focus();
        } catch {
          // ignore browser focus restriction
        }
      }
      setShowInAppAlert(options.strongAlertPopup);
    },
    [clearRepeatChime],
  );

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

  const handleAlertAction = useCallback(
    (action: PomodoroAlertAction, fromNative = false) => {
      const current = activeAlertRef.current;
      dismissAlert(!fromNative);
      if (!current || current.isPreview) return;

      if (action === 'start_next' && !current.autoStartedNext) {
        const {
          phase: curPhase,
          selectedTodoId: boundId,
          todos: curTodos,
        } = latestRef.current;
        if (curPhase === 'idle') {
          const boundTodo = boundId
            ? curTodos.find((t) => t.id === boundId) ?? null
            : null;
          unlockPomodoroAudio();
          startSessionInternal(current.nextMode, boundTodo);
        }
      }
    },
    [dismissAlert, startSessionInternal],
  );

  // Listen for actions sent from the standalone Electron center alert window
  useEffect(() => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron || !bridge.onPomodoroAlertAction) return;
    return bridge.onPomodoroAlertAction((action, alertId) => {
      const current = activeAlertRef.current;
      if (current && alertId && current.id !== alertId) {
        return;
      }
      handleAlertAction(action, true);
    });
  }, [handleAlertAction]);

  // Clean up repeat chime timer on unmount
  useEffect(() => {
    return () => {
      clearRepeatChime();
    };
  }, [clearRepeatChime]);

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

    const nextMode: PomodoroMode = finishedMode === 'work' ? 'break' : 'work';
    const nextDurationMinutes =
      nextMode === 'work' ? curSettings.workMinutes : curSettings.breakMinutes;
    const shouldAutoStart =
      nextMode === 'break'
        ? curSettings.autoStartBreak
        : curSettings.autoStartWork;

    // Fire strong visual & audio alert immediately so there is zero wait on DB I/O
    const nextCountEstimate =
      finishedMode === 'work' && boundTodo ? boundTodo.pomodoroCount + 1 : null;
    const alertPayload: PomodoroAlertPayload = {
      id: `pomodoro-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      finishedMode,
      nextMode,
      durationMinutes,
      nextDurationMinutes,
      todoTitle: boundTodo?.title ?? null,
      pomodoroCount: nextCountEstimate,
      autoStartedNext: shouldAutoStart,
      completedAt,
    };

    presentPhaseAlert(alertPayload, {
      soundEnabled: curSettings.soundEnabled,
      strongAlertPopup: curSettings.strongAlertPopup !== false,
      bringToFront: curSettings.bringToFront !== false,
      allowRepeatChime: true,
    });

    // Record session to backend
    const saved = await recordSession({
      todoId: finishedMode === 'work' && boundTodo ? boundTodo.id : null,
      mode: finishedMode,
      durationMinutes,
      startedAt,
      completedAt,
    });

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

    if (shouldAutoStart) {
      startSessionInternal(nextMode, boundTodo);
    } else {
      const nextMs = nextDurationMinutes * 60_000;
      plannedMinutesRef.current = nextDurationMinutes;
      setMode(nextMode);
      setTotalMs(nextMs);
      setRemainingMs(nextMs);
      setPhase('idle');
      completingRef.current = false;
    }
  }, [presentPhaseAlert, startSessionInternal]);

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

  // Reflect live countdown or flashing alert banner in window title
  useEffect(() => {
    if (activeAlert && !activeAlert.isPreview) {
      const firstTitle =
        activeAlert.finishedMode === 'work'
          ? '⏰ 专注结束，起身休息！· QuotaPulse'
          : '⏰ 休息结束，准备开工！· QuotaPulse';
      const secondTitle =
        activeAlert.finishedMode === 'work'
          ? `☕ 该休息 ${activeAlert.nextDurationMinutes} 分钟了 · QuotaPulse`
          : `🔥 开始专注 ${activeAlert.nextDurationMinutes} 分钟 · QuotaPulse`;
      let toggle = false;
      document.title = firstTitle;
      const flashTimer = window.setInterval(() => {
        toggle = !toggle;
        document.title = toggle ? secondTitle : firstTitle;
      }, 1000);
      return () => window.clearInterval(flashTimer);
    }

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
  }, [activeAlert, formattedTime, mode, phase]);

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
      dismissAlert();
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
    [
      dismissAlert,
      handlePhaseCompleted,
      mode,
      phase,
      remainingMs,
      selectedTodoId,
      startSessionInternal,
    ],
  );

  const toggleStartPause = useCallback(() => {
    unlockPomodoroAudio();
    dismissAlert();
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
  }, [
    dismissAlert,
    handlePhaseCompleted,
    mode,
    phase,
    remainingMs,
    selectedTodo,
    startSessionInternal,
  ]);

  const reset = useCallback(() => {
    dismissAlert();
    endsAtMsRef.current = null;
    sessionStartedAtRef.current = null;
    completingRef.current = false;
    const mins = mode === 'work' ? settings.workMinutes : settings.breakMinutes;
    const ms = mins * 60_000;
    plannedMinutesRef.current = mins;
    setPhase('idle');
    setTotalMs(ms);
    setRemainingMs(ms);
  }, [dismissAlert, mode, settings.breakMinutes, settings.workMinutes]);

  const switchMode = useCallback(
    (nextMode: PomodoroMode) => {
      if (nextMode === mode) return;
      dismissAlert();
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
    [dismissAlert, mode, settings.breakMinutes, settings.workMinutes],
  );

  const skipPhase = useCallback(() => {
    switchMode(mode === 'work' ? 'break' : 'work');
  }, [mode, switchMode]);

  const previewAlert = useCallback(
    (finishedMode: PomodoroMode) => {
      unlockPomodoroAudio();
      const { settings: curSettings, selectedTodoId: boundId, todos: curTodos } =
        latestRef.current;
      const boundTodo = boundId
        ? curTodos.find((t) => t.id === boundId) ?? null
        : null;
      const nextMode: PomodoroMode = finishedMode === 'work' ? 'break' : 'work';
      const payload: PomodoroAlertPayload = {
        id: `preview-${Date.now()}`,
        finishedMode,
        nextMode,
        durationMinutes:
          finishedMode === 'work'
            ? curSettings.workMinutes
            : curSettings.breakMinutes,
        nextDurationMinutes:
          nextMode === 'work'
            ? curSettings.workMinutes
            : curSettings.breakMinutes,
        todoTitle: boundTodo?.title ?? null,
        pomodoroCount: boundTodo ? boundTodo.pomodoroCount : null,
        autoStartedNext: false,
        completedAt: new Date().toISOString(),
        isPreview: true,
      };
      presentPhaseAlert(payload, {
        soundEnabled: curSettings.soundEnabled,
        strongAlertPopup: true,
        bringToFront: curSettings.bringToFront !== false,
        allowRepeatChime: false,
      });
    },
    [presentPhaseAlert],
  );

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
    activeAlert,
    showInAppAlert,
    selectTodo,
    startForTodo,
    toggleStartPause,
    reset,
    skipPhase,
    switchMode,
    handleAlertAction: (action: PomodoroAlertAction) =>
      handleAlertAction(action, false),
    dismissAlert: () => dismissAlert(true),
    previewAlert,
  };
}

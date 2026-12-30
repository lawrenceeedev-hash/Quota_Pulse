import { useEffect, useState } from 'react';
import {
  FileText,
  Plus,
  RotateCcw,
  Save,
  Server,
  Settings,
  Timer,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { playPomodoroChime } from '../lib/pomodoroSound';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_POMODORO_SETTINGS,
  DEFAULT_SSH_MOUNT_MAPPINGS,
  DEFAULT_SUMMARY_SETTINGS,
  type AppSettings,
  type PomodoroSettings,
  type QuotaSnapshot,
  type SshMountMapping,
  type SummarySettings,
} from '@quota/shared';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  snapshots: QuotaSnapshot[];
  isElectron: boolean;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<AppSettings | null>;
}

function cloneSettings(src: AppSettings): AppSettings {
  const summarySrc = src.summary ?? DEFAULT_SUMMARY_SETTINGS;
  const mappingsSrc =
    summarySrc.sshMountMappings ?? DEFAULT_SSH_MOUNT_MAPPINGS;
  const pomodoroSrc = src.pomodoro ?? DEFAULT_POMODORO_SETTINGS;
  return {
    ...src,
    pollIntervalsSec: { ...src.pollIntervalsSec },
    summary: {
      ...DEFAULT_SUMMARY_SETTINGS,
      ...summarySrc,
      sshMountMappings: mappingsSrc.map((m) => ({ ...m })),
    },
    pomodoro: {
      ...DEFAULT_POMODORO_SETTINGS,
      ...pomodoroSrc,
    },
  };
}

export function SettingsModal({
  open,
  settings,
  snapshots,
  isElectron,
  onClose,
  onSave,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(() => cloneSettings(settings));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(cloneSettings(settings));
    }
  }, [open, settings]);

  if (!open) return null;

  const providerList =
    snapshots.length > 0
      ? snapshots.map((s) => ({ id: s.providerId, name: s.name }))
      : Object.keys(draft.pollIntervalsSec).map((id) => ({ id, name: id }));

  const handleIntervalChange = (providerId: string, raw: string) => {
    const val = Math.max(30, Math.min(3600, Number(raw) || 120));
    setDraft((prev) => ({
      ...prev,
      pollIntervalsSec: {
        ...prev.pollIntervalsSec,
        [providerId]: val,
      },
    }));
  };

  const updateSummary = (patch: Partial<SummarySettings>) => {
    setDraft((prev) => ({
      ...prev,
      summary: {
        ...prev.summary,
        ...patch,
      },
    }));
  };

  const updatePomodoro = (patch: Partial<PomodoroSettings>) => {
    setDraft((prev) => ({
      ...prev,
      pomodoro: {
        ...prev.pomodoro,
        ...patch,
      },
    }));
  };

  const updateSshMapping = (
    index: number,
    patch: Partial<SshMountMapping>,
  ) => {
    setDraft((prev) => ({
      ...prev,
      summary: {
        ...prev.summary,
        sshMountMappings: prev.summary.sshMountMappings.map((item, idx) =>
          idx === index ? { ...item, ...patch } : item,
        ),
      },
    }));
  };

  const addSshMapping = () => {
    setDraft((prev) => ({
      ...prev,
      summary: {
        ...prev.summary,
        sshMountMappings: [
          ...prev.summary.sshMountMappings,
          {
            drivePrefix: '',
            sshAlias: '',
            remoteBasePath: '',
            shellWrapper: 'sh',
          },
        ],
      },
    }));
  };

  const removeSshMapping = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      summary: {
        ...prev.summary,
        sshMountMappings: prev.summary.sshMountMappings.filter(
          (_, idx) => idx !== index,
        ),
      },
    }));
  };

  const resetSshMappings = () => {
    updateSummary({
      sshMountMappings: DEFAULT_SSH_MOUNT_MAPPINGS.map((m) => ({ ...m })),
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const cleanedMappings = draft.summary.sshMountMappings
      .map((m) => ({
        ...m,
        drivePrefix: m.drivePrefix.trim(),
        sshAlias: m.sshAlias.trim(),
        remoteBasePath: m.remoteBasePath.trim(),
      }))
      .filter((m) => m.drivePrefix && m.sshAlias && m.remoteBasePath);

    const payload: AppSettings = {
      ...draft,
      summary: {
        ...draft.summary,
        outputDir: draft.summary.outputDir.trim() || 'summaries',
        dailyTriggerTime: draft.summary.dailyTriggerTime || '23:50',
        sshMountMappings: cleanedMappings,
      },
      pomodoro: {
        ...draft.pomodoro,
        workMinutes: Math.max(
          1,
          Math.min(180, Math.round(Number(draft.pomodoro.workMinutes) || 25)),
        ),
        breakMinutes: Math.max(
          1,
          Math.min(60, Math.round(Number(draft.pomodoro.breakMinutes) || 5)),
        ),
      },
    };
    const saved = await onSave(payload);
    setSaving(false);
    if (saved) {
      onClose();
    }
  };

  const handleResetDefaults = () => {
    setDraft(cloneSettings(DEFAULT_APP_SETTINGS));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#15181f] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-emerald-400" />
            <h3 className="text-[14px] font-semibold text-[#edf0f7]">系统设置</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#7c8599] hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {/* CC Switch Sync */}
          <div className="rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-medium text-[#edf0f7]">
                  自动同步 CC Switch 配置
                </div>
                <p className="mt-0.5 text-[11px] text-[#7c8599]">
                  自动读取本机 CC Switch 中的中转站与订阅凭证（只读同步，不会修改原配置）
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.syncFromCcSwitch}
                onChange={(e) =>
                  setDraft({ ...draft, syncFromCcSwitch: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-500"
              />
            </label>
          </div>

          {/* Thresholds */}
          <div className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <div className="text-[12.5px] font-medium text-[#edf0f7]">
              预警与优先消耗阈值
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-[#8b95a8]">
                  偏低警告 (%)
                </label>
                <input
                  type="number"
                  min={5}
                  max={80}
                  value={draft.warningThresholdPercent}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      warningThresholdPercent: Number(e.target.value) || 30,
                    })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8b95a8]">
                  紧张告警 (%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={draft.criticalThresholdPercent}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      criticalThresholdPercent: Number(e.target.value) || 15,
                    })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8b95a8]">
                  5h 优先用 (小时)
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.5}
                  value={draft.useSoonHours5h}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      useSoonHours5h: Number(e.target.value) || 2,
                    })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                />
              </div>
            </div>
            <p className="text-[11px] text-[#6d768a]">
              当 5 小时滑动窗口距离重置不足 {draft.useSoonHours5h} 小时且仍有余量时，将标为「即将刷新·优先用」并提高任务推荐权重。
            </p>
          </div>

          {/* Per-provider polling intervals */}
          <div className="space-y-2 rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-[#edf0f7]">
                各平台后台轮询频率（秒）
              </span>
              <span className="text-[10.5px] text-[#6d768a]">范围 30–3600s</span>
            </div>
            <div className="divide-y divide-white/[0.05]">
              {providerList.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 py-1.5"
                >
                  <span className="truncate text-[12px] text-[#c7cddb]">
                    {p.name}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={30}
                      max={3600}
                      step={15}
                      value={draft.pollIntervalsSec[p.id] ?? 180}
                      onChange={(e) => handleIntervalChange(p.id, e.target.value)}
                      className="h-7 w-20 rounded border border-white/[0.1] bg-[#15181f] px-2 text-right font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                    />
                    <span className="text-[11px] text-[#6d768a]">秒</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Pomodoro Preferences */}
          <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <div className="flex items-center gap-2">
              <Timer className="h-4 w-4 text-rose-400" />
              <div>
                <div className="text-[12.5px] font-medium text-[#edf0f7]">
                  番茄钟专注与休息默认配置
                </div>
                <p className="mt-0.5 text-[11px] text-[#7c8599]">
                  可在任务面板的番茄钟卡片中随时快捷调节，两者实时同步（默认 25 分钟工作 / 5 分钟休息）
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-[#8b95a8]">
                  专注工作时长（分钟，1–180）
                </label>
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={draft.pomodoro.workMinutes}
                  onChange={(e) =>
                    updatePomodoro({
                      workMinutes: Number(e.target.value) || 25,
                    })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-rose-500/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8b95a8]">
                  休息时长（分钟，1–60）
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={draft.pomodoro.breakMinutes}
                  onChange={(e) =>
                    updatePomodoro({
                      breakMinutes: Number(e.target.value) || 5,
                    })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-sky-500/50"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-x-4 gap-y-2 border-t border-white/[0.06] pt-2.5 text-[12px] text-[#c7cddb] sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.pomodoro.soundEnabled}
                    onChange={(e) =>
                      updatePomodoro({ soundEnabled: e.target.checked })
                    }
                    className="h-3.5 w-3.5 accent-rose-500"
                  />
                  <span>计时结束播放定制提示音</span>
                </label>
                <button
                  type="button"
                  onClick={() => playPomodoroChime('work_done')}
                  className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#15181f] px-1.5 py-0.5 text-[10.5px] text-[#98a2b3] hover:border-rose-500/40 hover:text-rose-200"
                >
                  <Volume2 className="h-3 w-3" />
                  工作
                </button>
                <button
                  type="button"
                  onClick={() => playPomodoroChime('break_done')}
                  className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#15181f] px-1.5 py-0.5 text-[10.5px] text-[#98a2b3] hover:border-sky-500/40 hover:text-sky-200"
                >
                  <Volume2 className="h-3 w-3" />
                  休息
                </button>
              </div>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.pomodoro.strongAlertPopup !== false}
                  onChange={(e) =>
                    updatePomodoro({ strongAlertPopup: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                <span>结束时在屏幕正中央弹出置顶强提醒</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.pomodoro.bringToFront !== false}
                  onChange={(e) =>
                    updatePomodoro({ bringToFront: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                <span>结束时强制拉回主窗口并闪烁提醒</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.pomodoro.desktopNotify}
                  onChange={(e) =>
                    updatePomodoro({ desktopNotify: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                <span>计时结束发送桌面通知</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.pomodoro.autoStartBreak}
                  onChange={(e) =>
                    updatePomodoro({ autoStartBreak: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                <span>工作完成后自动开始休息</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.pomodoro.autoStartWork}
                  onChange={(e) =>
                    updatePomodoro({ autoStartWork: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                <span>休息结束后自动开始下一轮专注</span>
              </label>
            </div>
          </div>

          {/* Electron Desktop preferences */}
          <div className="rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-medium text-[#edf0f7]">
                  关闭窗口时最小化到系统托盘
                </div>
                <p className="mt-0.5 text-[11px] text-[#7c8599]">
                  {isElectron
                    ? '保持后台静默刷新，随时点击托盘图标或快捷键唤出'
                    : '仅在 Electron 桌面客户端生效'}
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.minimizeToTray}
                onChange={(e) =>
                  setDraft({ ...draft, minimizeToTray: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-500"
              />
            </label>
          </div>

          {/* Work Summary & SSHFS Remote Collection */}
          <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#101319] p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-emerald-400" />
                <div>
                  <div className="text-[12.5px] font-medium text-[#edf0f7]">
                    工作总结与 SSHFS 远端采集
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[#7c8599]">
                    定时汇总任务进展、工作区 Git/文件改动与额度消耗，生成并同步本地 Markdown 归档
                  </p>
                </div>
              </div>
              <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[12px] text-[#c7cddb]">
                <span>启用</span>
                <input
                  type="checkbox"
                  checked={draft.summary.enabled}
                  onChange={(e) => updateSummary({ enabled: e.target.checked })}
                  className="h-4 w-4 accent-emerald-500"
                />
              </label>
            </div>

            {/* Output dir & Daily trigger time */}
            <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-2.5 sm:grid-cols-[1fr_150px]">
              <div>
                <label className="mb-1 block text-[11.5px] text-[#8b95a8]">
                  Markdown 归档目录（相对项目根或绝对路径）
                </label>
                <input
                  type="text"
                  value={draft.summary.outputDir}
                  onChange={(e) => updateSummary({ outputDir: e.target.value })}
                  placeholder="summaries"
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] text-[#8b95a8]">
                  每日自动触发时间
                </label>
                <input
                  type="time"
                  value={draft.summary.dailyTriggerTime}
                  onChange={(e) =>
                    updateSummary({ dailyTriggerTime: e.target.value })
                  }
                  className="h-8 w-full rounded border border-white/[0.1] bg-[#15181f] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                />
              </div>
            </div>

            {/* Schedule & Evidence Toggles */}
            <div className="grid grid-cols-1 gap-x-4 gap-y-2 border-t border-white/[0.06] pt-2.5 text-[12px] text-[#c7cddb] sm:grid-cols-2">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.autoGenerateWeeklyOnMonday}
                  onChange={(e) =>
                    updateSummary({
                      autoGenerateWeeklyOnMonday: e.target.checked,
                    })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>周一自动生成上周周报</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.autoGenerateMonthlyOnFirst}
                  onChange={(e) =>
                    updateSummary({
                      autoGenerateMonthlyOnFirst: e.target.checked,
                    })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>每月 1 日自动生成上月月报</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.remindMissedOnStartup}
                  onChange={(e) =>
                    updateSummary({ remindMissedOnStartup: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>启动时提醒漏生成的总结</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.includeGitLogs}
                  onChange={(e) =>
                    updateSummary({ includeGitLogs: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>采集工作区 Git 提交日志</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.includeFileChanges}
                  onChange={(e) =>
                    updateSummary({ includeFileChanges: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>采集未提交与近期文件改动</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.summary.includeQuotaStats}
                  onChange={(e) =>
                    updateSummary({ includeQuotaStats: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                <span>纳入 AI 额度与消耗统计</span>
              </label>
            </div>

            {/* SSHFS -> SSH Remote Mappings */}
            <div className="space-y-2 border-t border-white/[0.06] pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#d4d9e5]">
                  <Server className="h-3.5 w-3.5 text-sky-400" />
                  <span>SSHFS → SSH 远端映射</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={resetSshMappings}
                    className="rounded px-1.5 py-0.5 text-[11.5px] text-[#8b95a8] hover:bg-white/[0.05] hover:text-white"
                  >
                    恢复预设
                  </button>
                  <button
                    type="button"
                    onClick={addSshMapping}
                    className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#15181f] px-2 py-0.5 text-[11.5px] text-[#d4d9e5] hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    <Plus className="h-3 w-3" />
                    添加映射
                  </button>
                </div>
              </div>

              <p className="text-[11.5px] text-[#6d768a]">
                当任务目录位于 SSHFS 挂载盘时，采集器自动通过对应 SSH 别名在远端执行只读 Git / 文件检查，避免经挂载盘慢速扫描。
              </p>

              {draft.summary.sshMountMappings.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-[78px_110px_1fr_28px] gap-1.5 px-0.5 text-[11px] text-[#7c8599]">
                    <span>盘符前缀</span>
                    <span>SSH 别名</span>
                    <span>远端绝对路径</span>
                    <span />
                  </div>
                  {draft.summary.sshMountMappings.map((mapping, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-[78px_110px_1fr_28px] items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={mapping.drivePrefix}
                        onChange={(e) =>
                          updateSshMapping(idx, { drivePrefix: e.target.value })
                        }
                        placeholder="R:\"
                        className="h-7 rounded border border-white/[0.1] bg-[#15181f] px-2 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                      />
                      <input
                        type="text"
                        value={mapping.sshAlias}
                        onChange={(e) =>
                          updateSshMapping(idx, { sshAlias: e.target.value })
                        }
                        placeholder="dev-server"
                        className="h-7 rounded border border-white/[0.1] bg-[#15181f] px-2 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                      />
                      <input
                        type="text"
                        value={mapping.remoteBasePath}
                        onChange={(e) =>
                          updateSshMapping(idx, {
                            remoteBasePath: e.target.value,
                          })
                        }
                        placeholder="/home/user/workspace"
                        className="h-7 min-w-0 rounded border border-white/[0.1] bg-[#15181f] px-2 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                      />
                      <button
                        type="button"
                        onClick={() => removeSshMapping(idx)}
                        title="移除此映射"
                        className="inline-flex h-7 w-7 items-center justify-center rounded text-[#7c8599] hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded border border-dashed border-white/[0.08] py-3 text-center text-[11.5px] text-[#6d768a]">
                  暂无 SSHFS 映射，点击右上角「添加映射」或「恢复预设」
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-white/[0.08] px-4 py-3">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11.5px] text-[#8b95a8] hover:bg-white/[0.05] hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            恢复默认
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/[0.09] px-3 py-1.5 text-[12px] text-[#98a2b3] hover:bg-white/[0.05] hover:text-white"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-[12px] font-semibold text-[#06130c] hover:bg-emerald-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

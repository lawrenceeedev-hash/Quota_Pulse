import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Cpu,
  Edit3,
  Eye,
  FileText,
  FolderOpen,
  GitCommit,
  HardDrive,
  Loader2,
  NotebookPen,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GenerateSummaryInput,
  PendingSummaryPrompt,
  SummaryEvidence,
  SummaryPeriodType,
  WorkSummaryRecord,
} from '@quota/shared';
import { api } from '../api/client';
import {
  TODO_CATEGORY_LABELS,
  TODO_COST_META,
  formatCompactTokens,
  formatLocalDateTime,
  formatUsd,
  getIsoWeekKey,
  getLocalDateKey,
  getMonthKey,
  getPreviousIsoWeekKey,
  getPreviousMonthKey,
  getWorkspaceBasename,
} from '../lib/format';
import { MarkdownPreview } from './MarkdownPreview';

const PERIOD_LABELS: Record<SummaryPeriodType, string> = {
  daily: '日报',
  weekly: '周报',
  monthly: '月报',
};

function getDefaultPeriodKey(periodType: SummaryPeriodType): string {
  if (periodType === 'daily') return getLocalDateKey();
  if (periodType === 'weekly') return getPreviousIsoWeekKey();
  return getPreviousMonthKey();
}

export interface SummaryFocusTarget {
  periodType: SummaryPeriodType;
  summaryId?: string;
  nonce: number;
}

interface SummaryViewProps {
  pendingSummaries: PendingSummaryPrompt[];
  focusTarget: SummaryFocusTarget | null;
  onOpenPathInExplorer: (targetPath: string) => void;
  onOpenInVscode: (dirPath: string) => void;
  onDismissPending: (periodType: SummaryPeriodType, periodKey: string) => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
  onDashboardRefresh: () => void;
}

export function SummaryView({
  pendingSummaries,
  focusTarget,
  onOpenPathInExplorer,
  onOpenInVscode,
  onDismissPending,
  onNotify,
  onDashboardRefresh,
}: SummaryViewProps) {
  const [periodType, setPeriodType] = useState<SummaryPeriodType>('daily');
  const [periodKey, setPeriodKey] = useState<string>(() =>
    getDefaultPeriodKey('daily'),
  );
  const [extraNote, setExtraNote] = useState('');
  const [showExtraNote, setShowExtraNote] = useState(false);

  const [summaries, setSummaries] = useState<WorkSummaryRecord[]>([]);
  const [outputDirResolved, setOutputDirResolved] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [generating, setGenerating] = useState(false);
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);

  // Right-pane editor & evidence state
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview');
  const [editTitle, setEditTitle] = useState('');
  const [editMarkdown, setEditMarkdown] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showEvidence, setShowEvidence] = useState(false);

  const selectedSummary = useMemo(
    () => summaries.find((item) => item.id === selectedId) ?? null,
    [selectedId, summaries],
  );

  const pendingCountsByType = useMemo(() => {
    const counts: Record<SummaryPeriodType, number> = {
      daily: 0,
      weekly: 0,
      monthly: 0,
    };
    for (const p of pendingSummaries) {
      counts[p.periodType] += 1;
    }
    return counts;
  }, [pendingSummaries]);

  const activePending = useMemo(
    () => pendingSummaries.filter((p) => p.periodType === periodType),
    [pendingSummaries, periodType],
  );

  const loadSummaries = useCallback(
    async (targetPeriod: SummaryPeriodType, preferredId?: string | null) => {
      setLoadingList(true);
      try {
        const res = await api.listSummaries(targetPeriod);
        setSummaries(res.summaries);
        setOutputDirResolved(res.outputDirResolved);
        setSelectedId((prev) => {
          if (preferredId && res.summaries.some((s) => s.id === preferredId)) {
            return preferredId;
          }
          if (prev && res.summaries.some((s) => s.id === prev)) {
            return prev;
          }
          return res.summaries[0]?.id ?? null;
        });
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : '加载工作总结列表失败',
          'error',
        );
      } finally {
        setLoadingList(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    void loadSummaries(periodType);
  }, [loadSummaries, periodType]);

  // Apply external navigation focus (e.g. from missed-summary banner quick generate)
  useEffect(() => {
    if (!focusTarget) return;
    setPeriodType(focusTarget.periodType);
    setPeriodKey(getDefaultPeriodKey(focusTarget.periodType));
    void loadSummaries(focusTarget.periodType, focusTarget.summaryId ?? null);
  }, [focusTarget, loadSummaries]);

  // Sync editor draft whenever selected summary changes
  useEffect(() => {
    if (selectedSummary) {
      setEditTitle(selectedSummary.title);
      setEditMarkdown(selectedSummary.markdown);
      setViewMode('preview');
    } else {
      setEditTitle('');
      setEditMarkdown('');
    }
  }, [selectedSummary?.id, selectedSummary?.updatedAt]);

  const handleSelectPeriodTab = (nextType: SummaryPeriodType) => {
    setPeriodType(nextType);
    setPeriodKey(getDefaultPeriodKey(nextType));
    setSelectedId(null);
    setShowEvidence(false);
  };

  const runGenerate = async (input: GenerateSummaryInput, tagKey: string) => {
    if (generating) return;
    setGenerating(true);
    setGeneratingKey(tagKey);
    try {
      const { summary } = await api.generateSummary(input);
      onNotify(`已生成并同步：${summary.title}`, 'success');
      onDashboardRefresh();
      if (summary.periodType !== periodType) {
        setPeriodType(summary.periodType);
      }
      await loadSummaries(summary.periodType, summary.id);
      setViewMode('preview');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : '生成工作总结失败',
        'error',
      );
    } finally {
      setGenerating(false);
      setGeneratingKey(null);
    }
  };

  const handleQuickGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedKey = periodKey.trim() || undefined;
    await runGenerate(
      {
        periodType,
        periodKey: cleanedKey,
        extraNote: extraNote.trim() || undefined,
      },
      'main',
    );
  };

  const handleRegenerateSelected = async () => {
    if (!selectedSummary) return;
    await runGenerate(
      {
        periodType: selectedSummary.periodType,
        periodKey: selectedSummary.periodKey,
        extraNote: extraNote.trim() || undefined,
      },
      `regen-${selectedSummary.id}`,
    );
  };

  const handleSaveEdit = async () => {
    if (!selectedSummary || savingEdit) return;
    setSavingEdit(true);
    try {
      const { summary } = await api.updateSummary(selectedSummary.id, {
        markdown: editMarkdown,
        title: editTitle.trim() || selectedSummary.title,
      });
      setSummaries((prev) =>
        prev.map((item) => (item.id === summary.id ? summary : item)),
      );
      setViewMode('preview');
      onNotify('已保存并同步到本地 Markdown 文件', 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : '保存总结失败',
        'error',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedSummary || deletingId) return;
    const target = selectedSummary;
    setDeletingId(target.id);
    try {
      await api.deleteSummary(target.id);
      setSummaries((prev) => {
        const next = prev.filter((item) => item.id !== target.id);
        setSelectedId(next[0]?.id ?? null);
        return next;
      });
      onDashboardRefresh();
      onNotify(`已删除：${target.title}`, 'info');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : '删除总结失败',
        'error',
      );
    } finally {
      setDeletingId(null);
    }
  };

  const hasUnsavedChanges =
    selectedSummary !== null &&
    (editMarkdown !== selectedSummary.markdown ||
      editTitle !== selectedSummary.title);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[340px_1fr]">
      {/* Left Column: Controls, Quick Generate, Pending, Archive */}
      <aside className="flex min-h-0 flex-col border-b border-white/[0.08] bg-[#0f1116] p-3.5 lg:border-r lg:border-b-0">
        {/* Period Tabs */}
        <div className="mb-3 grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#15181f] p-0.5 text-[12px]">
          {(['daily', 'weekly', 'monthly'] as const).map((pt) => {
            const pendingCount = pendingCountsByType[pt];
            return (
              <button
                key={pt}
                type="button"
                onClick={() => handleSelectPeriodTab(pt)}
                className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-md font-medium transition ${
                  periodType === pt
                    ? 'bg-[#222735] text-white'
                    : 'text-[#8b95a8] hover:text-[#d4d9e5]'
                }`}
              >
                <span>{PERIOD_LABELS[pt]}</span>
                {pendingCount > 0 && (
                  <span className="font-mono-num inline-flex h-4 min-w-[16px] items-center justify-center rounded-full border border-amber-400/35 bg-amber-500/20 px-1 text-[10.5px] font-semibold leading-none text-amber-300">
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Quick Generate Card */}
        <form
          onSubmit={handleQuickGenerate}
          className="mb-3 space-y-2.5 rounded-xl border border-white/[0.09] bg-[#15181f] p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#edf0f7]">
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
              <span>生成{PERIOD_LABELS[periodType]}</span>
            </div>
            {periodType === 'weekly' && (
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPeriodKey(getPreviousIsoWeekKey())}
                  className="rounded border border-white/[0.08] bg-[#101319] px-1.5 py-0.5 text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                >
                  上周
                </button>
                <button
                  type="button"
                  onClick={() => setPeriodKey(getIsoWeekKey())}
                  className="rounded border border-white/[0.08] bg-[#101319] px-1.5 py-0.5 text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                >
                  本周
                </button>
              </div>
            )}
            {periodType === 'monthly' && (
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPeriodKey(getPreviousMonthKey())}
                  className="rounded border border-white/[0.08] bg-[#101319] px-1.5 py-0.5 text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                >
                  上月
                </button>
                <button
                  type="button"
                  onClick={() => setPeriodKey(getMonthKey())}
                  className="rounded border border-white/[0.08] bg-[#101319] px-1.5 py-0.5 text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                >
                  本月
                </button>
              </div>
            )}
          </div>

          {/* Period Key Input */}
          <div className="flex items-center gap-2">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-[#6d768a]" />
            {periodType === 'daily' ? (
              <input
                type="date"
                value={periodKey}
                onChange={(e) => setPeriodKey(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-white/[0.09] bg-[#101319] px-2.5 font-mono-num text-[12px] text-[#edf0f7] outline-none focus:border-emerald-500/50"
              />
            ) : periodType === 'monthly' ? (
              <input
                type="month"
                value={periodKey}
                onChange={(e) => setPeriodKey(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-white/[0.09] bg-[#101319] px-2.5 font-mono-num text-[12px] text-[#edf0f7] outline-none focus:border-emerald-500/50"
              />
            ) : (
              <input
                type="text"
                value={periodKey}
                onChange={(e) => setPeriodKey(e.target.value)}
                placeholder="例如 2026-W51"
                className="h-8 min-w-0 flex-1 rounded-md border border-white/[0.09] bg-[#101319] px-2.5 font-mono-num text-[12px] text-[#edf0f7] placeholder-[#667085] outline-none focus:border-emerald-500/50"
              />
            )}
          </div>

          {/* Collapsible Extra Note */}
          <div>
            <button
              type="button"
              onClick={() => setShowExtraNote((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] text-[#8b95a8] hover:text-[#edf0f7]"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${
                  showExtraNote ? 'rotate-180' : ''
                }`}
              />
              <span>额外补充说明（线下会议 / 人工备注）</span>
              {extraNote.trim() && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
            {showExtraNote && (
              <textarea
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                rows={3}
                placeholder="例如：下午参加了架构评审会、与合作方敲定下周联调节点…"
                className="mt-1.5 w-full resize-none rounded-md border border-white/[0.09] bg-[#101319] p-2 text-[12px] text-[#d4d9e5] placeholder-[#667085] outline-none focus:border-emerald-500/50"
              />
            )}
          </div>

          {/* Primary Generate Button */}
          <button
            type="submit"
            disabled={generating}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-emerald-500 px-3 text-[12px] font-semibold text-[#06130c] transition hover:bg-emerald-400 disabled:opacity-60"
          >
            {generating && generatingKey === 'main' ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>采集中并生成总结…</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>使用 DeepSeek V4.1 Flash 生成总结</span>
              </>
            )}
          </button>

          {/* Archive Dir Secondary Link */}
          {outputDirResolved && (
            <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-[11.5px]">
              <span
                title={outputDirResolved}
                className="truncate font-mono-num text-[#737d91]"
              >
                {getWorkspaceBasename(outputDirResolved) || 'summaries'}/
              </span>
              <button
                type="button"
                onClick={() => onOpenPathInExplorer(outputDirResolved)}
                className="inline-flex shrink-0 items-center gap-1 text-[#98a2b3] hover:text-emerald-300"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>打开归档目录</span>
              </button>
            </div>
          )}
        </form>

        {/* Pending Missed Summaries for Active Tab */}
        {activePending.length > 0 && (
          <div className="mb-3 space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-2.5">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>待补{PERIOD_LABELS[periodType]} ({activePending.length})</span>
            </div>
            <div className="space-y-1.5">
              {activePending.map((item) => {
                const tag = `pending-${item.periodType}-${item.periodKey}`;
                const isBusy = generating && generatingKey === tag;
                return (
                  <div
                    key={tag}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-[#15181f]/80 px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium text-[#edf0f7]">
                        {item.label}
                      </div>
                      <div className="font-mono-num text-[11px] text-[#8b95a8]">
                        {item.periodKey} · {item.reason}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={() =>
                          void runGenerate(
                            {
                              periodType: item.periodType,
                              periodKey: item.periodKey,
                            },
                            tag,
                          )
                        }
                        className="inline-flex h-6 items-center gap-1 rounded border border-amber-400/40 bg-amber-500/20 px-2 text-[11px] font-medium text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                      >
                        {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>补生成</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void onDismissPending(item.periodType, item.periodKey)
                        }
                        title="跳过本期，后续不再提示补总结"
                        className="inline-flex h-6 items-center rounded border border-white/[0.1] bg-white/[0.03] px-1.5 text-[11px] text-[#98a2b3] hover:border-white/[0.2] hover:text-white"
                      >
                        不总结
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Archive List Header */}
        <div className="mb-2 flex items-center justify-between px-0.5 text-[11.5px] text-[#8b95a8]">
          <span className="font-medium">
            历史归档 ({summaries.length})
          </span>
          <button
            type="button"
            onClick={() => void loadSummaries(periodType)}
            disabled={loadingList}
            title="刷新归档列表"
            className="inline-flex items-center gap-1 text-[#7c8599] hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loadingList ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>

        {/* Archive Chronological List */}
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {loadingList && summaries.length === 0 ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-14 animate-pulse rounded-lg border border-white/[0.06] bg-[#15181f]/60"
                />
              ))}
            </div>
          ) : summaries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#15181f]/40 px-3 py-8 text-center">
              <p className="text-[12.5px] font-medium text-[#98a2b3]">
                暂无{PERIOD_LABELS[periodType]}归档
              </p>
              <p className="mt-1 text-[11.5px] text-[#6d768a]">
                点击上方按钮即可自动采集任务与代码改动生成
              </p>
            </div>
          ) : (
            summaries.map((item) => {
              const isSelected = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                    isSelected
                      ? 'border-emerald-500/45 bg-emerald-500/[0.09]'
                      : 'border-white/[0.07] bg-[#15181f] hover:border-white/[0.16] hover:bg-[#191d26]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] font-medium text-[#edf0f7]">
                      {item.title}
                    </span>
                    <span className="font-mono-num shrink-0 rounded border border-white/[0.08] bg-[#101319] px-1.5 py-[1px] text-[10.5px] text-[#98a2b3]">
                      {item.periodKey}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#737d91]">
                    <span className="font-mono-num truncate">
                      {item.startDate === item.endDate
                        ? item.startDate
                        : `${item.startDate} ~ ${item.endDate}`}
                    </span>
                    <span className="font-mono-num shrink-0">
                      {formatLocalDateTime(item.updatedAt)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Column: Selected Summary Viewer / Editor */}
      <section className="flex min-h-0 flex-col bg-[#0d0f13]">
        {selectedSummary ? (
          <>
            {/* Top Summary Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] bg-[#101319]/80 px-4 py-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-[15px] font-semibold tracking-tight text-[#f3f5fa]">
                    {selectedSummary.title}
                  </h2>
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                    <Cpu className="h-3 w-3" />
                    {selectedSummary.modelUsed || 'DeepSeek V4.1 Flash'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#8b95a8]">
                  <span className="font-mono-num inline-flex items-center gap-1">
                    <Clock className="h-3 w-3 text-[#6d768a]" />
                    更新于 {formatLocalDateTime(selectedSummary.updatedAt)}
                  </span>

                  {selectedSummary.filePath && (
                    <div className="inline-flex max-w-full items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenPathInExplorer(selectedSummary.filePath!)
                        }
                        title={`打开归档文件：${selectedSummary.filePath}`}
                        className="inline-flex max-w-[360px] items-center gap-1 rounded border border-white/[0.08] bg-[#15181f] px-2 py-0.5 font-mono-num text-[11px] text-[#b5bece] transition hover:border-emerald-500/40 hover:text-emerald-300"
                      >
                        <FolderOpen className="h-3 w-3 shrink-0 text-emerald-400" />
                        <span className="truncate">
                          {selectedSummary.filePath}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenInVscode(selectedSummary.filePath!)}
                        title="在 VS Code 中打开此 Markdown 文件"
                        className="inline-flex h-5 items-center gap-1 rounded border border-sky-500/30 bg-sky-500/12 px-1.5 text-[11px] text-sky-300 transition hover:bg-sky-500/20"
                      >
                        <Code2 className="h-3 w-3" />
                        <span>VS Code</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Right Actions: Preview/Edit toggle, Regenerate, Delete */}
              <div className="flex shrink-0 items-center gap-1.5">
                <div className="inline-flex rounded-md border border-white/[0.08] bg-[#15181f] p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    className={`inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition ${
                      viewMode === 'preview'
                        ? 'bg-[#222735] text-white'
                        : 'text-[#8b95a8] hover:text-white'
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    <span>预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('edit')}
                    className={`inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition ${
                      viewMode === 'edit'
                        ? 'bg-[#222735] text-white'
                        : 'text-[#8b95a8] hover:text-white'
                    }`}
                  >
                    <Edit3 className="h-3 w-3" />
                    <span>编辑</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={generating}
                  onClick={() => void handleRegenerateSelected()}
                  title="重新采集数据并覆盖生成当前周期的总结"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.09] bg-[#15181f] px-2.5 text-[12px] text-[#cfd5e2] transition hover:border-white/[0.2] hover:bg-[#1b1f29] hover:text-white disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      generating && generatingKey === `regen-${selectedSummary.id}`
                        ? 'animate-spin text-emerald-400'
                        : ''
                    }`}
                  />
                  <span>重新生成</span>
                </button>

                <button
                  type="button"
                  disabled={deletingId === selectedSummary.id}
                  onClick={() => void handleDeleteSelected()}
                  title="删除此总结记录"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.09] bg-[#15181f] text-[#8b95a8] transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Collapsible Evidence Drawer ("采集依据") */}
            {selectedSummary.evidence && (
              <EvidenceDrawer
                evidence={selectedSummary.evidence}
                open={showEvidence}
                onToggle={() => setShowEvidence((v) => !v)}
              />
            )}

            {/* Main Markdown Preview or Editor */}
            {viewMode === 'preview' ? (
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <div className="mx-auto max-w-3xl">
                  <MarkdownPreview content={selectedSummary.markdown} />
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    placeholder="总结标题"
                    className="h-8 min-w-[220px] flex-1 rounded-md border border-white/[0.1] bg-[#15181f] px-2.5 text-[13px] font-medium text-[#edf0f7] outline-none focus:border-emerald-500/50"
                  />
                  <div className="flex items-center gap-2">
                    {hasUnsavedChanges && (
                      <span className="text-[11.5px] text-amber-300">
                        有未保存修改
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditTitle(selectedSummary.title);
                        setEditMarkdown(selectedSummary.markdown);
                        setViewMode('preview');
                      }}
                      className="inline-flex h-8 items-center rounded-md border border-white/[0.09] px-2.5 text-[12px] text-[#98a2b3] hover:bg-white/[0.05] hover:text-white"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={savingEdit || !hasUnsavedChanges}
                      onClick={() => void handleSaveEdit()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-500 px-3 text-[12px] font-semibold text-[#06130c] transition hover:bg-emerald-400 disabled:opacity-45"
                    >
                      {savingEdit ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>保存并同步 .md</span>
                    </button>
                  </div>
                </div>

                <textarea
                  value={editMarkdown}
                  onChange={(e) => setEditMarkdown(e.target.value)}
                  spellCheck={false}
                  className="min-h-0 flex-1 resize-none rounded-lg border border-white/[0.1] bg-[#101319] p-3.5 font-mono-num text-[12.5px] leading-6 text-[#e8ebf2] outline-none focus:border-emerald-500/50"
                />
              </div>
            )}
          </>
        ) : (
          /* Clean Empty State */
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.09] bg-[#15181f] text-emerald-400">
              <FileText className="h-5 w-5" />
            </div>
            <h3 className="text-[14.5px] font-semibold text-[#edf0f7]">
              选择或生成一份{PERIOD_LABELS[periodType]}
            </h3>
            <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-[#7c8599]">
              点击左侧「使用 DeepSeek V4.1 Flash 生成总结」，系统会自动汇总当前周期的任务流转、随手记进展、本地与 SSH 远端工作区 Git 提交及 AI 额度消耗，并同步写入 Markdown 归档。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function EvidenceDrawer({
  evidence,
  open,
  onToggle,
}: {
  evidence: SummaryEvidence;
  open: boolean;
  onToggle: () => void;
}) {
  const commitTotal = evidence.workspaces.reduce(
    (sum, ws) => sum + ws.commits.length,
    0,
  );

  return (
    <div className="border-b border-white/[0.08] bg-[#11141b]">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-[12px] transition hover:bg-white/[0.02]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-[#d4d9e5]">采集依据</span>
          <span className="font-mono-num rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-[1px] text-[11px] text-emerald-300">
            完成 {evidence.todoStats.completed.length}
          </span>
          <span className="font-mono-num rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-[1px] text-[11px] text-sky-300">
            进行中 {evidence.todoStats.inProgress.length}
          </span>
          <span className="font-mono-num rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[1px] text-[11px] text-[#b5bece]">
            进展笔记 {evidence.workLogs.length}
          </span>
          <span className="font-mono-num rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[1px] text-[11px] text-[#b5bece]">
            工作区 {evidence.workspaces.length} · Git 提交 {commitTotal}
          </span>
          {evidence.quotaSummary.length > 0 && (
            <span className="font-mono-num rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[1px] text-[11px] text-[#b5bece]">
              额度统计 {evidence.quotaSummary.length}
            </span>
          )}
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#8b95a8] transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="max-h-72 space-y-3 overflow-y-auto border-t border-white/[0.06] px-4 py-3 text-[12px]">
          {/* Todos summary */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-white/[0.07] bg-[#15181f] p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>已完成任务 ({evidence.todoStats.completed.length})</span>
              </div>
              {evidence.todoStats.completed.length > 0 ? (
                <ul className="space-y-1 text-[11.5px] text-[#cfd5e2]">
                  {evidence.todoStats.completed.map((t, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2">
                      <span className="truncate">{t.title}</span>
                      <span className="shrink-0 text-[10.5px] text-[#7c8599]">
                        {TODO_CATEGORY_LABELS[t.category]} · {TODO_COST_META[t.costTier].short}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11.5px] text-[#6d768a]">本周期无标记完成的任务</p>
              )}
            </div>

            <div className="rounded-lg border border-white/[0.07] bg-[#15181f] p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-sky-300">
                <span>推进中任务 ({evidence.todoStats.inProgress.length})</span>
                <span className="font-mono-num text-[11px] font-normal text-[#7c8599]">
                  新建 {evidence.todoStats.createdCount} · VS Code 打开 {evidence.todoStats.vscodeOpens}
                </span>
              </div>
              {evidence.todoStats.inProgress.length > 0 ? (
                <ul className="space-y-1 text-[11.5px] text-[#cfd5e2]">
                  {evidence.todoStats.inProgress.map((t, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2">
                      <span className="truncate">{t.title}</span>
                      <span className="shrink-0 text-[10.5px] text-[#7c8599]">
                        {TODO_CATEGORY_LABELS[t.category]} · {TODO_COST_META[t.costTier].short}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11.5px] text-[#6d768a]">暂无进行中任务</p>
              )}
            </div>
          </div>

          {/* Manual WorkLogs */}
          {evidence.workLogs.length > 0 && (
            <div className="rounded-lg border border-white/[0.07] bg-[#15181f] p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[#d4d9e5]">
                <NotebookPen className="h-3.5 w-3.5 text-emerald-400" />
                <span>随手记进展 ({evidence.workLogs.length})</span>
              </div>
              <ul className="space-y-1 text-[11.5px] text-[#cfd5e2]">
                {evidence.workLogs.map((log, idx) => (
                  <li key={idx} className="flex items-baseline gap-2">
                    <span className="font-mono-num shrink-0 text-[11px] text-[#737d91]">
                      {log.logDate}
                    </span>
                    {log.todoTitle && (
                      <span className="shrink-0 rounded bg-white/[0.05] px-1.5 py-[0.5px] text-[10.5px] text-[#98a2b3]">
                        {log.todoTitle}
                      </span>
                    )}
                    <span className="break-words">{log.content}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Workspaces Git & SSH */}
          {evidence.workspaces.length > 0 && (
            <div className="rounded-lg border border-white/[0.07] bg-[#15181f] p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[#d4d9e5]">
                <GitCommit className="h-3.5 w-3.5 text-sky-400" />
                <span>工作区代码活动 ({evidence.workspaces.length})</span>
              </div>
              <div className="space-y-2">
                {evidence.workspaces.map((ws, idx) => (
                  <div
                    key={idx}
                    className="rounded border border-white/[0.06] bg-[#101319] p-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-[0.5px] font-mono-num text-[10.5px] font-medium ${
                            ws.accessMode === 'ssh_remote'
                              ? 'border-sky-500/35 bg-sky-500/12 text-sky-300'
                              : 'border-white/[0.1] bg-white/[0.04] text-[#b5bece]'
                          }`}
                        >
                          {ws.accessMode === 'ssh_remote' ? (
                            <>
                              <Server className="h-3 w-3" />
                              SSH {ws.sshAlias || 'remote'}
                            </>
                          ) : (
                            <>
                              <HardDrive className="h-3 w-3" />
                              本地
                            </>
                          )}
                        </span>
                        <span
                          title={ws.remotePath || ws.workspacePath}
                          className="truncate font-mono-num text-[11.5px] text-[#edf0f7]"
                        >
                          {getWorkspaceBasename(ws.workspacePath)}
                        </span>
                      </div>
                      <div className="font-mono-num flex items-center gap-2 text-[11px] text-[#8b95a8]">
                        <span>提交 {ws.commits.length}</span>
                        {ws.uncommittedFiles.length > 0 && (
                          <span className="text-amber-300">
                            未提交 {ws.uncommittedFiles.length}
                          </span>
                        )}
                        {ws.modifiedFiles.length > 0 && (
                          <span>改动 {ws.modifiedFiles.length}</span>
                        )}
                      </div>
                    </div>

                    {ws.commits.length > 0 && (
                      <ul className="mt-1.5 space-y-0.5 text-[11px] text-[#98a2b3]">
                        {ws.commits.slice(0, 5).map((c) => (
                          <li key={c.hash} className="flex items-baseline gap-1.5">
                            <span className="font-mono-num shrink-0 text-[#6d768a]">
                              {c.hash.slice(0, 7)}
                            </span>
                            <span className="truncate text-[#cfd5e2]">
                              {c.subject}
                            </span>
                          </li>
                        ))}
                        {ws.commits.length > 5 && (
                          <li className="text-[#6d768a]">
                            … 其余 {ws.commits.length - 5} 条提交
                          </li>
                        )}
                      </ul>
                    )}

                    {ws.warning && (
                      <p className="mt-1 text-[11px] text-amber-300/90">
                        注意：{ws.warning}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quota Usage Stats */}
          {evidence.quotaSummary.length > 0 && (
            <div className="rounded-lg border border-white/[0.07] bg-[#15181f] p-2.5">
              <div className="mb-1.5 text-[11.5px] font-semibold text-[#d4d9e5]">
                AI 额度与消耗统计
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {evidence.quotaSummary.map((q, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded border border-white/[0.05] bg-[#101319] px-2 py-1 text-[11.5px]"
                  >
                    <span className="truncate text-[#cfd5e2]">
                      {q.providerName}
                      {q.model ? ` · ${q.model}` : ''}
                    </span>
                    <span className="font-mono-num shrink-0 text-[11px] text-[#98a2b3]">
                      {q.remainingNote
                        ? q.remainingNote
                        : [
                            q.requests !== undefined ? `${q.requests} req` : null,
                            q.totalTokens !== undefined
                              ? formatCompactTokens(q.totalTokens)
                              : null,
                            q.billedCostUsd !== undefined
                              ? formatUsd(q.billedCostUsd)
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '--'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Extra Note / Rollup Sources */}
          {(evidence.extraNote || (evidence.sourceSummaryKeys && evidence.sourceSummaryKeys.length > 0)) && (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#8b95a8]">
              {evidence.sourceSummaryKeys && evidence.sourceSummaryKeys.length > 0 && (
                <span>
                  汇总来源：
                  <span className="font-mono-num text-[#cfd5e2]">
                    {evidence.sourceSummaryKeys.join(', ')}
                  </span>
                </span>
              )}
              {evidence.extraNote && (
                <span>补充说明：{evidence.extraNote}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Filter,
  RefreshCw,
} from 'lucide-react';
import type {
  AppSettings,
  DailyUsagePoint,
  QuotaSnapshot,
  QuotaWindow,
} from '@quota/shared';
import {
  CATEGORY_LABELS,
  URGENCY_META,
  clampPercent,
  formatAmount,
  formatCompactTokens,
  formatPercent,
  formatRelativeSync,
  formatUsd,
  getBarColorClass,
  getPercentTextClass,
  getPrimaryWindow,
  openExternalUrl,
} from '../lib/format';
import {
  formatCountdown,
  formatResetAbsolute,
  useLiveNow,
} from '../hooks/useLiveCountdown';

interface QuotaCardProps {
  snapshot: QuotaSnapshot;
  settings: AppSettings;
  refreshing: boolean;
  miniMode: boolean;
  isFiltered: boolean;
  onRefresh: (providerId: string) => void;
  onToggleFilter: (providerId: string) => void;
}

function getProviderMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const words = trimmed.split(/\s+/);
  if (words.length >= 2) {
    const a = words[0]?.[0] ?? '';
    const b = words[1]?.[0] ?? '';
    return (a + b).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function formatWindowHeadlineMetric(win: QuotaWindow): {
  primaryText: string;
  secondaryText?: string;
} {
  if (
    win.kind === 'balance' ||
    (win.remainingAmount !== undefined &&
      win.remainingAmount !== null &&
      win.limitAmount !== undefined &&
      win.limitAmount !== null)
  ) {
    const rem = formatAmount(win.remainingAmount, win.unit);
    const lim = formatAmount(win.limitAmount, win.unit);
    return {
      primaryText: win.limitAmount ? `${rem} / ${lim}` : rem,
      secondaryText:
        win.remainingPercent !== null ? formatPercent(win.remainingPercent) : undefined,
    };
  }

  if (win.remainingPercent !== null) {
    return {
      primaryText: `剩余 ${formatPercent(win.remainingPercent)}`,
      secondaryText:
        win.remainingAmount !== undefined && win.remainingAmount !== null
          ? formatAmount(win.remainingAmount, win.unit)
          : undefined,
    };
  }

  if (win.remainingAmount !== undefined && win.remainingAmount !== null) {
    return { primaryText: formatAmount(win.remainingAmount, win.unit) };
  }

  if (win.kind === 'subscription') {
    return { primaryText: '有效' };
  }

  return { primaryText: '--' };
}

function DailySparkbar({ points }: { points: DailyUsagePoint[] }) {
  const recent = points.slice(-7);
  const maxCost = Math.max(
    0.01,
    ...recent.map((p) => p.billedCostUsd ?? p.requests ?? 0),
  );
  const useCost = recent.some((p) => (p.billedCostUsd ?? 0) > 0);
  const totalCost = recent.reduce((sum, p) => sum + (p.billedCostUsd ?? 0), 0);
  const totalReq = recent.reduce((sum, p) => sum + (p.requests ?? 0), 0);

  return (
    <div className="rounded-md border border-white/[0.06] bg-[#101319] p-2.5">
      <div className="mb-2 flex items-center justify-between text-[11px]">
        <span className="font-medium text-[#98a2b3]">近 {recent.length} 天用量趋势</span>
        <span className="font-mono-num text-[#c7cddb]">
          {useCost ? `合计 ${formatUsd(totalCost)}` : `${totalReq} 次请求`}
        </span>
      </div>
      <div className="flex h-12 items-end gap-1.5">
        {recent.map((pt) => {
          const val = useCost ? (pt.billedCostUsd ?? 0) : (pt.requests ?? 0);
          const ratio = Math.max(0.08, Math.min(1, val / maxCost));
          const shortDate = pt.date.length >= 10 ? pt.date.slice(5) : pt.date;
          return (
            <div
              key={pt.date}
              title={`${pt.date} · 费用 ${formatUsd(pt.billedCostUsd)} · 请求 ${pt.requests ?? 0} · Tokens ${formatCompactTokens(pt.totalTokens)}`}
              className="group flex flex-1 flex-col items-center gap-1"
            >
              <div className="flex h-8 w-full items-end">
                <div
                  style={{ height: `${Math.round(ratio * 100)}%` }}
                  className="w-full rounded-t-[2px] bg-emerald-500/55 transition group-hover:bg-emerald-400"
                />
              </div>
              <span className="font-mono-num text-[11px] leading-none text-[#7b8498]">
                {shortDate}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function QuotaCard({
  snapshot,
  settings,
  refreshing,
  miniMode,
  isFiltered,
  onRefresh,
  onToggleFilter,
}: QuotaCardProps) {
  const [expanded, setExpanded] = useState(false);
  const nowMs = useLiveNow();

  const urgencyMeta = URGENCY_META[snapshot.urgency];
  const primaryWindow = useMemo(() => getPrimaryWindow(snapshot), [snapshot]);

  // Select top windows for card face (up to 4 in full mode)
  const summaryWindows = useMemo(() => {
    if (snapshot.windows.length <= 4) return snapshot.windows;
    const primaries = snapshot.windows.filter((w) => w.isPrimary);
    const others = snapshot.windows.filter((w) => !w.isPrimary);
    return [...primaries, ...others].slice(0, 4);
  }, [snapshot.windows]);

  const warnThreshold = settings.warningThresholdPercent;
  const critThreshold = settings.criticalThresholdPercent;

  // Ultra-compact Mini Mode card
  if (miniMode) {
    const percent = clampPercent(primaryWindow?.remainingPercent);
    const countdown = primaryWindow
      ? formatCountdown(primaryWindow.resetsAt, nowMs)
      : '';
    const barColor = getBarColorClass(percent, warnThreshold, critThreshold);
    const textColor = getPercentTextClass(percent, warnThreshold, critThreshold);
    const metric = primaryWindow ? formatWindowHeadlineMetric(primaryWindow) : null;

    return (
      <div className="surface-card rounded-lg px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: snapshot.accentColor || '#34d399' }}
            />
            <span className="truncate text-[12.5px] font-medium text-[#e8ebf2]">
              {snapshot.name}
            </span>
            {snapshot.urgency === 'use_soon' && (
              <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-amber-300">
                优先用
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className={`font-mono-num text-[12px] font-semibold ${textColor}`}>
              {metric?.secondaryText ??
                (percent !== null ? formatPercent(percent) : metric?.primaryText ?? '--')}
            </span>
            {countdown && (
              <span className="font-mono-num text-[11px] text-[#7e8799]">
                {countdown}
              </span>
            )}
            <button
              type="button"
              onClick={() => onRefresh(snapshot.providerId)}
              disabled={refreshing}
              title="刷新此平台"
              className="rounded p-0.5 text-[#667085] transition hover:bg-white/[0.06] hover:text-white"
            >
              <RefreshCw
                className={`h-3 w-3 ${refreshing ? 'animate-spin text-emerald-400' : ''}`}
              />
            </button>
          </div>
        </div>

        <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${percent ?? 0}%` }}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`surface-card overflow-hidden rounded-xl ${
        isFiltered ? 'ring-1 ring-emerald-500/50 border-emerald-500/40' : ''
      }`}
    >
      {/* Top interactive summary area */}
      <div className="p-3">
        {/* Row 1: Platform Identity + Badges + Actions */}
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-[11px] font-bold tracking-tight"
              style={{
                borderColor: `${snapshot.accentColor || '#34d399'}44`,
                backgroundColor: `${snapshot.accentColor || '#34d399'}18`,
                color: snapshot.accentColor || '#34d399',
              }}
            >
              {getProviderMonogram(snapshot.name)}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[13.5px] font-semibold text-[#edf0f7]">
                  {snapshot.name}
                </span>
                <span className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-[1px] text-[10px] font-medium text-[#8b95a8]">
                  {CATEGORY_LABELS[snapshot.category]}
                </span>
                {snapshot.planName &&
                  snapshot.planName.trim().toLowerCase() !==
                    snapshot.name.trim().toLowerCase() && (
                    <span className="hidden truncate rounded border border-white/[0.06] bg-white/[0.025] px-1.5 py-[1px] text-[10.5px] text-[#98a2b3] sm:inline">
                      {snapshot.planName}
                    </span>
                  )}
                {urgencyMeta.showBadge && (
                  <span
                    className={`rounded border px-1.5 py-[1px] text-[10px] font-medium ${urgencyMeta.badgeClass}`}
                  >
                    {urgencyMeta.label}
                  </span>
                )}
                {snapshot.stale && (
                  <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-[1px] text-[10px] font-medium text-amber-300">
                    离线缓存
                  </span>
                )}
                {snapshot.status === 'unconfigured' && (
                  <span className="rounded border border-zinc-500/30 bg-zinc-500/10 px-1.5 py-[1px] text-[10px] font-medium text-zinc-400">
                    未配置
                  </span>
                )}
              </div>

              {(snapshot.subtitle ||
                (snapshot.urgency !== 'plenty' && snapshot.urgencyHint)) && (
                <p className="mt-0.5 truncate text-[11.5px] text-[#737d91]">
                  {snapshot.urgency !== 'plenty' && snapshot.urgencyHint
                    ? snapshot.urgencyHint
                    : snapshot.subtitle}
                </p>
              )}
            </div>
          </button>

          {/* Compact icon actions */}
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleFilter(snapshot.providerId)}
              title={isFiltered ? '取消按此平台筛选任务' : '仅看此平台相关任务'}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition ${
                isFiltered
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-transparent text-[#6f798c] hover:border-white/[0.1] hover:bg-white/[0.05] hover:text-[#e8ebf2]'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
            </button>

            {snapshot.websiteUrl && (
              <button
                type="button"
                onClick={() => openExternalUrl(snapshot.websiteUrl!)}
                title="打开控制台网页"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[#6f798c] transition hover:border-white/[0.1] hover:bg-white/[0.05] hover:text-[#e8ebf2]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => onRefresh(snapshot.providerId)}
              disabled={refreshing}
              title={`刷新 ${snapshot.name}（上次同步：${formatRelativeSync(snapshot.fetchedAt, nowMs)}）`}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[#6f798c] transition hover:border-white/[0.1] hover:bg-white/[0.05] hover:text-[#e8ebf2] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-emerald-400' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? '收起详情' : '展开详细窗口与统计'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-[#6f798c] transition hover:border-white/[0.1] hover:bg-white/[0.05] hover:text-[#e8ebf2]"
            >
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Row 2: Compact CC-Switch style quota window rows + 3px progress bars */}
        {summaryWindows.length > 0 ? (
          <div className="mt-2.5 space-y-2">
            {summaryWindows.map((win) => {
              const percent = clampPercent(win.remainingPercent);
              const barColor = getBarColorClass(percent, warnThreshold, critThreshold);
              const textColor = getPercentTextClass(percent, warnThreshold, critThreshold);
              const countdown = formatCountdown(win.resetsAt, nowMs);
              const metric = formatWindowHeadlineMetric(win);

              return (
                <div key={win.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-[#b5bece]">
                        {win.group ? `${win.group} · ${win.label}` : win.label}
                      </span>
                      {win.isPrimary && (
                        <span className="h-1 w-1 shrink-0 rounded-full bg-emerald-400/80" />
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <span className={`font-mono-num font-semibold ${textColor}`}>
                        {metric.primaryText}
                      </span>
                      {metric.secondaryText && (
                        <span className="font-mono-num text-[11px] text-[#8b95a8]">
                          {metric.secondaryText}
                        </span>
                      )}
                      {countdown && (
                        <span
                          title={
                            win.resetsAt
                              ? `重置时间：${formatResetAbsolute(win.resetsAt)}`
                              : undefined
                          }
                          className="inline-flex items-center gap-1 font-mono-num text-[11px] text-[#7f899d]"
                        >
                          <Clock className="h-3 w-3 text-[#5c6578]" />
                          {countdown}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Thin 3px progress bar (only for percentage windows, skip expiry-only rows) */}
                  {percent !== null && (
                    <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}

            {snapshot.windows.length > summaryWindows.length && !expanded && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="text-[11px] text-[#7b8498] transition hover:text-[#cfd5e2]"
              >
                + 还有 {snapshot.windows.length - summaryWindows.length} 个子窗口，点击展开
              </button>
            )}
          </div>
        ) : (
          <div className="mt-2.5 rounded-md border border-dashed border-white/[0.07] bg-white/[0.015] px-2.5 py-2 text-[11.5px] text-[#7b8498]">
            {snapshot.status === 'loading'
              ? '正在获取额度数据…'
              : snapshot.headline || '暂无可用额度窗口数据'}
          </div>
        )}

        {/* Error / stale notice — never hides last known good windows */}
        {(snapshot.status === 'error' || snapshot.error) && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-rose-500/25 bg-rose-500/[0.08] px-2.5 py-1.5 text-[11px] text-rose-200/90">
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="truncate" title={snapshot.error ?? undefined}>
                {snapshot.error || '最近一次同步失败，当前展示缓存数据'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onRefresh(snapshot.providerId)}
              disabled={refreshing}
              className="shrink-0 rounded border border-rose-400/30 bg-rose-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-200 transition hover:bg-rose-500/25"
            >
              重试
            </button>
          </div>
        )}
      </div>

      {/* Expandable detail drawer */}
      {expanded && (
        <div className="space-y-3 border-t border-white/[0.07] bg-[#11141b] px-3 py-3">
          {/* Full window breakdown with exact reset timestamps */}
          {snapshot.windows.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#7c8599]">
                <span className="font-medium">额度窗口明细</span>
                <span className="font-mono-num">
                  同步于 {formatRelativeSync(snapshot.fetchedAt, nowMs)}
                  {snapshot.latencyMs ? ` · ${snapshot.latencyMs}ms` : ''}
                </span>
              </div>
              <div className="divide-y divide-white/[0.05] rounded-md border border-white/[0.06] bg-[#15181f]/80">
                {snapshot.windows.map((win) => {
                  const percent = clampPercent(win.remainingPercent);
                  const countdown = formatCountdown(win.resetsAt, nowMs);
                  const resetAbs = formatResetAbsolute(win.resetsAt);
                  const textColor = getPercentTextClass(
                    percent,
                    warnThreshold,
                    critThreshold,
                  );

                  return (
                    <div
                      key={win.id}
                      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2.5 py-1.5 text-[11.5px]"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-[#d4d9e5]">
                          {win.group ? `${win.group} / ${win.label}` : win.label}
                        </span>
                        {win.usedAmount !== undefined &&
                          win.usedAmount !== null &&
                          win.limitAmount !== undefined &&
                          win.limitAmount !== null && (
                            <span className="ml-2 font-mono-num text-[10.5px] text-[#7b8498]">
                              已用 {formatAmount(win.usedAmount, win.unit)} /{' '}
                              {formatAmount(win.limitAmount, win.unit)}
                            </span>
                          )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5 font-mono-num">
                        <span className={`font-semibold ${textColor}`}>
                          {percent !== null ? formatPercent(percent) : '--'}
                        </span>
                        {win.resetsAt && (
                          <span className="text-[10.5px] text-[#8b95a8]">
                            {resetAbs}
                            {countdown ? ` (${countdown})` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 7-day sparkbar for relay / Sub2API */}
          {snapshot.dailyUsage && snapshot.dailyUsage.length > 0 && (
            <DailySparkbar points={snapshot.dailyUsage} />
          )}

          {/* Top model stats table */}
          {snapshot.modelStats && snapshot.modelStats.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-[#7c8599]">
                高频模型消耗统计
              </div>
              <div className="overflow-hidden rounded-md border border-white/[0.06] bg-[#15181f]/80">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-white/[0.06] text-[#6f798c]">
                      <th className="px-2.5 py-1.5 font-medium">模型</th>
                      <th className="px-2 py-1.5 text-right font-medium">请求</th>
                      <th className="px-2 py-1.5 text-right font-medium">Tokens</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">费用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.04]">
                    {snapshot.modelStats.slice(0, 6).map((stat) => (
                      <tr key={stat.model} className="text-[#c9d0de]">
                        <td className="max-w-[160px] truncate px-2.5 py-1 font-mono-num text-[10.5px]">
                          {stat.model}
                        </td>
                        <td className="px-2 py-1 text-right font-mono-num text-[#98a2b3]">
                          {stat.requests ?? '--'}
                        </td>
                        <td className="px-2 py-1 text-right font-mono-num text-[#98a2b3]">
                          {formatCompactTokens(stat.totalTokens)}
                        </td>
                        <td className="px-2.5 py-1 text-right font-mono-num text-emerald-300/90">
                          {stat.billedCostUsd !== undefined
                            ? formatUsd(stat.billedCostUsd)
                            : '--'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Supported models tags */}
          {snapshot.supportedModels && snapshot.supportedModels.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-[#7c8599]">
                可用模型
              </div>
              <div className="flex flex-wrap gap-1">
                {snapshot.supportedModels.map((model) => (
                  <span
                    key={model}
                    className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 font-mono-num text-[10.5px] text-[#aeb7c8]"
                  >
                    {model}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

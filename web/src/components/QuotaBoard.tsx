import { useMemo } from 'react';
import { Flame, Plus, ShieldCheck, AlertCircle, X } from 'lucide-react';
import type { AppSettings, QuotaSnapshot } from '@quota/shared';
import { QuotaCard } from './QuotaCard';

interface QuotaBoardProps {
  snapshots: QuotaSnapshot[];
  settings: AppSettings;
  loading: boolean;
  miniMode: boolean;
  refreshingProviders: Record<string, boolean>;
  selectedProviderFilter: string | null;
  onRefreshProvider: (providerId: string) => void;
  onToggleProviderFilter: (providerId: string) => void;
  onOpenProviders: () => void;
}

export function QuotaBoard({
  snapshots,
  settings,
  loading,
  miniMode,
  refreshingProviders,
  selectedProviderFilter,
  onRefreshProvider,
  onToggleProviderFilter,
  onOpenProviders,
}: QuotaBoardProps) {
  const stats = useMemo(() => {
    let healthy = 0;
    let useSoon = 0;
    let alertCount = 0;
    for (const s of snapshots) {
      if (!s.enabled) continue;
      if (s.urgency === 'use_soon') {
        useSoon += 1;
        healthy += 1;
      } else if (s.urgency === 'plenty') {
        healthy += 1;
      } else if (s.urgency === 'critical' || s.urgency === 'exhausted') {
        alertCount += 1;
      }
    }
    return { healthy, useSoon, alertCount, total: snapshots.length };
  }, [snapshots]);

  const filteredSnapshot = useMemo(
    () =>
      selectedProviderFilter
        ? snapshots.find((s) => s.providerId === selectedProviderFilter) ?? null
        : null,
    [selectedProviderFilter, snapshots],
  );

  return (
    <section
      className={`flex min-h-0 flex-col ${
        miniMode ? 'p-2.5' : 'border-b border-white/[0.08] p-3.5 lg:border-r lg:border-b-0'
      }`}
    >
      {/* Pane Header */}
      {!miniMode && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold tracking-tight text-[#edf0f7]">
              订阅额度监控
            </h2>
            <span className="font-mono-num rounded bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-[#8b95a8]">
              {stats.total}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
              <ShieldCheck className="h-3 w-3" />
              <span className="font-mono-num">{stats.healthy}</span> 充裕
            </span>
            {stats.useSoon > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/12 px-2 py-0.5 text-amber-300">
                <Flame className="h-3 w-3" />
                <span className="font-mono-num">{stats.useSoon}</span> 优先消耗
              </span>
            )}
            {stats.alertCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/25 bg-rose-500/12 px-2 py-0.5 text-rose-300">
                <AlertCircle className="h-3 w-3" />
                <span className="font-mono-num">{stats.alertCount}</span> 紧张
              </span>
            )}
          </div>
        </div>
      )}

      {/* Active filter hint */}
      {!miniMode && filteredSnapshot && (
        <div className="mb-2.5 flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/[0.08] px-2.5 py-1.5 text-[11.5px] text-emerald-200">
          <span>
            右侧任务列表已按 <strong>{filteredSnapshot.name}</strong> 筛选
          </span>
          <button
            type="button"
            onClick={() => onToggleProviderFilter(filteredSnapshot.providerId)}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
          >
            <X className="h-3 w-3" />
            清除
          </button>
        </div>
      )}

      {/* Quota cards list */}
      <div className={`min-h-0 flex-1 overflow-y-auto pr-0.5 ${miniMode ? 'space-y-1.5' : 'space-y-2.5'}`}>
        {loading && snapshots.length === 0 ? (
          <div className="space-y-2.5">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-28 animate-pulse rounded-xl border border-white/[0.06] bg-[#15181f]"
              />
            ))}
          </div>
        ) : snapshots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#15181f]/60 p-6 text-center text-[12.5px] text-[#7e8799]">
            暂未检测到已配置的订阅平台
          </div>
        ) : (
          snapshots.map((snapshot) => (
            <QuotaCard
              key={snapshot.providerId}
              snapshot={snapshot}
              settings={settings}
              refreshing={Boolean(refreshingProviders[snapshot.providerId])}
              miniMode={miniMode}
              isFiltered={selectedProviderFilter === snapshot.providerId}
              onRefresh={onRefreshProvider}
              onToggleFilter={onToggleProviderFilter}
            />
          ))
        )}

        {/* Bottom extensible CTA */}
        {!miniMode && (
          <button
            type="button"
            onClick={onOpenProviders}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/[0.1] bg-white/[0.015] py-2.5 text-[12px] font-medium text-[#8b95a8] transition hover:border-emerald-500/35 hover:bg-emerald-500/[0.05] hover:text-emerald-300"
          >
            <Plus className="h-3.5 w-3.5" />
            接入更多订阅 / 中转站
          </button>
        )}
      </div>
    </section>
  );
}

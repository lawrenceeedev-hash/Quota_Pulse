import type {
  PendingSummaryPrompt,
  SummaryPeriodType,
  WorkSummaryRecord,
} from '@quota/shared';
import type { AppDatabase } from '../db/database.js';
import type { ProviderStore } from './providerStore.js';
import type { SummaryService } from './summaryService.js';
import {
  addDaysLocal,
  formatLocalDate,
  resolvePeriodRange,
} from './workLogStore.js';

export type SummarySchedulerEvent =
  | { type: 'generated'; summary: WorkSummaryRecord; trigger: 'auto' }
  | { type: 'missed_reminder'; pending: PendingSummaryPrompt[] }
  | { type: 'pending_changed'; pending: PendingSummaryPrompt[] };

export type SummarySchedulerListener = (event: SummarySchedulerEvent) => void;

export class SummaryScheduler {
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<SummarySchedulerListener>();
  private dismissed = new Set<string>();
  private attemptedAutoKeys = new Set<string>();
  private startupChecked = false;
  private running = false;

  constructor(
    private readonly database: AppDatabase,
    private readonly summaryService: SummaryService,
    private readonly providerStore: ProviderStore,
  ) {}

  public subscribe(listener: SummarySchedulerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: SummarySchedulerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // isolate listener error
      }
    }
  }

  private makeKey(periodType: SummaryPeriodType, periodKey: string): string {
    return `${periodType}:${periodKey}`;
  }

  private isSkipped(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): boolean {
    if (this.dismissed.has(this.makeKey(periodType, periodKey))) {
      return true;
    }
    const row = this.database.db
      .prepare(
        'SELECT 1 FROM skipped_summaries WHERE period_type = ? AND period_key = ? LIMIT 1',
      )
      .get(periodType, periodKey);
    return Boolean(row);
  }

  public clearSkipped(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): void {
    this.dismissed.delete(this.makeKey(periodType, periodKey));
    this.database.db
      .prepare(
        'DELETE FROM skipped_summaries WHERE period_type = ? AND period_key = ?',
      )
      .run(periodType, periodKey);
  }

  public dismissPending(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): PendingSummaryPrompt[] {
    this.dismissed.add(this.makeKey(periodType, periodKey));
    this.database.db
      .prepare(
        `INSERT INTO skipped_summaries (period_type, period_key, skipped_at)
         VALUES (?, ?, ?)
         ON CONFLICT(period_type, period_key) DO UPDATE SET skipped_at = excluded.skipped_at`,
      )
      .run(periodType, periodKey, new Date().toISOString());
    const pending = this.getPendingSummaries();
    this.emit({ type: 'pending_changed', pending });
    return pending;
  }

  public dismissAllPending(now: Date = new Date()): PendingSummaryPrompt[] {
    const current = this.getPendingSummaries(now);
    const ts = new Date().toISOString();
    const stmt = this.database.db.prepare(
      `INSERT INTO skipped_summaries (period_type, period_key, skipped_at)
       VALUES (?, ?, ?)
       ON CONFLICT(period_type, period_key) DO UPDATE SET skipped_at = excluded.skipped_at`,
    );
    for (const item of current) {
      this.dismissed.add(this.makeKey(item.periodType, item.periodKey));
      stmt.run(item.periodType, item.periodKey, ts);
    }
    const pending = this.getPendingSummaries(now);
    this.emit({ type: 'pending_changed', pending });
    return pending;
  }

  /**
   * Computes which past periods are missing a generated summary and should be
   * reminded to the user (e.g., PC was powered off at 23:50 yesterday, or missed Monday/1st).
   */
  public getPendingSummaries(now: Date = new Date()): PendingSummaryPrompt[] {
    const settings = this.providerStore.getSettings().summary;
    if (!settings.enabled || !settings.remindMissedOnStartup) {
      return [];
    }

    const pending: PendingSummaryPrompt[] = [];

    // 1. Yesterday's daily summary (missed if PC was off at 23:50)
    const yesterday = formatLocalDate(addDaysLocal(now, -1));
    const yesterdayRange = resolvePeriodRange('daily', yesterday, now);
    if (
      !this.summaryService.hasSummary('daily', yesterdayRange.periodKey) &&
      !this.isSkipped('daily', yesterdayRange.periodKey)
    ) {
      pending.push({
        periodType: 'daily',
        periodKey: yesterdayRange.periodKey,
        label: `昨日日报 (${yesterdayRange.periodKey})`,
        reason: '昨晚定时总结未执行（可能已关机），建议补生成',
        startDate: yesterdayRange.startDate,
        endDate: yesterdayRange.endDate,
      });
    }

    // 2. Previous completed natural week summary
    const prevWeek = resolvePeriodRange('weekly', undefined, now);
    if (
      !this.summaryService.hasSummary('weekly', prevWeek.periodKey) &&
      !this.isSkipped('weekly', prevWeek.periodKey)
    ) {
      pending.push({
        periodType: 'weekly',
        periodKey: prevWeek.periodKey,
        label: `上周周报 (${prevWeek.periodKey})`,
        reason: `上周 (${prevWeek.startDate} ~ ${prevWeek.endDate}) 周报尚未生成`,
        startDate: prevWeek.startDate,
        endDate: prevWeek.endDate,
      });
    }

    // 3. Previous completed natural month summary
    const prevMonth = resolvePeriodRange('monthly', undefined, now);
    if (
      !this.summaryService.hasSummary('monthly', prevMonth.periodKey) &&
      !this.isSkipped('monthly', prevMonth.periodKey)
    ) {
      pending.push({
        periodType: 'monthly',
        periodKey: prevMonth.periodKey,
        label: `上月月报 (${prevMonth.periodKey})`,
        reason: `上月 (${prevMonth.periodKey}) 月报尚未生成`,
        startDate: prevMonth.startDate,
        endDate: prevMonth.endDate,
      });
    }

    return pending;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;

    // Run startup check shortly after boot so adapters/DB are warmed up
    const bootTimer = setTimeout(() => {
      void this.runCheck(new Date(), true);
    }, 6_000);
    bootTimer.unref?.();

    // Check every 60 seconds for 23:50 daily trigger or date rollover (Monday / 1st)
    this.timer = setInterval(() => {
      void this.runCheck(new Date(), false);
    }, 60_000);
    this.timer.unref?.();
  }

  public stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async runCheck(now: Date = new Date(), isStartup = false): Promise<void> {
    const settings = this.providerStore.getSettings().summary;
    if (!settings.enabled) return;

    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const currentHHMM = `${hh}:${mm}`;

    // 1. Daily auto-trigger at configured time (default 23:50)
    if (currentHHMM >= settings.dailyTriggerTime) {
      const todayKey = formatLocalDate(now);
      const autoKey = this.makeKey('daily', todayKey);
      if (
        !this.attemptedAutoKeys.has(autoKey) &&
        !this.summaryService.hasSummary('daily', todayKey)
      ) {
        this.attemptedAutoKeys.add(autoKey);
        try {
          const summary = await this.summaryService.generate(
            { periodType: 'daily', periodKey: todayKey },
            now,
          );
          this.emit({ type: 'generated', summary, trigger: 'auto' });
        } catch {
          // Non-fatal; user can still trigger manually or via missed reminder
        }
      }
    }

    // 2. Weekly auto-trigger on Monday first app launch (NOT at 23:50)
    const isMonday = now.getDay() === 1;
    if (isMonday && settings.autoGenerateWeeklyOnMonday) {
      const prevWeek = resolvePeriodRange('weekly', undefined, now);
      const autoKey = this.makeKey('weekly', prevWeek.periodKey);
      if (
        !this.attemptedAutoKeys.has(autoKey) &&
        !this.summaryService.hasSummary('weekly', prevWeek.periodKey)
      ) {
        this.attemptedAutoKeys.add(autoKey);
        try {
          const summary = await this.summaryService.generate(
            { periodType: 'weekly', periodKey: prevWeek.periodKey },
            now,
          );
          this.emit({ type: 'generated', summary, trigger: 'auto' });
        } catch {
          // falls through to pending reminder
        }
      }
    }

    // 3. Monthly auto-trigger on 1st of month first app launch (NOT at 23:50)
    const isFirstOfMonth = now.getDate() === 1;
    if (isFirstOfMonth && settings.autoGenerateMonthlyOnFirst) {
      const prevMonth = resolvePeriodRange('monthly', undefined, now);
      const autoKey = this.makeKey('monthly', prevMonth.periodKey);
      if (
        !this.attemptedAutoKeys.has(autoKey) &&
        !this.summaryService.hasSummary('monthly', prevMonth.periodKey)
      ) {
        this.attemptedAutoKeys.add(autoKey);
        try {
          const summary = await this.summaryService.generate(
            { periodType: 'monthly', periodKey: prevMonth.periodKey },
            now,
          );
          this.emit({ type: 'generated', summary, trigger: 'auto' });
        } catch {
          // falls through to pending reminder
        }
      }
    }

    // 4. Startup missed-summary reminder notification
    if (isStartup && !this.startupChecked) {
      this.startupChecked = true;
      const pending = this.getPendingSummaries(now);
      if (pending.length > 0) {
        this.emit({ type: 'missed_reminder', pending });
      }
    }
  }
}

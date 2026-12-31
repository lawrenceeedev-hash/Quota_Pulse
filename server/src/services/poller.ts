import type { QuotaSnapshot } from '@quota/shared';
import {
  buildAllAdapters,
  createCustomAdapter,
  sanitizeErrorMessage,
  type QuotaAdapter,
} from '../adapters/index.js';
import type { AppDatabase } from '../db/database.js';
import type { ProviderStore } from './providerStore.js';

export type PollerListener = (snapshots: QuotaSnapshot[]) => void;

const HISTORY_RECORD_INTERVAL_MS = 15 * 60 * 1000;
const ERROR_RETRY_DELAYS_MS = [8_000, 20_000, 45_000] as const;

export class QuotaPoller {
  private adapters = new Map<string, QuotaAdapter>();
  private snapshots = new Map<string, QuotaSnapshot>();
  private timers = new Map<string, NodeJS.Timeout>();
  private retryTimers = new Map<string, NodeJS.Timeout>();
  private consecutiveFailures = new Map<string, number>();
  private inFlight = new Map<string, Promise<QuotaSnapshot>>();
  private inFlightControllers = new Map<string, AbortController>();
  private lastHistoryRecorded = new Map<string, number>();
  private listeners = new Set<PollerListener>();
  private configVersion = 0;
  private running = false;

  constructor(
    private readonly database: AppDatabase,
    private readonly providerStore: ProviderStore,
  ) {}

  public subscribe(listener: PollerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const list = this.getSnapshots();
    for (const listener of this.listeners) {
      try {
        listener(list);
      } catch {
        // isolate listener errors
      }
    }
  }

  public getSnapshots(): QuotaSnapshot[] {
    const ordered: QuotaSnapshot[] = [];
    for (const id of this.adapters.keys()) {
      const snap = this.snapshots.get(id);
      if (snap) ordered.push(snap);
    }
    return ordered;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.reloadAdapters();
    void this.refreshAll();
  }

  public stop(): void {
    this.running = false;
    this.configVersion += 1;
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.consecutiveFailures.clear();
    for (const controller of this.inFlightControllers.values()) {
      controller.abort();
    }
    this.inFlightControllers.clear();
    this.inFlight.clear();
  }

  public reloadAdapters(): void {
    this.configVersion += 1;
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.consecutiveFailures.clear();
    for (const controller of this.inFlightControllers.values()) {
      controller.abort();
    }
    this.inFlightControllers.clear();
    this.inFlight.clear();

    const settings = this.providerStore.getSettings();
    const customProviders = this.providerStore.listResolved();
    const list = buildAllAdapters(customProviders, settings);

    const nextIds = new Set(list.map((a) => a.id));
    for (const oldId of Array.from(this.snapshots.keys())) {
      if (!nextIds.has(oldId)) {
        this.snapshots.delete(oldId);
        this.lastHistoryRecorded.delete(oldId);
      }
    }

    this.adapters.clear();
    for (const adapter of list) {
      this.adapters.set(adapter.id, adapter);
      if (!this.snapshots.has(adapter.id)) {
        this.snapshots.set(adapter.id, {
          providerId: adapter.id,
          name: adapter.name,
          kind: adapter.kind,
          category: 'official',
          accentColor: '#64748b',
          source: 'auto_local',
          enabled: true,
          status: 'loading',
          stale: false,
          urgency: 'unknown',
          windows: [],
          fetchedAt: null,
          nextRefreshAt: null,
        });
      }

      if (this.running) {
        const intervalSec =
          settings.pollIntervalsSec[adapter.id] ?? adapter.defaultPollIntervalSec;
        const clampedMs = Math.max(30, intervalSec) * 1000;
        const timer = setInterval(() => {
          void this.refreshOne(adapter.id);
        }, clampedMs);
        timer.unref?.();
        this.timers.set(adapter.id, timer);
      }
    }
    this.emit();
  }

  public async refreshAll(): Promise<QuotaSnapshot[]> {
    const ids = Array.from(this.adapters.keys());
    await Promise.allSettled(ids.map((id) => this.refreshOne(id)));
    return this.getSnapshots();
  }

  public async refreshOne(providerId: string): Promise<QuotaSnapshot> {
    const adapter = this.adapters.get(providerId);
    if (!adapter) {
      throw new Error(`未找到平台适配器: ${providerId}`);
    }

    const existingPromise = this.inFlight.get(providerId);
    if (existingPromise) {
      return existingPromise;
    }

    this.clearRetryTimer(providerId);
    const controller = new AbortController();
    const version = this.configVersion;
    const task = this.executeFetch(adapter, version, controller.signal).finally(() => {
      if (this.inFlight.get(providerId) === task) {
        this.inFlight.delete(providerId);
      }
      if (this.inFlightControllers.get(providerId) === controller) {
        this.inFlightControllers.delete(providerId);
      }
    });
    this.inFlight.set(providerId, task);
    this.inFlightControllers.set(providerId, controller);
    return task;
  }

  public async testCustomProvider(providerId: string): Promise<QuotaSnapshot> {
    const resolved = this.providerStore.getResolvedById(providerId);
    if (!resolved) {
      throw new Error(`未找到自定义平台: ${providerId}`);
    }
    const adapter = createCustomAdapter(resolved);
    const settings = this.providerStore.getSettings();
    return adapter.fetchQuota({ settings });
  }

  private clearRetryTimer(providerId: string): void {
    const existing = this.retryTimers.get(providerId);
    if (existing) {
      clearTimeout(existing);
      this.retryTimers.delete(providerId);
    }
  }

  private scheduleFailureRetry(providerId: string, version: number): number | null {
    if (!this.running) return null;
    const failureIdx = this.consecutiveFailures.get(providerId) ?? 0;
    if (failureIdx >= ERROR_RETRY_DELAYS_MS.length) {
      return null;
    }
    const delayMs = ERROR_RETRY_DELAYS_MS[failureIdx] ?? 15_000;
    this.consecutiveFailures.set(providerId, failureIdx + 1);
    this.clearRetryTimer(providerId);
    const timer = setTimeout(() => {
      this.retryTimers.delete(providerId);
      if (!this.running || version !== this.configVersion || !this.adapters.has(providerId)) {
        return;
      }
      void this.refreshOne(providerId);
    }, delayMs);
    timer.unref?.();
    this.retryTimers.set(providerId, timer);
    return delayMs;
  }

  private async executeFetch(
    adapter: QuotaAdapter,
    version: number,
    signal: AbortSignal,
  ): Promise<QuotaSnapshot> {
    const settings = this.providerStore.getSettings();
    const intervalSec =
      settings.pollIntervalsSec[adapter.id] ?? adapter.defaultPollIntervalSec;
    const startedAt = Date.now();
    const previous = this.snapshots.get(adapter.id);

    try {
      const snap = await adapter.fetchQuota({ settings, signal });
      const latencyMs = Date.now() - startedAt;
      const now = new Date();
      let nextRefreshAt = new Date(now.getTime() + intervalSec * 1000).toISOString();

      let finalSnap: QuotaSnapshot;
      if (
        snap.status === 'error' &&
        previous &&
        (previous.status === 'ok' || previous.status === 'degraded') &&
        previous.windows.length > 0
      ) {
        finalSnap = {
          ...previous,
          status: 'degraded',
          stale: true,
          error: snap.error ?? '刷新失败，展示上次缓存数据',
          nextRefreshAt,
          latencyMs,
        };
      } else {
        finalSnap = {
          ...snap,
          nextRefreshAt,
          latencyMs,
        };
      }

      if (version !== this.configVersion || !this.adapters.has(adapter.id)) {
        return finalSnap;
      }

      if (finalSnap.status === 'error' || finalSnap.status === 'degraded') {
        const retryMs = this.scheduleFailureRetry(adapter.id, version);
        if (retryMs !== null) {
          nextRefreshAt = new Date(now.getTime() + retryMs).toISOString();
          finalSnap = { ...finalSnap, nextRefreshAt };
        }
      } else {
        this.clearRetryTimer(adapter.id);
        this.consecutiveFailures.delete(adapter.id);
      }

      this.snapshots.set(adapter.id, finalSnap);
      this.maybeRecordHistory(finalSnap);
      this.emit();
      return finalSnap;
    } catch (err) {
      const message = sanitizeErrorMessage(err);
      const now = new Date();
      let nextRefreshAt = new Date(now.getTime() + intervalSec * 1000).toISOString();
      if (version === this.configVersion && this.adapters.has(adapter.id)) {
        const retryMs = this.scheduleFailureRetry(adapter.id, version);
        if (retryMs !== null) {
          nextRefreshAt = new Date(now.getTime() + retryMs).toISOString();
        }
      }
      const fallback: QuotaSnapshot =
        previous && previous.windows.length > 0
          ? {
              ...previous,
              status: 'degraded',
              stale: true,
              error: message,
              nextRefreshAt,
            }
          : {
              providerId: adapter.id,
              name: adapter.name,
              kind: adapter.kind,
              category: 'custom',
              accentColor: '#64748b',
              source: 'auto_local',
              enabled: true,
              status: 'error',
              stale: false,
              urgency: 'unknown',
              windows: [],
              fetchedAt: now.toISOString(),
              nextRefreshAt,
              error: message,
            };
      if (version !== this.configVersion || !this.adapters.has(adapter.id)) {
        return fallback;
      }
      this.snapshots.set(adapter.id, fallback);
      this.emit();
      return fallback;
    }
  }

  private maybeRecordHistory(snap: QuotaSnapshot): void {
    if (snap.status !== 'ok') return;
    const nowMs = Date.now();
    const lastMs = this.lastHistoryRecorded.get(snap.providerId) ?? 0;
    if (nowMs - lastMs < HISTORY_RECORD_INTERVAL_MS) return;

    const primary = snap.windows.find((w) => w.isPrimary) ?? snap.windows[0];
    try {
      this.database.recordQuotaSnapshot(
        snap.providerId,
        snap.status,
        primary?.remainingPercent ?? null,
        primary?.remainingAmount ?? null,
        JSON.stringify(snap),
        new Date(nowMs).toISOString(),
      );
      this.lastHistoryRecorded.set(snap.providerId, nowMs);
    } catch {
      // non-fatal
    }
  }
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  WEEKLY_TO_5H_RATIOS,
  evaluateWeekly5hPace,
  type QuotaWindow,
} from '@quota/shared';
import {
  buildAllAdapters,
  computeUrgency,
  createBuiltinAdapters,
  extractByPath,
  parseCustomHttpResponse,
  parseGoogleAgyOutput,
  parseOpenAICodexResponse,
  parseOpenCodeGoResponse,
  parseSub2ApiResponse,
  readCcSwitchProviderCredentials,
  type ResolvedCustomProvider,
} from '../src/adapters/index.js';

const FIXED_NOW = new Date('2026-12-21T05:14:03.000Z');

describe('parseGoogleAgyOutput', () => {
  it('parses real agy usage JSON, maps groups, sorts 5h before weekly, and converts fractions', () => {
    const raw = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              description:
                'Models within this group: Gemini Neon, Gemini Carbon, Gemini Flash.',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.9046,
                  reset_time: '2026-12-24T06:29:51Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.9662,
                  reset_time: '2026-12-21T07:42:06Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                },
              ],
            },
          ],
        },
      },
    });

    const snapshot = parseGoogleAgyOutput(raw, FIXED_NOW, DEFAULT_APP_SETTINGS);

    expect(snapshot.providerId).toBe('google-ai-pro');
    expect(snapshot.name).toBe('Google AI Pro');
    expect(snapshot.kind).toBe('google_agy');
    expect(snapshot.category).toBe('official');
    expect(snapshot.accentColor).toBe('#4285F4');
    expect(snapshot.status).toBe('ok');
    expect(snapshot.supportedModels).toEqual([
      'Gemini Neon',
      'Gemini Carbon',
      'Gemini Flash',
    ]);

    expect(snapshot.windows).toHaveLength(4);
    // Gemini group: 5h sorted before weekly
    expect(snapshot.windows[0]).toMatchObject({
      id: 'gemini-5h',
      group: 'Gemini',
      label: '5 小时',
      kind: '5h',
      remainingPercent: 96.6,
      usedPercent: 3.4,
      resetsAt: '2026-12-21T07:42:06.000Z',
      isPrimary: true,
    });
    expect(snapshot.windows[1]).toMatchObject({
      id: 'gemini-weekly',
      group: 'Gemini',
      label: '每周',
      kind: 'weekly',
      remainingPercent: 90.5,
      usedPercent: 9.5,
      weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.googleAiProGemini,
      resetsAt: '2026-12-24T06:29:51.000Z',
    });
    // Claude/GPT group: 5h sorted before weekly
    expect(snapshot.windows[2]).toMatchObject({
      id: '3p-5h',
      group: 'Claude/GPT',
      label: '5 小时',
      kind: '5h',
      remainingPercent: 100,
      usedPercent: 0,
      resetsAt: null,
    });
    expect(snapshot.windows[3]).toMatchObject({
      id: '3p-weekly',
      group: 'Claude/GPT',
      label: '每周',
      kind: 'weekly',
      remainingPercent: 100,
      usedPercent: 0,
      weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.googleAiProClaudeGpt,
      resetsAt: null,
    });
    // Reset is 2h28m away (> 2h threshold), so plenty
    expect(snapshot.urgency).toBe('plenty');
  });

  it('throws on non-SUCCESS status', () => {
    expect(() =>
      parseGoogleAgyOutput(JSON.stringify({ status: 'ERROR' }), FIXED_NOW),
    ).toThrow(/失败/);
  });
});

describe('parseOpenAICodexResponse', () => {
  it('parses real wham/usage JSON with primary and secondary windows and epoch reset_at', () => {
    const payload = {
      plan_type: 'plus',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: {
          used_percent: 3,
          limit_window_seconds: 18000,
          reset_after_seconds: 12735,
          reset_at: 1797833933,
        },
        secondary_window: {
          used_percent: 0,
          limit_window_seconds: 604800,
          reset_after_seconds: 599535,
          reset_at: 1798420733,
        },
      },
    };

    const snapshot = parseOpenAICodexResponse(
      payload,
      FIXED_NOW,
      DEFAULT_APP_SETTINGS,
    );

    expect(snapshot.providerId).toBe('openai-plus');
    expect(snapshot.name).toBe('OpenAI Plus');
    expect(snapshot.kind).toBe('openai_codex');
    expect(snapshot.planName).toBe('ChatGPT Plus');
    expect(snapshot.status).toBe('ok');
    expect(snapshot.windows).toHaveLength(2);

    expect(snapshot.windows[0]).toMatchObject({
      id: 'openai-primary',
      label: '5 小时',
      kind: '5h',
      remainingPercent: 97,
      usedPercent: 3,
      windowSeconds: 18000,
      isPrimary: true,
      resetsAt: new Date(1797833933 * 1000).toISOString(),
    });
    expect(snapshot.windows[1]).toMatchObject({
      id: 'openai-secondary',
      label: '每周',
      kind: 'weekly',
      remainingPercent: 100,
      usedPercent: 0,
      windowSeconds: 604800,
      weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.openaiPlus,
      resetsAt: new Date(1798420733 * 1000).toISOString(),
    });
  });
});

describe('parseOpenCodeGoResponse', () => {
  it('parses real usage.rolling/weekly/monthly format (percent = used percent)', () => {
    const payload = {
      usage: {
        rolling: {
          status: 'ok',
          percent: 5,
          resetsAt: '2026-12-21T06:44:03.000Z',
        },
        weekly: {
          status: 'ok',
          percent: 2,
          resetsAt: '2026-12-28T00:00:00.000Z',
        },
        monthly: {
          status: 'ok',
          percent: 1,
          resetsAt: '2027-01-17T09:23:18.000Z',
        },
      },
    };

    const snapshot = parseOpenCodeGoResponse(
      payload,
      undefined,
      FIXED_NOW,
      DEFAULT_APP_SETTINGS,
    );

    expect(snapshot.providerId).toBe('opencode-go');
    expect(snapshot.name).toBe('OpenCode Go');
    expect(snapshot.kind).toBe('opencode_go');
    expect(snapshot.headline).toBe('5 小时剩余 95% · 每周 98% · 每月 99%');
    expect(snapshot.windows).toHaveLength(3);
    expect(snapshot.windows[0]).toMatchObject({
      kind: '5h',
      label: '5 小时',
      remainingPercent: 95,
      usedPercent: 5,
      resetsAt: '2026-12-21T06:44:03.000Z',
      isPrimary: true,
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: 'weekly',
      remainingPercent: 98,
      usedPercent: 2,
      weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.opencodeGo,
    });
    expect(snapshot.windows[2]).toMatchObject({
      kind: 'monthly',
      remainingPercent: 99,
      usedPercent: 1,
    });
    // 06:44:03 - 05:14:03 = 1h30m <= 2h and remaining 95% >= 40% => use_soon
    expect(snapshot.urgency).toBe('use_soon');
    expect(snapshot.urgencyHint).toBe('5h 余量 95%，约 1h30m 后刷新，可优先消耗');
  });

  it('parses alternate top-level rolling5h/weekly/monthly format with usagePercent and resetInSec', () => {
    const payload = {
      rolling5h: { usagePercent: 20, resetInSec: 10800 },
      weekly: { usagePercent: 10, resetInSec: 400000 },
      monthly: { usagePercent: 4, resetInSec: 1200000 },
    };

    const snapshot = parseOpenCodeGoResponse(
      payload,
      { providerId: 'custom-oc', name: 'My OC', source: 'custom' },
      FIXED_NOW,
      DEFAULT_APP_SETTINGS,
    );

    expect(snapshot.providerId).toBe('custom-oc');
    expect(snapshot.source).toBe('custom');
    expect(snapshot.windows[0]).toMatchObject({
      kind: '5h',
      remainingPercent: 80,
      usedPercent: 20,
      resetsAt: new Date(FIXED_NOW.getTime() + 10800 * 1000).toISOString(),
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: 'weekly',
      remainingPercent: 90,
      usedPercent: 10,
    });
    expect(snapshot.windows[2]).toMatchObject({
      kind: 'monthly',
      remainingPercent: 96,
      usedPercent: 4,
    });
    expect(snapshot.urgency).toBe('plenty');
  });
});

describe('parseSub2ApiResponse', () => {
  it('parses real VexlAPI response with weekly $250 limit, +7d reset, expiry, daily_usage, and model_stats', () => {
    const payload = {
      isValid: true,
      planName: 'Pro Monthly',
      remaining: 214.3975174,
      unit: 'USD',
      subscription: {
        daily_limit_usd: null,
        daily_usage_usd: 33.30209508,
        expires_at: '2027-01-10T16:32:33.265193+08:00',
        monthly_limit_usd: null,
        monthly_usage_usd: 59.57600951,
        weekly_limit_usd: 250,
        weekly_usage_usd: 35.6024826,
        weekly_window_start: '2026-12-18T16:32:33.265193+08:00',
      },
      daily_usage: [
        {
          date: '2026-11-25',
          requests: 14,
          total_tokens: 489056,
          billed_cost: 0.098,
        },
        {
          date: '2026-11-26',
          requests: 20,
          total_tokens: 612000,
          billed_cost: 1.25,
        },
      ],
      model_stats: [
        {
          model: 'claude-sonnet-4-5',
          requests: 34,
          total_tokens: 1101056,
          billed_cost: 1.348,
        },
      ],
    };

    const snapshot = parseSub2ApiResponse(
      payload,
      undefined,
      FIXED_NOW,
      DEFAULT_APP_SETTINGS,
    );

    expect(snapshot.providerId).toBe('vexlapi');
    expect(snapshot.name).toBe('VexlAPI');
    expect(snapshot.kind).toBe('sub2api');
    expect(snapshot.planName).toBe('Pro Monthly');
    expect(snapshot.headline).toBe('余额 214.40 USD');
    expect(snapshot.status).toBe('ok');

    // Weekly window + subscription expiry window
    expect(snapshot.windows).toHaveLength(2);
    const expectedWeeklyReset = new Date(
      Date.parse('2026-12-18T16:32:33.265193+08:00') + 7 * 24 * 3600 * 1000,
    ).toISOString();

    expect(snapshot.windows[0]).toMatchObject({
      id: 'sub2api-weekly',
      label: '每周额度',
      kind: 'weekly',
      limitAmount: 250,
      usedAmount: 35.6,
      remainingAmount: 214.4,
      remainingPercent: 85.8,
      usedPercent: 14.2,
      unit: 'USD',
      resetsAt: expectedWeeklyReset,
      isPrimary: true,
    });

    expect(snapshot.windows[1]).toMatchObject({
      id: 'sub2api-subscription',
      label: '月度到期',
      kind: 'subscription',
      remainingPercent: null,
      resetsAt: new Date('2027-01-10T16:32:33.265193+08:00').toISOString(),
    });

    expect(snapshot.dailyUsage).toEqual([
      {
        date: '2026-11-25',
        requests: 14,
        totalTokens: 489056,
        billedCostUsd: 0.098,
      },
      {
        date: '2026-11-26',
        requests: 20,
        totalTokens: 612000,
        billedCostUsd: 1.25,
      },
    ]);
    expect(snapshot.modelStats).toEqual([
      {
        model: 'claude-sonnet-4-5',
        requests: 34,
        totalTokens: 1101056,
        billedCostUsd: 1.348,
      },
    ]);
    expect(snapshot.urgency).toBe('plenty');
  });

  it('emits daily and monthly windows when present and falls back to balance when no limits exist', () => {
    const balanceOnly = parseSub2ApiResponse(
      { isValid: true, remaining: 42.5, unit: 'USD' },
      { providerId: 'relay-2', name: 'Relay 2', source: 'custom' },
      FIXED_NOW,
    );
    expect(balanceOnly.windows).toHaveLength(1);
    expect(balanceOnly.windows[0]).toMatchObject({
      kind: 'balance',
      remainingAmount: 42.5,
      remainingPercent: null,
      unit: 'USD',
    });
    expect(balanceOnly.urgency).toBe('unknown');

    const withDailyMonthly = parseSub2ApiResponse(
      {
        isValid: true,
        remaining: 15,
        unit: 'USD',
        subscription: {
          daily_limit_usd: 20,
          daily_usage_usd: 5,
          monthly_limit_usd: 300,
          monthly_usage_usd: 60,
        },
      },
      undefined,
      FIXED_NOW,
    );
    expect(withDailyMonthly.windows.map((w) => w.kind)).toEqual([
      'daily',
      'monthly',
    ]);
    expect(withDailyMonthly.windows[0]?.remainingPercent).toBe(75);
    expect(withDailyMonthly.windows[1]?.remainingPercent).toBe(80);
  });
});

describe('extractByPath & customHttp', () => {
  it('extracts nested properties using dot paths and array indices', () => {
    const obj = {
      data: {
        plan: 'Team',
        quota: { remaining: 75.5, limit: 100 },
        windows: [{ percent: 12 }, { percent: 88, reset: '2026-12-22T00:00:00Z' }],
      },
    };

    expect(extractByPath(obj, 'data.quota.remaining')).toBe(75.5);
    expect(extractByPath(obj, 'data.windows.0.percent')).toBe(12);
    expect(extractByPath(obj, 'data.windows[1].reset')).toBe(
      '2026-12-22T00:00:00Z',
    );
    expect(extractByPath(obj, 'data.missing.field')).toBeUndefined();
    expect(extractByPath(obj, '')).toBeUndefined();
  });

  it('maps custom JSON response into a QuotaSnapshot', () => {
    const provider: ResolvedCustomProvider = {
      id: 'my-relay',
      name: 'My Relay',
      kind: 'custom_http',
      baseUrl: 'https://relay.example.com',
      endpointPath: '/api/quota',
      apiKey: 'secret-test-key',
      authHeader: 'Authorization',
      authPrefix: 'Bearer',
      accentColor: '#F59E0B',
      enabled: true,
      pollIntervalSec: 120,
      fieldMapping: {
        usedPath: 'data.used',
        limitPath: 'data.limit',
        resetsAtPath: 'data.windows.0.resetsAt',
        planNamePath: 'data.tier',
        unit: 'USD',
        windowLabel: '每月额度',
      },
    };

    const payload = {
      data: {
        tier: 'Enterprise',
        used: 85,
        limit: 100,
        windows: [{ resetsAt: '2026-12-31T00:00:00.000Z' }],
      },
    };

    const snapshot = parseCustomHttpResponse(
      payload,
      provider,
      FIXED_NOW,
      DEFAULT_APP_SETTINGS,
    );

    expect(snapshot.providerId).toBe('my-relay');
    expect(snapshot.planName).toBe('Enterprise');
    expect(snapshot.headline).toBe('余额 15.00 USD');
    expect(snapshot.windows).toHaveLength(1);
    expect(snapshot.windows[0]).toMatchObject({
      label: '每月额度',
      kind: 'monthly',
      usedAmount: 85,
      limitAmount: 100,
      remainingAmount: 15,
      remainingPercent: 15,
      usedPercent: 85,
      unit: 'USD',
      resetsAt: '2026-12-31T00:00:00.000Z',
    });
    expect(snapshot.urgency).toBe('critical');
    expect(snapshot.urgencyHint).toContain('仅剩 15%');
  });
});

describe('computeUrgency', () => {
  const baseWindow = (overrides: Partial<QuotaWindow>): QuotaWindow => ({
    id: 'w1',
    label: '5 小时',
    kind: '5h',
    remainingPercent: 80,
    usedPercent: 20,
    resetsAt: '2026-12-21T10:00:00.000Z',
    ...overrides,
  });

  it('returns exhausted when any active window remainingPercent <= 0', () => {
    const res = computeUrgency(
      [baseWindow({ remainingPercent: 0, usedPercent: 100 })],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res).toEqual({
      urgency: 'exhausted',
      urgencyHint: '额度已耗尽，等待刷新',
    });
  });

  it('returns critical when remainingPercent <= criticalThresholdPercent', () => {
    const res = computeUrgency(
      [baseWindow({ label: '每周', kind: 'weekly', remainingPercent: 12 })],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('critical');
    expect(res.urgencyHint).toBe('每周 仅剩 12%，建议切备用渠道');
  });

  it('returns use_soon for 5h window with >=40% remaining resetting within useSoonHours5h', () => {
    const resetsIn90m = new Date(
      FIXED_NOW.getTime() + 90 * 60 * 1000,
    ).toISOString();
    const res = computeUrgency(
      [baseWindow({ kind: '5h', remainingPercent: 95, resetsAt: resetsIn90m })],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('use_soon');
    expect(res.urgencyHint).toBe('5h 余量 95%，约 1h30m 后刷新，可优先消耗');
  });

  it('returns use_soon for weekly window with >=30% remaining resetting within 24h', () => {
    const resetsIn12h = new Date(
      FIXED_NOW.getTime() + 12 * 3600 * 1000,
    ).toISOString();
    const res = computeUrgency(
      [
        baseWindow({
          label: '每周',
          kind: 'weekly',
          remainingPercent: 55,
          resetsAt: resetsIn12h,
        }),
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('use_soon');
    expect(res.urgencyHint).toBe('每周 余量 55%，约 12h 后刷新，可优先消耗');
  });

  it('triggers weekly overflow use_soon when remaining 5h units >= 1 and exceed 2/day budget even > 24h before reset', () => {
    // OpenAI Plus: 80% of 6.0 = 4.8 5h units; 2 days left => 4.0 achievable => overflow!
    const resetsIn48h = new Date(
      FIXED_NOW.getTime() + 48 * 3600 * 1000,
    ).toISOString();
    const res = computeUrgency(
      [
        baseWindow({
          label: '每周',
          kind: 'weekly',
          remainingPercent: 80,
          weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.openaiPlus,
          resetsAt: resetsIn48h,
        }),
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('use_soon');
    expect(res.urgencyHint).toBe(
      '每周剩约 4.8 个 5H，2d 后重置（按 2/天 仅够 4.0 个），易用不完',
    );
  });

  it('does NOT trigger weekly overflow alert when remaining 5h units < 1 even right before reset', () => {
    // Claude/GPT: 45% of 2.0 = 0.9 5h units (< 1.0 threshold); 6h left => 0.5 achievable
    const resetsIn6h = new Date(
      FIXED_NOW.getTime() + 6 * 3600 * 1000,
    ).toISOString();
    const res = computeUrgency(
      [
        baseWindow({
          group: 'Claude/GPT',
          label: '每周',
          kind: 'weekly',
          remainingPercent: 45,
          weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.googleAiProClaudeGpt,
          resetsAt: resetsIn6h,
        }),
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('plenty');
  });

  it('does NOT trigger weekly overflow alert when 2/day budget is sufficient', () => {
    // OpenCode Go: 80% of 2.5 = 2.0 5h units; 24h left => 2.0 achievable => enough!
    const resetsIn24h = new Date(
      FIXED_NOW.getTime() + 24 * 3600 * 1000,
    ).toISOString();
    const res = computeUrgency(
      [
        baseWindow({
          label: '每周',
          kind: 'weekly',
          remainingPercent: 80,
          weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.opencodeGo,
          resetsAt: resetsIn24h,
        }),
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('plenty');
  });

  it('evaluateWeekly5hPace computes accurate remaining 5h units and handles null resetsAt', () => {
    const noReset = evaluateWeekly5hPace(
      {
        kind: 'weekly',
        remainingPercent: 100,
        resetsAt: null,
        weeklyTo5hRatio: 2.0,
      },
      FIXED_NOW.getTime(),
    );
    expect(noReset).toEqual({
      ratio: 2.0,
      remaining5hUnits: 2.0,
      available5hUnits: null,
      daysLeft: null,
      isOverflowRisk: false,
    });

    // Exact 1.0 unit (40% of 2.5) with 6h left (0.5 achievable) => should warn
    const exactOne = evaluateWeekly5hPace(
      {
        kind: 'weekly',
        remainingPercent: 40,
        resetsAt: new Date(FIXED_NOW.getTime() + 6 * 3600 * 1000).toISOString(),
        weeklyTo5hRatio: 2.5,
      },
      FIXED_NOW.getTime(),
    );
    expect(exactOne?.remaining5hUnits).toBeCloseTo(1.0, 5);
    expect(exactOne?.available5hUnits).toBeCloseTo(0.5, 5);
    expect(exactOne?.isOverflowRisk).toBe(true);
  });

  it('returns caution when remainingPercent <= warningThresholdPercent', () => {
    const res = computeUrgency(
      [baseWindow({ label: '5 小时', remainingPercent: 25 })],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res.urgency).toBe('caution');
    expect(res.urgencyHint).toBe('5 小时 剩余 25%，注意节奏');
  });

  it('returns plenty when healthy and ignores subscription windows', () => {
    const res = computeUrgency(
      [
        baseWindow({ remainingPercent: 85 }),
        {
          id: 'sub',
          label: '月度到期',
          kind: 'subscription',
          remainingPercent: null,
          usedPercent: null,
          resetsAt: '2027-01-10T00:00:00.000Z',
        },
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res).toEqual({ urgency: 'plenty', urgencyHint: '额度充裕' });
  });

  it('returns unknown when no windows have remainingPercent', () => {
    const res = computeUrgency(
      [
        {
          id: 'bal',
          label: '账户余额',
          kind: 'balance',
          remainingPercent: null,
          usedPercent: null,
          remainingAmount: 50,
          resetsAt: null,
        },
      ],
      DEFAULT_APP_SETTINGS,
      FIXED_NOW,
    );
    expect(res).toEqual({ urgency: 'unknown' });
  });
});

describe('readCcSwitchProviderCredentials & registry', () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const file of tempFiles.splice(0)) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });

  it('returns null gracefully when db path does not exist', () => {
    expect(
      readCcSwitchProviderCredentials(
        path.join(os.tmpdir(), 'non-existent-cc-switch-123456.db'),
      ),
    ).toBeNull();
  });

  it('reads OpenCode Go and VexlAPI credentials strictly read-only from sqlite db', () => {
    const dbFile = path.join(
      os.tmpdir(),
      `cc-switch-test-${Date.now()}-${Math.random().toString(16).slice(2)}.db`,
    );
    tempFiles.push(dbFile);

    const db = new DatabaseSync(dbFile);
    db.exec(`
      CREATE TABLE providers (
        id TEXT PRIMARY KEY,
        name TEXT,
        website_url TEXT,
        settings_config TEXT
      );
    `);
    const insert = db.prepare(
      'INSERT INTO providers (id, name, website_url, settings_config) VALUES (?, ?, ?, ?)',
    );
    insert.run(
      'p1',
      'OpenCode Go',
      'https://opencode.ai/go',
      JSON.stringify({
        env: { ANTHROPIC_API_KEY: 'test-oc-key' },
        options: { baseURL: 'https://opencode.ai/zen/go/v1' },
        modelCatalog: { 'kimi-k2.5': { name: 'Kimi K2.5' }, 'glm-5': { name: 'GLM-5' } },
      }),
    );
    insert.run(
      'p2',
      'VexlAPI Codex',
      'https://sub2api.vexl.dpdns.org',
      JSON.stringify({
        auth: { OPENAI_API_KEY: 'test-vexl-key' },
        config: 'model_provider = "vexl"\nbase_url = "https://sub2api.vexl.dpdns.org/v1"\n',
      }),
    );
    db.close();

    const creds = readCcSwitchProviderCredentials(dbFile);
    expect(creds).not.toBeNull();
    expect(creds?.opencodeGo).toEqual({
      name: 'OpenCode Go',
      apiKey: 'test-oc-key',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      websiteUrl: 'https://opencode.ai/go',
      supportedModels: ['Kimi K2.5', 'GLM-5'],
    });
    expect(creds?.vexlapi).toEqual({
      name: 'VexlAPI Codex',
      apiKey: 'test-vexl-key',
      baseUrl: 'https://sub2api.vexl.dpdns.org/v1',
      websiteUrl: 'https://sub2api.vexl.dpdns.org',
    });
  });

  it('builds builtin adapters and merges enabled custom providers', () => {
    const builtins = createBuiltinAdapters();
    expect(builtins.map((a) => a.id)).toEqual([
      'google-ai-pro',
      'openai-plus',
      'opencode-go',
      'vexlapi',
    ]);

    const all = buildAllAdapters(
      [
        {
          id: 'custom-sub2',
          name: 'Custom Sub2',
          kind: 'sub2api',
          baseUrl: 'https://sub2.example.com',
          authHeader: 'Authorization',
          authPrefix: 'Bearer',
          accentColor: '#EC4899',
          enabled: true,
          pollIntervalSec: 180,
        },
        {
          id: 'disabled-custom',
          name: 'Disabled',
          kind: 'custom_http',
          baseUrl: 'https://disabled.example.com',
          authHeader: 'Authorization',
          authPrefix: 'Bearer',
          accentColor: '#9CA3AF',
          enabled: false,
          pollIntervalSec: 180,
        },
      ],
      DEFAULT_APP_SETTINGS,
    );

    expect(all.map((a) => a.id)).toEqual([
      'google-ai-pro',
      'openai-plus',
      'opencode-go',
      'vexlapi',
      'custom-sub2',
    ]);
  });
});

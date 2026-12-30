import { describe, expect, it } from 'vitest';
import {
  WEEKLY_TO_5H_RATIOS,
  type QuotaSnapshot,
  type TodoItem,
} from '@quota/shared';
import { buildRecommendations, MODEL_CATALOG } from '../src/services/recommender.js';

function makeSnapshot(
  overrides: Partial<QuotaSnapshot> & { providerId: string; name: string },
): QuotaSnapshot {
  return {
    providerId: overrides.providerId,
    name: overrides.name,
    kind: overrides.kind ?? 'opencode_go',
    category: overrides.category ?? 'official',
    accentColor: '#22c55e',
    source: 'auto_local',
    enabled: true,
    status: 'ok',
    stale: false,
    urgency: 'plenty',
    windows: [
      {
        id: `${overrides.providerId}-5h`,
        label: '5 小时',
        kind: '5h',
        remainingPercent: 95,
        usedPercent: 5,
        resetsAt: '2026-12-21T07:50:00.000Z',
        isPrimary: true,
      },
    ],
    fetchedAt: '2026-12-21T03:00:00.000Z',
    nextRefreshAt: '2026-12-21T03:03:00.000Z',
    ...overrides,
  };
}

function makeHealthySnapshots(): QuotaSnapshot[] {
  return [
    makeSnapshot({
      providerId: 'google-ai-pro',
      name: 'Google AI Pro',
      kind: 'google_agy',
      windows: [
        {
          id: 'gemini-5h',
          group: 'Gemini',
          label: '5 小时',
          kind: '5h',
          remainingPercent: 92,
          usedPercent: 8,
          resetsAt: '2026-12-21T07:50:00.000Z',
          isPrimary: true,
        },
        {
          id: '3p-5h',
          group: 'Claude/GPT',
          label: '5 小时',
          kind: '5h',
          remainingPercent: 100,
          usedPercent: 0,
          resetsAt: null,
        },
      ],
    }),
    makeSnapshot({
      providerId: 'openai-plus',
      name: 'OpenAI Plus',
      kind: 'openai_codex',
    }),
    makeSnapshot({
      providerId: 'opencode-go',
      name: 'OpenCode Go',
      kind: 'opencode_go',
    }),
    makeSnapshot({
      providerId: 'vexlapi',
      name: 'VexlAPI',
      kind: 'sub2api',
    }),
  ];
}

function makeTodo(
  overrides: Partial<TodoItem> & { id: string; title: string },
): TodoItem {
  return {
    id: overrides.id,
    title: overrides.title,
    notes: '',
    status: 'todo',
    priority: 'p2',
    costTier: 'medium',
    category: 'fullstack',
    assignedProviderId: null,
    preferredModel: null,
    workspacePath: null,
    dueDate: null,
    sortOrder: 10,
    pomodoroCount: 0,
    pomodoroMinutes: 0,
    createdAt: '2026-12-21T02:00:00.000Z',
    updatedAt: '2026-12-21T02:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

describe('model-level buildRecommendations', () => {
  const now = new Date('2026-12-21T03:00:00.000Z');

  it('only includes DeepSeek V4.1 Flash for opencode-go in MODEL_CATALOG', () => {
    const opencodeModels = MODEL_CATALOG.filter((m) => m.providerId === 'opencode-go');
    expect(opencodeModels).toHaveLength(1);
    expect(opencodeModels[0]?.id).toBe('deepseek-v4.1-flash');
  });

  it('recommends benchmark-matched models across 3 categories and 3 difficulties when quotas are healthy', () => {
    const snapshots = makeHealthySnapshots();
    const todos = [
      makeTodo({ id: 'w-low', title: '周报润色', category: 'writing', costTier: 'light' }),
      makeTodo({ id: 'w-high', title: '年度技术白皮书', category: 'writing', costTier: 'heavy' }),
      makeTodo({ id: 'r-mid', title: '方法对比综述', category: 'research', costTier: 'medium' }),
      makeTodo({ id: 'r-high', title: '核心算法推导', category: 'research', costTier: 'heavy' }),
      makeTodo({ id: 'f-low', title: '写工具脚本', category: 'fullstack', costTier: 'light' }),
      makeTodo({ id: 'f-mid', title: '新增设置页面', category: 'fullstack', costTier: 'medium' }),
      makeTodo({ id: 'f-high', title: '全栈架构重构', category: 'fullstack', costTier: 'heavy' }),
    ];

    const recs = buildRecommendations(todos, snapshots, now);
    expect(recs['w-low']?.recommendedModelId).toBe('deepseek-v4.1-flash');
    expect(recs['w-high']?.recommendedModelId).toBe('claude-opus-5.5');
    expect(recs['r-mid']?.recommendedModelId).toBe('gemini-4-neon');
    expect(recs['r-high']?.recommendedModelId).toBe('gpt-6.3-astra');
    expect(recs['f-low']?.recommendedModelId).toBe('deepseek-v4.1-flash');
    expect(recs['f-mid']?.recommendedModelId).toBe('claude-sonnet-5.5');
    expect(recs['f-high']?.recommendedModelId).toBe('claude-opus-5.5');
  });

  it('switches model away from an exhausted Google Claude/GPT bucket while keeping Gemini models unaffected', () => {
    const snapshots = makeHealthySnapshots();
    // Exhaust ONLY Claude/GPT bucket on Google AI Pro, keep Gemini bucket at 95%
    snapshots[0] = makeSnapshot({
      providerId: 'google-ai-pro',
      name: 'Google AI Pro',
      kind: 'google_agy',
      windows: [
        {
          id: 'gemini-5h',
          group: 'Gemini',
          label: '5 小时',
          kind: '5h',
          remainingPercent: 95,
          usedPercent: 5,
          resetsAt: '2026-12-21T07:50:00.000Z',
          isPrimary: true,
        },
        {
          id: '3p-5h',
          group: 'Claude/GPT',
          label: '5 小时',
          kind: '5h',
          remainingPercent: 5,
          usedPercent: 95,
          resetsAt: '2026-12-21T07:50:00.000Z',
        },
      ],
    });

    const todos = [
      makeTodo({
        id: 't-heavy-code',
        title: '核心架构重构',
        category: 'fullstack',
        costTier: 'heavy',
        preferredModel: 'claude-opus-5.5',
        assignedProviderId: 'google-ai-pro',
      }),
      makeTodo({
        id: 't-mid-research',
        title: '论文方法梳理',
        category: 'research',
        costTier: 'medium',
      }),
    ];

    const recs = buildRecommendations(todos, snapshots, now);
    // Opus 5.5 bucket is at 5%, so recommender switches to GPT-6.3 Astra and warns
    expect(recs['t-heavy-code']?.recommendedModelId).toBe('gpt-6.3-astra');
    expect(recs['t-heavy-code']?.warning).toContain('Claude Opus 5.5');
    expect(recs['t-heavy-code']?.warning).toContain('GPT-6.3 Astra');
    // Gemini bucket is still 95%, so Gemini 4 Neon remains #1 for medium research
    expect(recs['t-mid-research']?.recommendedModelId).toBe('gemini-4-neon');
  });

  it('boosts a channel whose weekly quota overflows the 2/day 5h budget', () => {
    const snapshots = makeHealthySnapshots();
    // OpenAI Plus has 85% weekly (= 5.1 5h units) resetting in 36h (3.0 achievable => overflow)
    snapshots[1] = makeSnapshot({
      providerId: 'openai-plus',
      name: 'OpenAI Plus',
      kind: 'openai_codex',
      windows: [
        {
          id: 'openai-primary',
          label: '5 小时',
          kind: '5h',
          remainingPercent: 100,
          usedPercent: 0,
          resetsAt: '2026-12-21T08:00:00.000Z',
          isPrimary: true,
        },
        {
          id: 'openai-secondary',
          label: '每周',
          kind: 'weekly',
          remainingPercent: 85,
          usedPercent: 15,
          weeklyTo5hRatio: WEEKLY_TO_5H_RATIOS.openaiPlus,
          resetsAt: new Date(now.getTime() + 36 * 3600 * 1000).toISOString(),
        },
      ],
    });

    const todos = [
      makeTodo({
        id: 't-mid-code',
        title: '中难度前后端功能',
        category: 'fullstack',
        costTier: 'medium',
      }),
    ];

    const recs = buildRecommendations(todos, snapshots, now);
    // GPT-6.2 Sol (fit 55 + 14 overflow boost) overtakes Claude Sonnet 5.5 (fit 60)
    expect(recs['t-mid-code']?.recommendedModelId).toBe('gpt-6.2-sol');
    expect(recs['t-mid-code']?.reason).toContain('5.1 个 5H');
  });

  it('skips done todos', () => {
    const snapshots = makeHealthySnapshots();
    const todos = [makeTodo({ id: 't3', title: '已完成任务', status: 'done' })];
    const recs = buildRecommendations(todos, snapshots, now);
    expect(recs.t3).toBeUndefined();
  });
});

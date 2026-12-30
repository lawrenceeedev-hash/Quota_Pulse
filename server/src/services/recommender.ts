import {
  DEFAULT_APP_SETTINGS,
  evaluateWeekly5hPace,
  type AppSettings,
  type ModelCatalogEntry,
  type QuotaSnapshot,
  type QuotaWindow,
  type RecommendationAlternative,
  type TodoCategory,
  type TodoCostTier,
  type TodoItem,
  type TodoRecommendation,
} from '@quota/shared';

/**
 * Curated model catalog across the user's 4 subscriptions.
 * Rule: OpenCode Go ONLY recommends DeepSeek V4.1 Flash (no other OpenCode Go models).
 */
export const MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    providerId: 'opencode-go',
    providerName: 'OpenCode Go',
    summary: '1M 上下文 · 极高吞吐与性价比，低中难度高频主力',
  },
  {
    id: 'claude-opus-5.5',
    name: 'Claude Opus 5.5',
    providerId: 'google-ai-pro',
    providerName: 'Google AI Pro',
    windowGroup: 'Claude/GPT',
    summary: '长文撰写、复杂重构与深度推理第一梯队',
  },
  {
    id: 'claude-sonnet-5.5',
    name: 'Claude Sonnet 5.5',
    providerId: 'google-ai-pro',
    providerName: 'Google AI Pro',
    windowGroup: 'Claude/GPT',
    summary: 'SWE-bench 顶尖，前后端精准修改与高质量写作均衡之选',
  },
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    providerId: 'google-ai-pro',
    providerName: 'Google AI Pro',
    windowGroup: 'Gemini',
    summary: '1M 上下文低幻觉，科研分析与中大型代码库主力',
  },
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    providerId: 'google-ai-pro',
    providerName: 'Google AI Pro',
    windowGroup: 'Gemini',
    summary: '长程深度推导与超大仓库架构旗舰',
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    providerId: 'google-ai-pro',
    providerName: 'Google AI Pro',
    windowGroup: 'Gemini',
    summary: '轻快响应，适合轻量文档整理与简单修改',
  },
  {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    providerId: 'openai-plus',
    providerName: 'OpenAI Plus',
    summary: 'Codex Plus 主力，前后端开发与结构化方案稳定',
  },
  {
    id: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    providerId: 'openai-plus',
    providerName: 'OpenAI Plus',
    summary: 'OpenAI 轻量快速模型，适合低难度草稿与脚本',
  },
  {
    id: 'gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    providerId: 'vexlapi',
    providerName: 'VexlAPI',
    summary: 'Terminal-Bench / 复杂推导榜首，攻克高难科研与架构难题',
  },
];

const MODEL_BY_ID = new Map<string, ModelCatalogEntry>(
  MODEL_CATALOG.map((m) => [m.id, m]),
);

interface BenchmarkCandidate {
  modelId: string;
  fitScore: number; // 0..60 benchmark suitability weight
  rationale: string;
}

/**
 * 3x3 Benchmark-driven recommendation matrix:
 * Categories: writing (材料撰写), research (方法科研), fullstack (前后端开发)
 * Difficulty: light (低), medium (中), heavy (高)
 */
const BENCHMARK_MATRIX: Record<
  TodoCategory,
  Record<TodoCostTier, BenchmarkCandidate[]>
> = {
  writing: {
    light: [
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 60,
        rationale: '提纲/初稿/润色高吞吐低消耗，省主力旗舰额度',
      },
      {
        modelId: 'gemini-4-hydrogen',
        fitScore: 49,
        rationale: '轻量文本整理快，适合简短材料撰写',
      },
      {
        modelId: 'gpt-6-luna',
        fitScore: 46,
        rationale: '轻量快速，适合常规摘要与文字校对',
      },
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 40,
        rationale: '文风自然，可在轻量通道不足时兜底',
      },
    ],
    medium: [
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 60,
        rationale: '行文自然、结构严谨，中等报告与方案撰写首选',
      },
      {
        modelId: 'gpt-6.2-sol',
        fitScore: 53,
        rationale: '结构化排版与要点提炼稳健',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 50,
        rationale: '1M 长上下文整合多份参考材料低幻觉',
      },
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 45,
        rationale: '性价比高，适合快速出多版方案草稿',
      },
    ],
    heavy: [
      {
        modelId: 'claude-opus-5.5',
        fitScore: 60,
        rationale: '长文深度论述、语感与结构化写作评测第一梯队',
      },
      {
        modelId: 'gpt-6.3-astra',
        fitScore: 54,
        rationale: '复杂专业材料与多源信息综合能力顶尖',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 49,
        rationale: '超长参考资料一次性吃透，忠实原文少编造',
      },
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 46,
        rationale: 'Opus 紧张时的稳健高质量替代',
      },
    ],
  },
  research: {
    light: [
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 60,
        rationale: '1M 上下文快速初筛文献与整理实验记录，极省额度',
      },
      {
        modelId: 'gemini-4-hydrogen',
        fitScore: 49,
        rationale: '轻量调研检索与笔记归纳响应迅速',
      },
      {
        modelId: 'gpt-6-luna',
        fitScore: 45,
        rationale: '适合简单概念核对与基础方法问答',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 42,
        rationale: '基础调研兜底，准确性高',
      },
    ],
    medium: [
      {
        modelId: 'gemini-4-neon',
        fitScore: 60,
        rationale: '1M 长上下文+低幻觉，方法对比与论文精读首选',
      },
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 54,
        rationale: '逻辑严谨，实验方案拆解与综述梳理清晰',
      },
      {
        modelId: 'gpt-6.2-sol',
        fitScore: 50,
        rationale: '方法推演与工具/代码验证配合顺畅',
      },
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 44,
        rationale: '大批量文献速读与初筛高性价比备用',
      },
    ],
    heavy: [
      {
        modelId: 'gpt-6.3-astra',
        fitScore: 60,
        rationale: '前沿复杂推理与数学/算法推演基准榜首',
      },
      {
        modelId: 'claude-opus-5.5',
        fitScore: 58,
        rationale: '长程深度思考与复杂方法论设计第一梯队',
      },
      {
        modelId: 'gemini-4-carbon',
        fitScore: 55,
        rationale: '长程推理旗舰，适合整套论文/代码联合推导',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 48,
        rationale: '旗舰额度紧张时的稳健长上下文替代',
      },
    ],
  },
  fullstack: {
    light: [
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 60,
        rationale: '小组件、脚本与单测性价比之王，响应快且省额度',
      },
      {
        modelId: 'gemini-4-hydrogen',
        fitScore: 48,
        rationale: '轻量页面调整与常规 CRUD 编写流畅',
      },
      {
        modelId: 'gpt-6-luna',
        fitScore: 46,
        rationale: '快速修小 bug 与配置脚本省主力额度',
      },
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 42,
        rationale: '追求一次写对时的轻量备选',
      },
    ],
    medium: [
      {
        modelId: 'claude-sonnet-5.5',
        fitScore: 60,
        rationale: 'SWE-bench 顶尖，前后端模块开发一次通过率极高',
      },
      {
        modelId: 'gpt-6.2-sol',
        fitScore: 55,
        rationale: 'Codex 主力模型，前后端联调与终端排错极稳',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 52,
        rationale: '仓库级上下文理解强，擅长前后端交互与样式实现',
      },
      {
        modelId: 'deepseek-v4.1-flash',
        fitScore: 47,
        rationale: '高频常规功能迭代的高性价比主力池',
      },
    ],
    heavy: [
      {
        modelId: 'claude-opus-5.5',
        fitScore: 60,
        rationale: '多文件大型架构重构与复杂工程落地公认旗舰',
      },
      {
        modelId: 'gpt-6.3-astra',
        fitScore: 57,
        rationale: 'Terminal-Bench / FrontierCode 顶尖，攻克疑难系统 bug',
      },
      {
        modelId: 'gemini-4-neon',
        fitScore: 51,
        rationale: '超大仓库全量读取+前后端一体化设计稳健',
      },
      {
        modelId: 'gpt-6.2-sol',
        fitScore: 47,
        rationale: '高难编码备用，Codex 代理闭环稳定',
      },
    ],
  },
};

export function findModelByIdOrName(
  modelRef: string | null | undefined,
): ModelCatalogEntry | undefined {
  if (!modelRef) return undefined;
  const trimmed = modelRef.trim();
  const byId = MODEL_BY_ID.get(trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  return MODEL_CATALOG.find(
    (m) => m.id.toLowerCase() === lower || m.name.toLowerCase() === lower,
  );
}

function getBucketWindows(
  snap: QuotaSnapshot,
  windowGroup?: string,
): QuotaWindow[] {
  const metricWindows = snap.windows.filter(
    (w) => w.kind !== 'subscription' && w.remainingPercent !== null,
  );
  if (!windowGroup) return metricWindows;
  const scoped = metricWindows.filter(
    (w) => w.group?.toLowerCase() === windowGroup.toLowerCase(),
  );
  return scoped.length > 0 ? scoped : metricWindows;
}

function getBucketRemaining(
  snap: QuotaSnapshot,
  windowGroup?: string,
): number | null {
  const windows = getBucketWindows(snap, windowGroup);
  if (windows.length === 0) return null;
  let minPct = Infinity;
  for (const w of windows) {
    if (w.remainingPercent !== null && w.remainingPercent < minPct) {
      minPct = w.remainingPercent;
    }
  }
  return Number.isFinite(minPct) ? minPct : null;
}

function getBucketSoonestReset(
  snap: QuotaSnapshot,
  windowGroup: string | undefined,
  nowMs: number,
  useSoonHours5h: number,
): {
  label: string;
  hoursLeft: number;
  remainingPercent: number;
  remaining5hUnits?: number;
} | null {
  let best: {
    label: string;
    hoursLeft: number;
    remainingPercent: number;
    remaining5hUnits?: number;
  } | null = null;
  for (const w of getBucketWindows(snap, windowGroup)) {
    if (!w.resetsAt || w.remainingPercent === null) continue;
    const resetMs = Date.parse(w.resetsAt);
    if (!Number.isFinite(resetMs)) continue;
    const hoursLeft = (resetMs - nowMs) / 3600_000;
    if (hoursLeft <= 0) continue;

    if (w.kind === '5h' && hoursLeft <= useSoonHours5h && w.remainingPercent >= 35) {
      if (!best || hoursLeft < best.hoursLeft) {
        best = {
          label: w.group ? `${w.group} ${w.label}` : w.label,
          hoursLeft,
          remainingPercent: w.remainingPercent,
        };
      }
    } else if (w.kind === 'weekly') {
      const pace = evaluateWeekly5hPace(w, nowMs);
      if (pace !== null) {
        if (pace.isOverflowRisk && (!best || hoursLeft < best.hoursLeft)) {
          best = {
            label: w.group ? `${w.group} ${w.label}` : w.label,
            hoursLeft,
            remainingPercent: w.remainingPercent,
            remaining5hUnits: pace.remaining5hUnits,
          };
        }
      } else if (hoursLeft <= 24 && w.remainingPercent >= 30) {
        if (!best || hoursLeft < best.hoursLeft) {
          best = {
            label: w.group ? `${w.group} ${w.label}` : w.label,
            hoursLeft,
            remainingPercent: w.remainingPercent,
          };
        }
      }
    }
  }
  return best;
}

function formatHoursShort(hours: number): string {
  if (hours < 1) {
    return `${Math.max(1, Math.round(hours * 60))}m`;
  }
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = Math.round(hours - days * 24);
    if (remH >= 24) return `${days + 1}d`;
    return remH > 0 ? `${days}d${remH}h` : `${days}d`;
  }
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return m > 0 ? `${h}h${m}m` : `${h}h`;
}

function quotaHealthAdjustment(
  difficulty: TodoCostTier,
  remainingPercent: number,
  criticalThreshold: number,
): number {
  if (remainingPercent <= 0) return -80;
  if (remainingPercent <= criticalThreshold) {
    return difficulty === 'heavy' ? -48 : -36;
  }
  if (difficulty === 'heavy' && remainingPercent < 30) {
    return -18;
  }
  // Healthy quota gives 0..24 points proportionally
  return Math.round((remainingPercent / 100) * 24);
}

export function buildRecommendations(
  todos: TodoItem[],
  snapshots: QuotaSnapshot[],
  now: Date = new Date(),
  settings: AppSettings = DEFAULT_APP_SETTINGS,
): Record<string, TodoRecommendation> {
  const nowMs = now.getTime();
  const snapshotsById = new Map<string, QuotaSnapshot>();
  for (const s of snapshots) {
    if (
      s.enabled &&
      s.status !== 'unconfigured' &&
      s.status !== 'loading' &&
      !(s.status === 'error' && !s.stale) &&
      s.windows.length > 0
    ) {
      snapshotsById.set(s.providerId, s);
    }
  }

  // Track active assigned load per provider so we softly balance heavy tasks
  const assignedPoints = new Map<string, number>();
  for (const t of todos) {
    if (t.status === 'done' || !t.assignedProviderId) continue;
    const pts = t.costTier === 'heavy' ? 4 : t.costTier === 'medium' ? 2 : 1;
    assignedPoints.set(
      t.assignedProviderId,
      (assignedPoints.get(t.assignedProviderId) ?? 0) + pts,
    );
  }

  const results: Record<string, TodoRecommendation> = {};

  for (const todo of todos) {
    if (todo.status === 'done') continue;

    const categoryMatrix =
      BENCHMARK_MATRIX[todo.category] ?? BENCHMARK_MATRIX.fullstack;
    const candidates =
      categoryMatrix[todo.costTier] ?? categoryMatrix.medium;

    const scored: RecommendationAlternative[] = [];

    for (const cand of candidates) {
      const model = MODEL_BY_ID.get(cand.modelId);
      if (!model) continue;
      const snap = snapshotsById.get(model.providerId);

      // If no live snapshots have loaded yet, still produce benchmark recommendation cleanly
      let score = cand.fitScore;
      const reasonParts: string[] = [cand.rationale];

      if (snap) {
        const rem = getBucketRemaining(snap, model.windowGroup);
        if (rem !== null) {
          score += quotaHealthAdjustment(
            todo.costTier,
            rem,
            settings.criticalThresholdPercent,
          );
          const bucketPrefix = model.windowGroup ? `${model.windowGroup} 池` : snap.name;
          if (rem <= 0) {
            reasonParts.unshift(`${bucketPrefix}额度已耗尽`);
          } else if (rem <= settings.criticalThresholdPercent) {
            reasonParts.unshift(`${bucketPrefix}仅剩 ${Math.round(rem)}%`);
          } else {
            reasonParts.push(`${bucketPrefix}剩 ${Math.round(rem)}%`);
          }
        }

        const soonInfo = getBucketSoonestReset(
          snap,
          model.windowGroup,
          nowMs,
          settings.useSoonHours5h,
        );
        if (soonInfo) {
          score += 14;
          reasonParts.unshift(
            soonInfo.remaining5hUnits !== undefined
              ? `${soonInfo.label}剩约 ${soonInfo.remaining5hUnits.toFixed(1)} 个 5H（约 ${formatHoursShort(soonInfo.hoursLeft)} 后重置，易用不完）`
              : `${soonInfo.label}剩 ${Math.round(soonInfo.remainingPercent)}% 且约 ${formatHoursShort(soonInfo.hoursLeft)} 后刷新`,
          );
        }

        if (snap.stale) {
          score -= 4;
        }
      } else if (snapshotsById.size > 0) {
        // Other providers are online while this model's provider is unavailable
        score -= 35;
        reasonParts.push('当前通道离线/不可用');
      }

      const loadPts = assignedPoints.get(model.providerId) ?? 0;
      score -= Math.min(8, Math.floor(loadPts * 1.2));

      scored.push({
        modelId: model.id,
        modelName: model.name,
        providerId: model.providerId,
        providerName: snap?.name ?? model.providerName,
        ...(model.windowGroup ? { windowGroup: model.windowGroup } : {}),
        score: Math.max(0, Math.min(100, Math.round(score))),
        reason: reasonParts.slice(0, 2).join(' · '),
      });
    }

    scored.sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (!top) continue;

    let warning: string | null = null;
    const boundModel = findModelByIdOrName(todo.preferredModel);
    const boundProviderId = todo.assignedProviderId ?? boundModel?.providerId ?? null;
    if (boundProviderId) {
      const boundSnap = snapshotsById.get(boundProviderId);
      if (boundSnap) {
        const boundRem = getBucketRemaining(boundSnap, boundModel?.windowGroup);
        const boundLabel = boundModel
          ? `${boundModel.name} (${boundSnap.name})`
          : boundSnap.name;
        const isDifferentTarget =
          top.modelId !== boundModel?.id &&
          (top.providerId !== boundProviderId ||
            top.windowGroup !== boundModel?.windowGroup);

        if (
          boundRem !== null &&
          boundRem <= settings.criticalThresholdPercent
        ) {
          warning = isDifferentTarget
            ? `${boundLabel} 额度紧张（剩 ${Math.round(boundRem)}%），建议切换为 ${top.modelName}`
            : `${boundLabel} 当前额度紧张（剩 ${Math.round(boundRem)}%），请注意节奏`;
        } else if (
          todo.costTier === 'heavy' &&
          boundRem !== null &&
          boundRem < 30 &&
          isDifferentTarget
        ) {
          warning = `高难度任务消耗较大，${boundLabel} 仅剩 ${Math.round(boundRem)}%，可切换为 ${top.modelName}`;
        }
      }
    }

    results[todo.id] = {
      todoId: todo.id,
      recommendedModelId: top.modelId,
      recommendedModelName: top.modelName,
      recommendedProviderId: top.providerId,
      recommendedProviderName: top.providerName,
      ...(top.windowGroup ? { recommendedWindowGroup: top.windowGroup } : {}),
      score: top.score,
      reason: top.reason,
      warning,
      alternatives: scored.slice(1, 3),
    };
  }

  return results;
}

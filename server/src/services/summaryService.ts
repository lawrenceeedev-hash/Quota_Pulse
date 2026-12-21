import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  GenerateSummaryInput,
  QuotaSnapshot,
  SummaryEvidence,
  SummaryPeriodType,
  TodoCategory,
  TodoCostTier,
  WorkSummaryRecord,
} from '@quota/shared';
import {
  readCcSwitchProviderCredentials,
  readCcSwitchUsageSummary,
} from '../adapters/ccSwitchReader.js';
import { adapterFetch } from '../adapters/httpClient.js';
import { createTimeoutSignal, sanitizeErrorMessage } from '../adapters/types.js';
import type { AppDatabase } from '../db/database.js';
import type { ProviderStore } from './providerStore.js';
import type { TodoStore } from './todoStore.js';
import { resolvePeriodRange, type WorkLogStore } from './workLogStore.js';
import { collectWorkspaceActivities } from './workspaceCollector.js';

const OPENCODE_CHAT_ENDPOINT = 'https://opencode.ai/zen/go/v1/chat/completions';
const SUMMARY_MODEL_ID = 'deepseek-v4.1-flash';
const SUMMARY_MODEL_LABEL = 'DeepSeek V4.1 Flash (OpenCode Go)';

interface SummaryRow {
  id: string;
  period_type: string;
  period_key: string;
  start_date: string;
  end_date: string;
  title: string;
  markdown: string;
  model_used: string;
  file_path: string | null;
  evidence_json: string | null;
  created_at: string;
  updated_at: string;
}

const CATEGORY_ZH: Record<TodoCategory, string> = {
  writing: '材料撰写',
  research: '方法科研',
  fullstack: '前后端开发',
};

const DIFFICULTY_ZH: Record<TodoCostTier, string> = {
  light: '低难度',
  medium: '中难度',
  heavy: '高难度',
};

function mapSummaryRow(row: SummaryRow): WorkSummaryRecord {
  let evidence: SummaryEvidence | null = null;
  if (row.evidence_json) {
    try {
      evidence = JSON.parse(row.evidence_json) as SummaryEvidence;
    } catch {
      evidence = null;
    }
  }
  return {
    id: row.id,
    periodType: row.period_type as SummaryPeriodType,
    periodKey: row.period_key,
    startDate: row.start_date,
    endDate: row.end_date,
    title: row.title,
    markdown: row.markdown,
    modelUsed: row.model_used,
    filePath: row.file_path,
    evidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SummaryService {
  constructor(
    private readonly database: AppDatabase,
    private readonly todoStore: TodoStore,
    private readonly workLogStore: WorkLogStore,
    private readonly providerStore: ProviderStore,
    private readonly getLiveSnapshots: () => QuotaSnapshot[],
    private readonly appBaseDir: string,
  ) {}

  public resolveOutputDir(): string {
    const raw = this.providerStore.getSettings().summary.outputDir || 'summaries';
    return path.isAbsolute(raw) ? raw : path.resolve(this.appBaseDir, raw);
  }

  public list(periodType?: SummaryPeriodType): WorkSummaryRecord[] {
    const rows = periodType
      ? (this.database.db
          .prepare(
            `SELECT * FROM work_summaries
             WHERE period_type = ?
             ORDER BY period_key DESC, updated_at DESC`,
          )
          .all(periodType) as unknown as SummaryRow[])
      : (this.database.db
          .prepare(
            `SELECT * FROM work_summaries
             ORDER BY period_key DESC, updated_at DESC`,
          )
          .all() as unknown as SummaryRow[]);
    return rows.map(mapSummaryRow);
  }

  public getById(id: string): WorkSummaryRecord | null {
    const row = this.database.db
      .prepare('SELECT * FROM work_summaries WHERE id = ?')
      .get(id) as unknown as SummaryRow | undefined;
    return row ? mapSummaryRow(row) : null;
  }

  public getByPeriod(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): WorkSummaryRecord | null {
    const row = this.database.db
      .prepare(
        'SELECT * FROM work_summaries WHERE period_type = ? AND period_key = ?',
      )
      .get(periodType, periodKey) as unknown as SummaryRow | undefined;
    return row ? mapSummaryRow(row) : null;
  }

  public hasSummary(
    periodType: SummaryPeriodType,
    periodKey: string,
  ): boolean {
    const row = this.database.db
      .prepare(
        'SELECT 1 FROM work_summaries WHERE period_type = ? AND period_key = ? LIMIT 1',
      )
      .get(periodType, periodKey);
    return Boolean(row);
  }

  public updateMarkdown(
    id: string,
    markdown: string,
    title?: string,
  ): WorkSummaryRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const nextMarkdown = markdown.trim();
    if (!nextMarkdown) {
      throw new Error('总结内容不能为空');
    }
    const nextTitle = title?.trim() || existing.title;
    const now = new Date().toISOString();
    const filePath = this.syncMarkdownFile(
      existing.periodType,
      existing.periodKey,
      nextMarkdown,
    );

    this.database.db
      .prepare(
        `UPDATE work_summaries
         SET title = ?, markdown = ?, file_path = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextTitle, nextMarkdown, filePath, now, id);

    return this.getById(id);
  }

  public delete(id: string): boolean {
    const existing = this.getById(id);
    if (!existing) return false;
    const res = this.database.db
      .prepare('DELETE FROM work_summaries WHERE id = ?')
      .run(id);
    if (existing.filePath) {
      try {
        unlinkSync(existing.filePath);
      } catch {
        // ignore missing file
      }
    }
    return Number(res.changes) > 0;
  }

  public async generate(
    input: GenerateSummaryInput,
    now: Date = new Date(),
  ): Promise<WorkSummaryRecord> {
    const settings = this.providerStore.getSettings();
    const range = resolvePeriodRange(input.periodType, input.periodKey, now);

    const { evidence, sourceSummaries } = await this.collectEvidence(
      input.periodType,
      range.periodKey,
      range.startDate,
      range.endDate,
      input.extraNote?.trim() || undefined,
    );

    const markdown = await this.callDeepSeekSummary(
      input.periodType,
      range.label,
      evidence,
      sourceSummaries,
    );

    const filePath = this.syncMarkdownFile(
      input.periodType,
      range.periodKey,
      markdown,
    );

    const nowIso = now.toISOString();
    const existing = this.getByPeriod(input.periodType, range.periodKey);
    const id = existing?.id ?? randomUUID();

    if (existing) {
      this.database.db
        .prepare(
          `UPDATE work_summaries
           SET start_date = ?, end_date = ?, title = ?, markdown = ?, model_used = ?,
               file_path = ?, evidence_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          range.startDate,
          range.endDate,
          range.label,
          markdown,
          SUMMARY_MODEL_LABEL,
          filePath,
          JSON.stringify(evidence),
          nowIso,
          id,
        );
    } else {
      this.database.db
        .prepare(
          `INSERT INTO work_summaries (
            id, period_type, period_key, start_date, end_date, title,
            markdown, model_used, file_path, evidence_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.periodType,
          range.periodKey,
          range.startDate,
          range.endDate,
          range.label,
          markdown,
          SUMMARY_MODEL_LABEL,
          filePath,
          JSON.stringify(evidence),
          nowIso,
          nowIso,
        );
    }

    return this.getById(id)!;
  }

  private syncMarkdownFile(
    periodType: SummaryPeriodType,
    periodKey: string,
    markdown: string,
  ): string {
    const baseDir = this.resolveOutputDir();
    const subDir = path.join(baseDir, periodType);
    mkdirSync(subDir, { recursive: true });
    const safeKey = periodKey.replace(/[^0-9A-Za-z_-]/g, '_');
    const filePath = path.join(subDir, `${safeKey}.md`);
    writeFileSync(filePath, `${markdown.trimEnd()}\n`, 'utf8');
    return filePath;
  }

  private async collectEvidence(
    periodType: SummaryPeriodType,
    periodKey: string,
    startDate: string,
    endDate: string,
    extraNote?: string,
  ): Promise<{
    evidence: SummaryEvidence;
    sourceSummaries: WorkSummaryRecord[];
  }> {
    const settings = this.providerStore.getSettings();
    const todos = this.todoStore.list();
    const events = this.workLogStore.listEventsInRange(startDate, endDate);
    const logs = this.workLogStore.listWorkLogs({
      startDate,
      endDate,
      limit: 120,
    });

    const completed = todos
      .filter((t) => {
        if (t.status !== 'done' || !t.completedAt) return false;
        const d = t.completedAt.slice(0, 10);
        return d >= startDate && d <= endDate;
      })
      .map((t) => ({
        title: t.title,
        category: t.category,
        costTier: t.costTier,
      }));

    const inProgress = todos
      .filter((t) => t.status === 'in_progress')
      .map((t) => ({
        title: t.title,
        category: t.category,
        costTier: t.costTier,
      }));

    const createdCount = events.filter((e) => e.event_type === 'created').length;
    const vscodeOpens = events.filter((e) => e.event_type === 'opened_vscode').length;

    // Collect source child summaries for hierarchical rollup (weekly <- dailies, monthly <- weeklies + dailies)
    let sourceSummaries: WorkSummaryRecord[] = [];
    if (periodType === 'weekly') {
      sourceSummaries = this.list('daily')
        .filter((s) => s.periodKey >= startDate && s.periodKey <= endDate)
        .reverse();
    } else if (periodType === 'monthly') {
      const weeklies = this.list('weekly')
        .filter((s) => s.endDate >= startDate && s.startDate <= endDate)
        .reverse();
      const dailies = this.list('daily')
        .filter((s) => s.periodKey >= startDate && s.periodKey <= endDate)
        .reverse();
      sourceSummaries = weeklies.length > 0 ? weeklies : dailies;
    }

    // Collect workspace Git + file changes for daily summaries (or when weekly/monthly has no child summaries)
    const shouldScanWorkspaces =
      periodType === 'daily' || sourceSummaries.length === 0;
    const workspacePaths: string[] = [];
    if (shouldScanWorkspaces) {
      for (const t of todos) {
        if (!t.workspacePath) continue;
        // Include active tasks & tasks completed inside this period
        const completedInRange =
          t.completedAt &&
          t.completedAt.slice(0, 10) >= startDate &&
          t.completedAt.slice(0, 10) <= endDate;
        if (t.status !== 'done' || completedInRange) {
          workspacePaths.push(t.workspacePath);
        }
      }
    }

    const workspaces = shouldScanWorkspaces
      ? await collectWorkspaceActivities(workspacePaths, startDate, endDate, {
          includeGitLogs: settings.summary.includeGitLogs,
          includeFileChanges: settings.summary.includeFileChanges,
          sshMountMappings: settings.summary.sshMountMappings,
        })
      : [];

    // Quota & model usage summary
    const quotaSummary: SummaryEvidence['quotaSummary'] = [];
    if (settings.summary.includeQuotaStats) {
      if (settings.syncFromCcSwitch) {
        const buckets = readCcSwitchUsageSummary(startDate, endDate);
        for (const b of buckets.slice(0, 10)) {
          quotaSummary.push({
            providerName: b.appType,
            model: b.model,
            requests: b.requests,
            totalTokens: b.totalTokens,
            billedCostUsd: b.billedCostUsd,
          });
        }
      }
      for (const snap of this.getLiveSnapshots()) {
        if (snap.status !== 'ok') continue;
        quotaSummary.push({
          providerName: snap.name,
          remainingNote: snap.headline ?? undefined,
        });
      }
    }

    const evidence: SummaryEvidence = {
      periodType,
      periodKey,
      startDate,
      endDate,
      todoStats: {
        completed,
        inProgress,
        createdCount,
        vscodeOpens,
      },
      workLogs: logs.map((l) => ({
        logDate: l.logDate,
        todoTitle: l.todoTitle,
        content: l.content,
      })),
      workspaces,
      quotaSummary,
      ...(sourceSummaries.length > 0
        ? { sourceSummaryKeys: sourceSummaries.map((s) => s.periodKey) }
        : {}),
      ...(extraNote ? { extraNote } : {}),
    };

    return { evidence, sourceSummaries };
  }

  private resolveOpenCodeApiKey(): string | null {
    const settings = this.providerStore.getSettings();
    if (settings.syncFromCcSwitch) {
      const creds = readCcSwitchProviderCredentials();
      if (creds?.opencodeGo?.apiKey) {
        return creds.opencodeGo.apiKey;
      }
    }
    const envKey = process.env['OPENCODE_GO_API_KEY']?.trim();
    return envKey || null;
  }

  private async callDeepSeekSummary(
    periodType: SummaryPeriodType,
    periodLabel: string,
    evidence: SummaryEvidence,
    sourceSummaries: WorkSummaryRecord[],
  ): Promise<string> {
    const apiKey = this.resolveOpenCodeApiKey();
    if (!apiKey) {
      throw new Error(
        '未找到 OpenCode Go API Key（请确认 CC Switch 中已配置 OpenCode Go 或设置环境变量 OPENCODE_GO_API_KEY）',
      );
    }

    const systemPrompt = [
      '你是一名严谨、务实的个人科研与工程工作复盘助手。',
      '请严格基于用户提供的事实数据（任务状态、进展笔记、Git 提交、文件变动、额度消耗及历史下级总结）撰写简洁、高信息密度的中文 Markdown 工作总结。',
      '硬性规则：',
      '1. 只陈述有事实依据的内容，绝对禁止编造未发生的提交、实验结果或工作项。',
      '2. 若某些维度暂无记录（如当日无 Git 提交或无补充笔记），简短说明即可，不要堆砌空洞套话。',
      '3. 语言克制、条理清晰，善用二级标题与简短要点，控制篇幅便于回看与归档。',
    ].join('\n');

    const userPrompt = buildSummaryPrompt(
      periodType,
      periodLabel,
      evidence,
      sourceSummaries,
    );

    const response = await adapterFetch(OPENCODE_CHAT_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'opencode/1.0',
        'x-opencode-session': `ses_${randomUUID().replace(/-/g, '')}`,
        'x-opencode-request': `req_${randomUUID().replace(/-/g, '')}`,
      },
      body: JSON.stringify({
        model: SUMMARY_MODEL_ID,
        temperature: 0.3,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: createTimeoutSignal(60_000),
    });

    if (!response.ok) {
      throw new Error(
        `OpenCode Go (${SUMMARY_MODEL_ID}) 返回 HTTP ${response.status}`,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch (err) {
      throw new Error(`解析模型返回失败: ${sanitizeErrorMessage(err)}`);
    }

    const content = extractChatCompletionText(data);
    if (!content) {
      throw new Error('模型返回内容为空，请稍后重试');
    }
    return content;
  }
}

function extractChatCompletionText(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0] as {
    message?: { content?: unknown };
    text?: unknown;
  };
  if (typeof first?.message?.content === 'string') {
    return first.message.content.trim();
  }
  if (Array.isArray(first?.message?.content)) {
    return first.message.content
      .map((part) =>
        part && typeof part === 'object' && 'text' in part
          ? String((part as { text?: unknown }).text ?? '')
          : '',
      )
      .join('')
      .trim();
  }
  if (typeof first?.text === 'string') {
    return first.text.trim();
  }
  return '';
}

function buildSummaryPrompt(
  periodType: SummaryPeriodType,
  periodLabel: string,
  evidence: SummaryEvidence,
  sourceSummaries: WorkSummaryRecord[],
): string {
  const lines: string[] = [];
  lines.push(`请为 **${periodLabel}**（范围：${evidence.startDate} 至 ${evidence.endDate}）生成一份中文 Markdown 工作总结。`);
  lines.push('');

  if (periodType === 'daily') {
    lines.push('建议结构：');
    lines.push(`# ${periodLabel}`);
    lines.push('## 一、今日核心进展与完成项');
    lines.push('## 二、代码与工作目录产出');
    lines.push('## 三、推进中与待解决事项');
    lines.push('## 四、AI 额度与模型使用简报');
  } else if (periodType === 'weekly') {
    lines.push('建议结构：');
    lines.push(`# ${periodLabel}`);
    lines.push('## 一、本周关键成果（按材料撰写 / 方法科研 / 前后端开发归类）');
    lines.push('## 二、主要产出与里程碑');
    lines.push('## 三、未闭环项与下周衔接');
    lines.push('## 四、周度 AI 模型与额度复盘');
  } else {
    lines.push('建议结构：');
    lines.push(`# ${periodLabel}`);
    lines.push('## 一、本月核心里程碑与成果总结');
    lines.push('## 二、三类工作投入与产出结构（材料撰写 / 方法科研 / 前后端开发）');
    lines.push('## 三、持续推进项与瓶颈复盘');
    lines.push('## 四、月度 AI 订阅额度利用率与性价比回顾');
  }

  lines.push('');
  lines.push('---');
  lines.push('### 采集到的客观数据');

  lines.push(
    `- 任务统计：已完成 ${evidence.todoStats.completed.length} 项，进行中 ${evidence.todoStats.inProgress.length} 项，新建 ${evidence.todoStats.createdCount} 项，通过 VS Code 打开工作区 ${evidence.todoStats.vscodeOpens} 次。`,
  );

  if (evidence.todoStats.completed.length > 0) {
    lines.push('\n#### 已完成任务');
    for (const t of evidence.todoStats.completed) {
      lines.push(
        `- [${CATEGORY_ZH[t.category]} · ${DIFFICULTY_ZH[t.costTier]}] ${t.title}`,
      );
    }
  }

  if (evidence.todoStats.inProgress.length > 0) {
    lines.push('\n#### 进行中任务');
    for (const t of evidence.todoStats.inProgress) {
      lines.push(
        `- [${CATEGORY_ZH[t.category]} · ${DIFFICULTY_ZH[t.costTier]}] ${t.title}`,
      );
    }
  }

  if (evidence.workLogs.length > 0) {
    lines.push('\n#### 手动进展笔记');
    for (const log of evidence.workLogs) {
      const prefix = log.todoTitle ? `[${log.logDate} · ${log.todoTitle}]` : `[${log.logDate}]`;
      lines.push(`- ${prefix} ${log.content}`);
    }
  }

  if (evidence.extraNote) {
    lines.push('\n#### 用户额外补充');
    lines.push(evidence.extraNote);
  }

  if (evidence.workspaces.length > 0) {
    lines.push('\n#### 工作目录 Git 与文件变动');
    for (const ws of evidence.workspaces) {
      const loc =
        ws.accessMode === 'ssh_remote'
          ? `${ws.workspacePath} (SSH ${ws.sshAlias}:${ws.remotePath})`
          : ws.workspacePath;
      lines.push(`- 目录：${loc}`);
      if (ws.warning) {
        lines.push(`  - 提示：${ws.warning}`);
      }
      if (ws.commits.length > 0) {
        lines.push(`  - 新增 Git 提交 (${ws.commits.length} 条)：`);
        for (const c of ws.commits.slice(0, 15)) {
          lines.push(
            `    - \`${c.hash}\` ${c.date} ${c.subject}${c.statSummary ? ` (${c.statSummary})` : ''}`,
          );
        }
      }
      if (ws.uncommittedFiles.length > 0) {
        lines.push(
          `  - 未提交改动 (${ws.uncommittedFiles.length} 个)：${ws.uncommittedFiles.slice(0, 12).join(', ')}`,
        );
      }
      if (ws.modifiedFiles.length > 0) {
        lines.push(
          `  - 期间修改文件 (${ws.modifiedFiles.length} 个)：${ws.modifiedFiles.slice(0, 15).join(', ')}`,
        );
      }
    }
  }

  if (evidence.quotaSummary.length > 0) {
    lines.push('\n#### AI 模型调用与额度状态');
    for (const q of evidence.quotaSummary) {
      if (q.model) {
        lines.push(
          `- ${q.providerName} / ${q.model}: ${q.requests ?? 0} 次请求, ${q.totalTokens ?? 0} tokens, $${(q.billedCostUsd ?? 0).toFixed(3)}`,
        );
      } else if (q.remainingNote) {
        lines.push(`- ${q.providerName}: ${q.remainingNote}`);
      }
    }
  }

  if (sourceSummaries.length > 0) {
    lines.push(
      `\n#### 本周期内的下级历史总结（共 ${sourceSummaries.length} 份，请重点提炼归并）`,
    );
    for (const src of sourceSummaries) {
      lines.push(`\n##### ${src.title} (${src.periodKey})`);
      lines.push(src.markdown.slice(0, 2200));
    }
  }

  return lines.join('\n');
}

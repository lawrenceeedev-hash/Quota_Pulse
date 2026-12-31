export type BuiltinProviderId =
  | 'google-ai-pro'
  | 'openai-plus'
  | 'opencode-go'
  | 'vexlapi';

export type ProviderKind =
  | 'google_agy'
  | 'openai_codex'
  | 'opencode_go'
  | 'sub2api'
  | 'custom_http';

export type ProviderCategory = 'official' | 'coding_plan' | 'relay' | 'custom';

export type QuotaWindowKind =
  | '5h'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'subscription'
  | 'balance';

export type QuotaStatus = 'ok' | 'degraded' | 'error' | 'loading' | 'unconfigured';

export type UrgencyTag =
  | 'use_soon'
  | 'plenty'
  | 'caution'
  | 'critical'
  | 'exhausted'
  | 'unknown';

export interface QuotaWindow {
  id: string;
  group?: string;
  label: string;
  kind: QuotaWindowKind;
  remainingPercent: number | null;
  usedPercent: number | null;
  remainingAmount?: number | null;
  usedAmount?: number | null;
  limitAmount?: number | null;
  unit?: string;
  resetsAt: string | null;
  windowSeconds?: number | null;
  /** How many full 5-hour quota windows one full weekly quota equals (for platforms with both 5h and weekly caps). */
  weeklyTo5hRatio?: number | null;
  isPrimary?: boolean;
}

/** Empirical/official conversion ratios: 1 full weekly quota ≈ N full 5-hour quotas */
export const WEEKLY_TO_5H_RATIOS = {
  opencodeGo: 2.5,
  openaiPlus: 6.0,
  googleAiProGemini: 3.8,
  googleAiProClaudeGpt: 2.0,
} as const;

/** Default realistic daily consumption capacity in 5-hour quota units */
export const WEEKLY_DAILY_5H_BUDGET = 2;

/** Minimum remaining 5-hour units required before triggering a weekly expiry overflow warning */
export const WEEKLY_OVERFLOW_MIN_5H_UNITS = 1;

export interface Weekly5hPaceInfo {
  ratio: number;
  remaining5hUnits: number;
  available5hUnits: number | null;
  daysLeft: number | null;
  isOverflowRisk: boolean;
}

/**
 * Evaluates a weekly quota window in equivalent 5-hour quota units and checks
 * whether remaining quota exceeds what can realistically be consumed before reset
 * at `daily5hBudget` full 5h windows per day (default: 2/day).
 * Never flags overflow when remaining quota is below `minAlertUnits` (default: 1).
 */
export function evaluateWeekly5hPace(
  win: Pick<QuotaWindow, 'kind' | 'remainingPercent' | 'resetsAt' | 'weeklyTo5hRatio'>,
  nowMs: number = Date.now(),
  daily5hBudget: number = WEEKLY_DAILY_5H_BUDGET,
  minAlertUnits: number = WEEKLY_OVERFLOW_MIN_5H_UNITS,
): Weekly5hPaceInfo | null {
  if (
    win.kind !== 'weekly' ||
    win.weeklyTo5hRatio === null ||
    win.weeklyTo5hRatio === undefined ||
    !Number.isFinite(win.weeklyTo5hRatio) ||
    win.weeklyTo5hRatio <= 0 ||
    win.remainingPercent === null ||
    !Number.isFinite(win.remainingPercent)
  ) {
    return null;
  }

  const clampedPercent = Math.max(0, Math.min(100, win.remainingPercent));
  const remaining5hUnits = (clampedPercent / 100) * win.weeklyTo5hRatio;

  let daysLeft: number | null = null;
  let available5hUnits: number | null = null;

  if (win.resetsAt) {
    const resetMs = Date.parse(win.resetsAt);
    if (Number.isFinite(resetMs)) {
      const deltaMs = resetMs - nowMs;
      if (deltaMs > 0) {
        daysLeft = deltaMs / 86_400_000;
        available5hUnits = daysLeft * Math.max(0, daily5hBudget);
      }
    }
  }

  const eps = 1e-9;
  const isOverflowRisk =
    available5hUnits !== null &&
    remaining5hUnits + eps >= minAlertUnits &&
    remaining5hUnits > available5hUnits + eps;

  return {
    ratio: win.weeklyTo5hRatio,
    remaining5hUnits,
    available5hUnits,
    daysLeft,
    isOverflowRisk,
  };
}

export interface ProviderModelStat {
  model: string;
  requests?: number;
  totalTokens?: number;
  billedCostUsd?: number;
}

export interface DailyUsagePoint {
  date: string;
  requests?: number;
  totalTokens?: number;
  billedCostUsd?: number;
}

export interface QuotaSnapshot {
  providerId: string;
  name: string;
  subtitle?: string;
  kind: ProviderKind;
  category: ProviderCategory;
  websiteUrl?: string;
  accentColor: string;
  source: 'auto_local' | 'cc_switch' | 'custom';
  enabled: boolean;
  status: QuotaStatus;
  stale: boolean;
  urgency: UrgencyTag;
  urgencyHint?: string;
  windows: QuotaWindow[];
  headline?: string;
  planName?: string;
  supportedModels?: string[];
  modelStats?: ProviderModelStat[];
  dailyUsage?: DailyUsagePoint[];
  fetchedAt: string | null;
  nextRefreshAt: string | null;
  error?: string | null;
  latencyMs?: number | null;
}

export interface CustomHttpFieldMapping {
  remainingPath?: string;
  usedPath?: string;
  limitPath?: string;
  remainingPercentPath?: string;
  usedPercentPath?: string;
  resetsAtPath?: string;
  planNamePath?: string;
  unit?: string;
  windowLabel?: string;
}

export interface CustomProviderInput {
  id?: string;
  name: string;
  subtitle?: string;
  kind: 'sub2api' | 'opencode_go' | 'custom_http';
  baseUrl: string;
  endpointPath?: string;
  apiKey?: string;
  authHeader?: string;
  authPrefix?: string;
  websiteUrl?: string;
  accentColor?: string;
  enabled?: boolean;
  pollIntervalSec?: number;
  fieldMapping?: CustomHttpFieldMapping;
}

export interface CustomProviderPublic {
  id: string;
  name: string;
  subtitle?: string;
  kind: 'sub2api' | 'opencode_go' | 'custom_http';
  baseUrl: string;
  endpointPath?: string;
  hasApiKey: boolean;
  apiKeyHint?: string;
  authHeader: string;
  authPrefix: string;
  websiteUrl?: string;
  accentColor: string;
  enabled: boolean;
  pollIntervalSec: number;
  fieldMapping?: CustomHttpFieldMapping;
  createdAt: string;
  updatedAt: string;
}

export type TodoPriority = 'p0' | 'p1' | 'p2' | 'p3';
/** Difficulty tier: light = 低难度, medium = 中难度, heavy = 高难度 */
export type TodoCostTier = 'light' | 'medium' | 'heavy';
/** Task category: writing = 材料撰写, research = 方法科研, fullstack = 前后端开发 */
export type TodoCategory = 'writing' | 'research' | 'fullstack';
export type TodoStatus = 'todo' | 'in_progress' | 'done';

export interface ModelCatalogEntry {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  windowGroup?: string;
  summary: string;
}

export interface TodoItem {
  id: string;
  title: string;
  notes: string;
  status: TodoStatus;
  priority: TodoPriority;
  costTier: TodoCostTier;
  category: TodoCategory;
  assignedProviderId: string | null;
  preferredModel: string | null;
  workspacePath: string | null;
  dueDate: string | null;
  sortOrder: number;
  pomodoroCount: number;
  pomodoroMinutes: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateTodoInput {
  title: string;
  notes?: string;
  priority?: TodoPriority;
  costTier?: TodoCostTier;
  category?: TodoCategory;
  assignedProviderId?: string | null;
  preferredModel?: string | null;
  workspacePath?: string | null;
  dueDate?: string | null;
}

export interface UpdateTodoInput {
  title?: string;
  notes?: string;
  status?: TodoStatus;
  priority?: TodoPriority;
  costTier?: TodoCostTier;
  category?: TodoCategory;
  assignedProviderId?: string | null;
  preferredModel?: string | null;
  workspacePath?: string | null;
  dueDate?: string | null;
  sortOrder?: number;
}

export interface RecommendationAlternative {
  modelId: string;
  modelName: string;
  providerId: string;
  providerName: string;
  windowGroup?: string;
  score: number;
  reason: string;
}

export interface TodoRecommendation {
  todoId: string;
  recommendedModelId: string;
  recommendedModelName: string;
  recommendedProviderId: string;
  recommendedProviderName: string;
  recommendedWindowGroup?: string;
  score: number;
  reason: string;
  warning?: string | null;
  alternatives: RecommendationAlternative[];
}

export interface ChannelLoadSummary {
  providerId: string;
  providerName: string;
  accentColor: string;
  todoCount: number;
  inProgressCount: number;
  heavyCount: number;
  weightedPoints: number;
}

export interface SshMountMapping {
  drivePrefix: string; // e.g. "R:\\" or "X:\\"
  sshAlias: string; // e.g. "dev-server"
  remoteBasePath: string; // e.g. "/home/user/workspace"
  shellWrapper?: 'sh' | 'direct';
}

export interface SummarySettings {
  enabled: boolean;
  outputDir: string; // relative to app root or absolute path, default "summaries"
  dailyTriggerTime: string; // "HH:MM", default "23:50"
  autoGenerateWeeklyOnMonday: boolean;
  autoGenerateMonthlyOnFirst: boolean;
  remindMissedOnStartup: boolean;
  includeGitLogs: boolean;
  includeFileChanges: boolean;
  includeQuotaStats: boolean;
  sshMountMappings: SshMountMapping[];
}

export type PomodoroMode = 'work' | 'break';

export interface PomodoroSettings {
  workMinutes: number; // 1..180, default 25
  breakMinutes: number; // 1..60, default 5
  autoStartBreak: boolean;
  autoStartWork: boolean;
  soundEnabled: boolean;
  desktopNotify: boolean;
  strongAlertPopup: boolean;
  bringToFront: boolean;
}

export type PomodoroAlertAction = 'start_next' | 'focus_main' | 'dismiss';

export interface PomodoroAlertPayload {
  id: string;
  finishedMode: PomodoroMode;
  nextMode: PomodoroMode;
  durationMinutes: number;
  nextDurationMinutes: number;
  todoTitle: string | null;
  pomodoroCount: number | null;
  autoStartedNext: boolean;
  completedAt: string;
  isPreview?: boolean;
}

export interface PomodoroSession {
  id: string;
  todoId: string | null;
  todoTitle: string | null;
  mode: PomodoroMode;
  durationMinutes: number;
  startedAt: string;
  completedAt: string;
  sessionDate: string; // YYYY-MM-DD local date
}

export interface CreatePomodoroSessionInput {
  todoId?: string | null;
  mode: PomodoroMode;
  durationMinutes: number;
  startedAt?: string;
  completedAt?: string;
}

export interface PomodoroTodayStats {
  date: string;
  workCount: number;
  workMinutes: number;
  breakCount: number;
  totalWorkCount: number;
  totalWorkMinutes: number;
}

export interface AppSettings {
  syncFromCcSwitch: boolean;
  pollIntervalsSec: Record<string, number>;
  warningThresholdPercent: number;
  criticalThresholdPercent: number;
  useSoonHours5h: number;
  minimizeToTray: boolean;
  compactMode: boolean;
  summary: SummarySettings;
  pomodoro: PomodoroSettings;
}

export const DEFAULT_SSH_MOUNT_MAPPINGS: SshMountMapping[] = [];

export const DEFAULT_SUMMARY_SETTINGS: SummarySettings = {
  enabled: true,
  outputDir: 'summaries',
  dailyTriggerTime: '23:50',
  autoGenerateWeeklyOnMonday: true,
  autoGenerateMonthlyOnFirst: true,
  remindMissedOnStartup: true,
  includeGitLogs: true,
  includeFileChanges: true,
  includeQuotaStats: true,
  sshMountMappings: DEFAULT_SSH_MOUNT_MAPPINGS,
};

export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
  workMinutes: 25,
  breakMinutes: 5,
  autoStartBreak: false,
  autoStartWork: false,
  soundEnabled: true,
  desktopNotify: true,
  strongAlertPopup: true,
  bringToFront: true,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  syncFromCcSwitch: true,
  pollIntervalsSec: {
    'google-ai-pro': 180,
    'openai-plus': 120,
    'opencode-go': 120,
    'vexlapi': 180,
  },
  warningThresholdPercent: 30,
  criticalThresholdPercent: 15,
  useSoonHours5h: 2,
  minimizeToTray: true,
  compactMode: false,
  summary: DEFAULT_SUMMARY_SETTINGS,
  pomodoro: DEFAULT_POMODORO_SETTINGS,
};

export type SummaryPeriodType = 'daily' | 'weekly' | 'monthly';

export type TodoEventType =
  | 'created'
  | 'started'
  | 'completed'
  | 'reopened'
  | 'opened_vscode'
  | 'model_assigned'
  | 'pomodoro_completed';

export interface WorkLogEntry {
  id: string;
  todoId: string | null;
  todoTitle?: string | null;
  content: string;
  logDate: string; // YYYY-MM-DD local date
  createdAt: string;
}

export interface CreateWorkLogInput {
  todoId?: string | null;
  content: string;
  logDate?: string;
}

export interface WorkspaceActivitySnapshot {
  workspacePath: string;
  accessMode: 'local' | 'ssh_remote';
  sshAlias?: string;
  remotePath?: string;
  isGitRepo: boolean;
  commits: Array<{
    hash: string;
    date: string;
    subject: string;
    statSummary?: string;
  }>;
  uncommittedFiles: string[];
  modifiedFiles: string[];
  warning?: string;
}

export interface SummaryEvidence {
  periodType: SummaryPeriodType;
  periodKey: string;
  startDate: string;
  endDate: string;
  todoStats: {
    completed: Array<{ title: string; category: TodoCategory; costTier: TodoCostTier }>;
    inProgress: Array<{ title: string; category: TodoCategory; costTier: TodoCostTier }>;
    createdCount: number;
    vscodeOpens: number;
  };
  workLogs: Array<{
    logDate: string;
    todoTitle?: string | null;
    content: string;
  }>;
  workspaces: WorkspaceActivitySnapshot[];
  quotaSummary: Array<{
    providerName: string;
    model?: string;
    requests?: number;
    totalTokens?: number;
    billedCostUsd?: number;
    remainingNote?: string;
  }>;
  sourceSummaryKeys?: string[];
  extraNote?: string;
}

export interface WorkSummaryRecord {
  id: string;
  periodType: SummaryPeriodType;
  periodKey: string; // YYYY-MM-DD | YYYY-Www | YYYY-MM
  startDate: string;
  endDate: string;
  title: string;
  markdown: string;
  modelUsed: string;
  filePath: string | null;
  evidence: SummaryEvidence | null;
  createdAt: string;
  updatedAt: string;
}

export interface PendingSummaryPrompt {
  periodType: SummaryPeriodType;
  periodKey: string;
  label: string;
  reason: string;
  startDate: string;
  endDate: string;
}

export interface GenerateSummaryInput {
  periodType: SummaryPeriodType;
  periodKey?: string;
  extraNote?: string;
}

export interface MusicLink {
  id: string;
  title: string;
  url: string;
  platform: string;
  tag: string;
  pinned: boolean;
  playCount: number;
  lastPlayedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMusicLinkInput {
  title?: string;
  url: string;
  tag?: string;
  pinned?: boolean;
}

export interface UpdateMusicLinkInput {
  title?: string;
  url?: string;
  tag?: string;
  pinned?: boolean;
}

export interface DashboardPayload {
  snapshots: QuotaSnapshot[];
  todos: TodoItem[];
  recommendations: Record<string, TodoRecommendation>;
  channelLoads: ChannelLoadSummary[];
  modelCatalog: ModelCatalogEntry[];
  pendingSummaries: PendingSummaryPrompt[];
  recentWorkLogs: WorkLogEntry[];
  pomodoroToday: PomodoroTodayStats;
  settings: AppSettings;
  serverTime: string;
}

export interface NativeMusicPlayerRect {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr?: number;
}

export interface NativeMusicPlayerBridge {
  load(
    url: string,
    options?: { darkMode?: boolean; muted?: boolean },
  ): Promise<void>;
  stop(): Promise<void>;
  setVisible(visible: boolean): Promise<void>;
  setBounds(rect: NativeMusicPlayerRect): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setDarkMode(enabled: boolean): Promise<boolean>;
  onLoadingChanged?(cb: (loading: boolean) => void): () => void;
}

export interface DesktopApiBridge {
  isElectron: boolean;
  isNativeWebView2?: boolean;
  musicPlayer?: NativeMusicPlayerBridge;
  setAlwaysOnTop(enabled: boolean): Promise<boolean>;
  getAlwaysOnTop(): Promise<boolean>;
  setMiniMode(enabled: boolean): Promise<boolean>;
  getMiniMode(): Promise<boolean>;
  hideToTray(): Promise<void>;
  openExternal(url: string): Promise<void>;
  openInVscode(dirPath: string): Promise<{ ok: boolean; error?: string }>;
  openPathInExplorer?(targetPath: string): Promise<{ ok: boolean; error?: string }>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  showNotification?(
    title: string,
    body: string,
    options?: { silent?: boolean },
  ): Promise<boolean>;
  triggerPomodoroAlert?(
    payload: PomodoroAlertPayload,
    options?: { strongAlertPopup?: boolean; bringToFront?: boolean },
  ): Promise<boolean>;
  dismissPomodoroAlert?(): Promise<void>;
  getPendingPomodoroAlert?(): Promise<PomodoroAlertPayload | null>;
  onPomodoroAlertData?(cb: (payload: PomodoroAlertPayload) => void): () => void;
  sendPomodoroAlertAction?(
    action: PomodoroAlertAction,
    alertId: string,
  ): Promise<void>;
  onPomodoroAlertAction?(
    cb: (action: PomodoroAlertAction, alertId: string) => void,
  ): () => void;
  setMusicWebviewDarkMode?(enabled: boolean): Promise<boolean>;
  getMusicWebviewDarkMode?(): Promise<boolean>;
  onMiniModeChanged?(cb: (enabled: boolean) => void): () => void;
  onAlwaysOnTopChanged?(cb: (enabled: boolean) => void): () => void;
  onNavigateTab?(cb: (tab: 'monitor' | 'summaries' | 'music') => void): () => void;
}

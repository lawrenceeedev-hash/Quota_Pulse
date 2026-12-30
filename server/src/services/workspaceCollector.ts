import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  SshMountMapping,
  WorkspaceActivitySnapshot,
} from '@quota/shared';

const execFileAsync = promisify(execFile);

const LOCAL_ACCESS_TIMEOUT_MS = 2500;
const LOCAL_SCAN_BUDGET_MS = 2500;
const LOCAL_WORKSPACE_TIMEOUT_MS = 6500;
const LOCAL_STAT_CONCURRENCY = 4;
const MAX_PARALLEL_WORKSPACES = 3;

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.cache',
  'checkpoints',
  'wandb',
  'logs',
  'data',
  'datasets',
  '.idea',
]);

const MAX_SCAN_DEPTH = 4;
const MAX_MODIFIED_FILES = 40;
const MAX_COMMITS = 35;

export interface ResolvedSshTarget {
  sshAlias: string;
  remotePath: string;
  shellWrapper: 'sh' | 'direct';
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Translates a Windows SSHFS path (e.g. `R:\project\sub`) to its configured
 * SSH host and POSIX absolute path (e.g. `dev-server`, `/home/user/workspace/project/sub`).
 */
export function translateToSshMount(
  windowsPath: string,
  mappings: SshMountMapping[],
): ResolvedSshTarget | null {
  const normalized = windowsPath.trim().replace(/\//g, '\\');
  if (!normalized || /[\0\r\n]/.test(normalized)) return null;

  // Prefer longest matching prefix first
  const sorted = [...mappings].sort(
    (a, b) => b.drivePrefix.length - a.drivePrefix.length,
  );

  for (const m of sorted) {
    const prefix = m.drivePrefix.replace(/\//g, '\\');
    const prefixNoSlash = prefix.replace(/\\+$/, '');
    const lowerNorm = normalized.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    const lowerPrefixNoSlash = prefixNoSlash.toLowerCase();

    let rel = '';
    if (lowerNorm === lowerPrefixNoSlash || lowerNorm === lowerPrefix) {
      rel = '';
    } else if (lowerNorm.startsWith(lowerPrefix)) {
      rel = normalized.slice(prefix.length);
    } else {
      continue;
    }

    const segments = rel
      .split('\\')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '.');

    // Reject path traversal escaping outside remoteBasePath
    if (segments.some((s) => s === '..')) {
      return null;
    }

    const base = m.remoteBasePath.replace(/\/+$/, '') || '/';
    const remotePath =
      segments.length === 0
        ? base
        : base === '/'
          ? `/${segments.join('/')}`
          : `${base}/${segments.join('/')}`;

    return {
      sshAlias: m.sshAlias,
      remotePath,
      shellWrapper: m.shellWrapper === 'direct' ? 'direct' : 'sh',
    };
  }

  return null;
}

function parseGitLogText(stdout: string): WorkspaceActivitySnapshot['commits'] {
  const commits: WorkspaceActivitySnapshot['commits'] = [];
  const blocks = stdout
    .split('<<<COMMIT>>>')
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const header = lines[0];
    if (!header) continue;
    const parts = header.split('|');
    const hash = (parts[0] ?? '').slice(0, 8);
    const date = parts[1] ?? '';
    const subject = parts.slice(2).join('|').trim();
    const statLine = lines.slice(1).find((l) => /file[s]? changed/i.test(l));
    if (!hash || !subject) continue;
    commits.push({
      hash,
      date,
      subject,
      ...(statLine ? { statSummary: statLine } : {}),
    });
    if (commits.length >= MAX_COMMITS) break;
  }

  return commits;
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<{ value: T; timedOut: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ value: fallback, timedOut: true });
    }, timeoutMs);
    timer.unref?.();

    promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ value, timedOut: false });
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ value: fallback, timedOut: false });
      });
  });
}

async function scanLocalModifiedFiles(
  rootDir: string,
  startMs: number,
  endMs: number,
  budgetMs: number = LOCAL_SCAN_BUDGET_MS,
): Promise<{ files: string[]; timedOut: boolean }> {
  const found: Array<{ rel: string; mtimeMs: number }> = [];
  let visited = 0;
  let timedOut = false;
  const maxEntries = 2500;
  const deadline = Date.now() + budgetMs;

  // Iterative BFS queue using async fs/promises so Electron main process UI never blocks
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (queue.length > 0 && visited < maxEntries) {
    if (Date.now() >= deadline) {
      timedOut = true;
      break;
    }

    const current = queue.shift()!;
    if (current.depth > MAX_SCAN_DEPTH) continue;

    const remainingMs = Math.max(100, deadline - Date.now());
    const dirRes = await withTimeout(
      fs.readdir(current.dir, { withFileTypes: true }),
      remainingMs,
      null,
    );
    if (dirRes.timedOut) {
      timedOut = true;
      break;
    }
    const entries = dirRes.value;
    if (!entries) continue;

    const filesToStat: string[] = [];
    for (const entry of entries) {
      if (visited >= maxEntries) break;
      visited += 1;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;

      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth + 1 <= MAX_SCAN_DEPTH) {
          queue.push({ dir: full, depth: current.depth + 1 });
        }
      } else if (entry.isFile()) {
        filesToStat.push(full);
      }
    }

    // Stat files in small async batches so libuv threadpool stays responsive
    for (let i = 0; i < filesToStat.length; i += LOCAL_STAT_CONCURRENCY) {
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      const batch = filesToStat.slice(i, i + LOCAL_STAT_CONCURRENCY);
      const batchRemaining = Math.max(100, deadline - Date.now());
      const batchRes = await withTimeout(
        Promise.all(
          batch.map(async (full) => {
            try {
              const st = await fs.stat(full);
              return { full, mtimeMs: st.mtimeMs };
            } catch {
              return null;
            }
          }),
        ),
        batchRemaining,
        null,
      );
      if (batchRes.timedOut) {
        timedOut = true;
        break;
      }
      if (batchRes.value) {
        for (const item of batchRes.value) {
          if (item && item.mtimeMs >= startMs && item.mtimeMs <= endMs) {
            found.push({
              rel: path.relative(rootDir, item.full).replace(/\\/g, '/'),
              mtimeMs: item.mtimeMs,
            });
          }
        }
      }
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    files: found.slice(0, MAX_MODIFIED_FILES).map((f) => f.rel),
    timedOut,
  };
}

async function collectLocalWorkspaceInner(
  workspacePath: string,
  startDate: string,
  endDate: string,
  options: { includeGitLogs: boolean; includeFileChanges: boolean },
): Promise<WorkspaceActivitySnapshot> {
  const resolved = path.resolve(workspacePath);
  const accessCheck = await withTimeout(
    fs.access(resolved).then(() => true),
    LOCAL_ACCESS_TIMEOUT_MS,
    false,
  );
  if (accessCheck.timedOut) {
    return {
      workspacePath,
      accessMode: 'local',
      isGitRepo: false,
      commits: [],
      uncommittedFiles: [],
      modifiedFiles: [],
      warning:
        '目录访问超时已跳过（若为 SSHFS/网络挂载盘，建议在系统设置中配置 SSH 远端映射）',
    };
  }
  if (!accessCheck.value) {
    return {
      workspacePath,
      accessMode: 'local',
      isGitRepo: false,
      commits: [],
      uncommittedFiles: [],
      modifiedFiles: [],
      warning: '本地工作目录不存在',
    };
  }

  const sinceIso = `${startDate} 00:00:00`;
  const untilIso = `${endDate} 23:59:59`;
  const startMs = new Date(`${startDate}T00:00:00`).getTime();
  const endMs = new Date(`${endDate}T23:59:59.999`).getTime();

  let isGitRepo = false;
  let commits: WorkspaceActivitySnapshot['commits'] = [];
  let uncommittedFiles: string[] = [];

  if (options.includeGitLogs) {
    try {
      await execFileAsync('git', ['-C', resolved, 'rev-parse', '--is-inside-work-tree'], {
        timeout: 3000,
        windowsHide: true,
      });
      isGitRepo = true;

      const [logRes, statusRes] = await Promise.all([
        execFileAsync(
          'git',
          [
            '-C',
            resolved,
            'log',
            `--since=${sinceIso}`,
            `--until=${untilIso}`,
            '--date=format:%Y-%m-%d %H:%M',
            '--pretty=format:<<<COMMIT>>>%h|%ad|%s',
            '--shortstat',
            `-n`,
            String(MAX_COMMITS),
          ],
          { timeout: 4000, windowsHide: true, maxBuffer: 1024 * 1024 },
        ).catch(() => ({ stdout: '' })),
        execFileAsync('git', ['-C', resolved, 'status', '--short'], {
          timeout: 3000,
          windowsHide: true,
          maxBuffer: 512 * 1024,
        }).catch(() => ({ stdout: '' })),
      ]);

      commits = parseGitLogText(logRes.stdout);
      uncommittedFiles = statusRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .slice(0, 30);
    } catch {
      isGitRepo = false;
    }
  }

  let modifiedFiles: string[] = [];
  let scanTimedOut = false;
  if (options.includeFileChanges) {
    const scan = await scanLocalModifiedFiles(resolved, startMs, endMs);
    modifiedFiles = scan.files;
    scanTimedOut = scan.timedOut;
  }

  return {
    workspacePath,
    accessMode: 'local',
    isGitRepo,
    commits,
    uncommittedFiles,
    modifiedFiles,
    ...(scanTimedOut
      ? {
          warning:
            '目录文件扫描达到超时上限，仅采集部分改动（若为网络/SSHFS 盘建议在设置中配置 SSH 远端映射）',
        }
      : {}),
  };
}

async function collectLocalWorkspace(
  workspacePath: string,
  startDate: string,
  endDate: string,
  options: { includeGitLogs: boolean; includeFileChanges: boolean },
): Promise<WorkspaceActivitySnapshot> {
  const fallback: WorkspaceActivitySnapshot = {
    workspacePath,
    accessMode: 'local',
    isGitRepo: false,
    commits: [],
    uncommittedFiles: [],
    modifiedFiles: [],
    warning:
      '目录采集超时已跳过（若为网络/SSHFS 挂载盘，建议在系统设置中配置 SSH 远端映射）',
  };
  const res = await withTimeout(
    collectLocalWorkspaceInner(workspacePath, startDate, endDate, options),
    LOCAL_WORKSPACE_TIMEOUT_MS,
    fallback,
  );
  return res.value;
}

/**
 * Builds a single read-only POSIX shell command executed over SSH directly on the
 * remote server's native filesystem (fast, zero SSHFS slowness or lockups).
 */
export function buildRemoteCollectScript(
  remotePath: string,
  startDate: string,
  endDate: string,
  options: { includeGitLogs: boolean; includeFileChanges: boolean },
): string {
  const qPath = shellSingleQuote(remotePath);
  const qSince = shellSingleQuote(`${startDate} 00:00:00`);
  const qUntil = shellSingleQuote(`${endDate} 23:59:59`);
  const nextDay = (() => {
    const d = new Date(`${endDate}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day} 00:00:00`;
  })();
  const qNextDay = shellSingleQuote(nextDay);

  const pruneExpr = Array.from(IGNORED_DIRS)
    .map((d) => `-name ${shellSingleQuote(d)}`)
    .join(' -o ');

  const parts: string[] = [
    `if [ ! -d ${qPath} ]; then echo "===NO_DIR==="; exit 0; fi`,
    `cd ${qPath} || exit 0`,
  ];

  if (options.includeGitLogs) {
    parts.push(
      `if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then`,
      `echo "===GIT_YES==="`,
      `git log --since=${qSince} --until=${qUntil} --date=format:'%Y-%m-%d %H:%M' --pretty=format:'<<<COMMIT>>>%h|%ad|%s' --shortstat -n ${MAX_COMMITS} 2>/dev/null`,
      `echo ""`,
      `echo "===GIT_STATUS==="`,
      `git status --short -uno 2>/dev/null | head -n 30`,
      `else echo "===GIT_NO==="; fi`,
    );
  } else {
    parts.push(`echo "===GIT_NO==="`);
  }

  if (options.includeFileChanges) {
    parts.push(
      `echo "===MOD_FILES==="`,
      `find . -maxdepth ${MAX_SCAN_DEPTH} \\( ${pruneExpr} \\) -prune -o -type f -newermt ${qSince} ! -newermt ${qNextDay} -print 2>/dev/null | head -n ${MAX_MODIFIED_FILES}`,
    );
  }

  return parts.join('; ');
}

function parseRemoteScriptOutput(
  stdout: string,
  workspacePath: string,
  target: ResolvedSshTarget,
): WorkspaceActivitySnapshot {
  if (stdout.includes('===NO_DIR===')) {
    return {
      workspacePath,
      accessMode: 'ssh_remote',
      sshAlias: target.sshAlias,
      remotePath: target.remotePath,
      isGitRepo: false,
      commits: [],
      uncommittedFiles: [],
      modifiedFiles: [],
      warning: `远端 ${target.sshAlias} 上未找到目录 ${target.remotePath}`,
    };
  }

  const isGitRepo = stdout.includes('===GIT_YES===');
  let gitLogSection = '';
  let gitStatusSection = '';
  let modFilesSection = '';

  const afterGit = stdout.split('===GIT_YES===')[1] ?? '';
  if (isGitRepo) {
    const [logPart, restAfterStatus] = afterGit.split('===GIT_STATUS===');
    gitLogSection = logPart ?? '';
    if (restAfterStatus !== undefined) {
      const [statusPart, modPart] = restAfterStatus.split('===MOD_FILES===');
      gitStatusSection = statusPart ?? '';
      modFilesSection = modPart ?? '';
    }
  } else {
    modFilesSection = stdout.split('===MOD_FILES===')[1] ?? '';
  }

  const commits = parseGitLogText(gitLogSection);
  const uncommittedFiles = gitStatusSection
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 30);
  const modifiedFiles = modFilesSection
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^\.\//, ''))
    .filter((l) => l.length > 0)
    .slice(0, MAX_MODIFIED_FILES);

  return {
    workspacePath,
    accessMode: 'ssh_remote',
    sshAlias: target.sshAlias,
    remotePath: target.remotePath,
    isGitRepo,
    commits,
    uncommittedFiles,
    modifiedFiles,
  };
}

async function collectSshRemoteWorkspace(
  workspacePath: string,
  target: ResolvedSshTarget,
  startDate: string,
  endDate: string,
  options: { includeGitLogs: boolean; includeFileChanges: boolean },
): Promise<WorkspaceActivitySnapshot> {
  const innerScript = buildRemoteCollectScript(
    target.remotePath,
    startDate,
    endDate,
    options,
  );
  // Wrap in `sh -c '...'` so non-POSIX login shells (e.g. fish/csh) execute POSIX syntax reliably
  const remoteCmd =
    target.shellWrapper === 'direct'
      ? innerScript
      : `sh -c ${shellSingleQuote(innerScript)}`;

  try {
    const { stdout } = await execFileAsync(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=5',
        '-o',
        'StrictHostKeyChecking=accept-new',
        target.sshAlias,
        remoteCmd,
      ],
      {
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
    );

    return parseRemoteScriptOutput(stdout, workspacePath, target);
  } catch {
    return {
      workspacePath,
      accessMode: 'ssh_remote',
      sshAlias: target.sshAlias,
      remotePath: target.remotePath,
      isGitRepo: false,
      commits: [],
      uncommittedFiles: [],
      modifiedFiles: [],
      warning: `SSH 主机 ${target.sshAlias} 当前不可达或超时，已跳过远端目录采集`,
    };
  }
}

export async function collectWorkspaceActivities(
  workspacePaths: string[],
  startDate: string,
  endDate: string,
  options: {
    includeGitLogs: boolean;
    includeFileChanges: boolean;
    sshMountMappings: SshMountMapping[];
  },
): Promise<WorkspaceActivitySnapshot[]> {
  if (!options.includeGitLogs && !options.includeFileChanges) {
    return [];
  }

  // Deduplicate case-insensitively on Windows
  const seen = new Set<string>();
  const uniquePaths: string[] = [];
  for (const raw of workspacePaths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePaths.push(trimmed);
  }

  const limited = uniquePaths.slice(0, 12);
  const results: WorkspaceActivitySnapshot[] = new Array(limited.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < limited.length) {
      const idx = cursor;
      cursor += 1;
      const wp = limited[idx]!;
      const sshTarget = translateToSshMount(wp, options.sshMountMappings);
      results[idx] = sshTarget
        ? await collectSshRemoteWorkspace(wp, sshTarget, startDate, endDate, options)
        : await collectLocalWorkspace(wp, startDate, endDate, options);
    }
  };

  const workerCount = Math.min(MAX_PARALLEL_WORKSPACES, limited.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}

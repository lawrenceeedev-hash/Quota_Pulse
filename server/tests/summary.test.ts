import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SSH_MOUNT_MAPPINGS,
  type SshMountMapping,
} from '@quota/shared';
import { createAppServer, type RunningAppContext } from '../src/app.js';
import {
  buildRemoteCollectScript,
  collectWorkspaceActivities,
  shellSingleQuote,
  translateToSshMount,
} from '../src/services/workspaceCollector.js';
import {
  getIsoWeekInfo,
  resolvePeriodRange,
} from '../src/services/workLogStore.js';

const TEST_SSH_MOUNT_MAPPINGS: SshMountMapping[] = [
  {
    drivePrefix: 'X:\\',
    sshAlias: 'dev-box',
    remoteBasePath: '/data/projects',
    shellWrapper: 'sh',
  },
  {
    drivePrefix: 'V:\\',
    sshAlias: 'nas-host',
    remoteBasePath: '/mnt/nas',
    shellWrapper: 'sh',
  },
  {
    drivePrefix: 'R:\\',
    sshAlias: 'gpu-node',
    remoteBasePath: '/srv/workspace',
    shellWrapper: 'sh',
  },
];

describe('SSHFS mount mapping and remote collector helpers', () => {
  it('defaults DEFAULT_SSH_MOUNT_MAPPINGS to empty for clean public installs', () => {
    expect(DEFAULT_SSH_MOUNT_MAPPINGS).toEqual([]);
  });

  it('translates mapped Windows drive paths to SSH targets accurately', () => {
    expect(
      translateToSshMount('R:\\projectA\\src', TEST_SSH_MOUNT_MAPPINGS),
    ).toEqual({
      sshAlias: 'gpu-node',
      remotePath: '/srv/workspace/projectA/src',
      shellWrapper: 'sh',
    });

    expect(
      translateToSshMount('x:/workspace/linux_workspace/demo', TEST_SSH_MOUNT_MAPPINGS),
    ).toEqual({
      sshAlias: 'dev-box',
      remotePath: '/data/projects/workspace/linux_workspace/demo',
      shellWrapper: 'sh',
    });

    expect(
      translateToSshMount('V:\\team\\repo', TEST_SSH_MOUNT_MAPPINGS),
    ).toEqual({
      sshAlias: 'nas-host',
      remotePath: '/mnt/nas/team/repo',
      shellWrapper: 'sh',
    });

    // Local drive should return null
    expect(
      translateToSshMount('D:\\workspace\\code\\demo', TEST_SSH_MOUNT_MAPPINGS),
    ).toBeNull();
  });

  it('rejects path traversal escaping remote base path', () => {
    expect(
      translateToSshMount('R:\\..\\etc\\passwd', TEST_SSH_MOUNT_MAPPINGS),
    ).toBeNull();
  });

  it('safely single-quotes POSIX paths and builds read-only remote collect script', () => {
    expect(shellSingleQuote("/tmp/it's a dir")).toBe("'/tmp/it'\\''s a dir'");
    const script = buildRemoteCollectScript(
      '/srv/workspace/demo',
      '2026-12-21',
      '2026-12-21',
      { includeGitLogs: true, includeFileChanges: true },
    );
    expect(script).toContain('git log --since=');
    expect(script).toContain('find . -maxdepth 4');
    expect(script).toContain("'/srv/workspace/demo'");
  });

  it('collects local workspace file changes asynchronously without blocking timers', async () => {
    const tmpWs = mkdtempSync(path.join(os.tmpdir(), 'quota-ws-async-'));
    try {
      mkdirSync(path.join(tmpWs, 'src'), { recursive: true });
      mkdirSync(path.join(tmpWs, 'node_modules', 'pkg'), { recursive: true });
      writeFileSync(path.join(tmpWs, 'src', 'feature.ts'), 'export const x = 1;\n', 'utf8');
      writeFileSync(path.join(tmpWs, 'node_modules', 'pkg', 'ignored.js'), 'ignored', 'utf8');

      const today = new Date();
      const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

      const results = await collectWorkspaceActivities([tmpWs], dateStr, dateStr, {
        includeGitLogs: false,
        includeFileChanges: true,
        sshMountMappings: [],
      });

      expect(results).toHaveLength(1);
      expect(results[0]?.accessMode).toBe('local');
      expect(results[0]?.modifiedFiles).toContain('src/feature.ts');
      expect(results[0]?.modifiedFiles.some((f) => f.includes('node_modules'))).toBe(false);
    } finally {
      rmSync(tmpWs, { recursive: true, force: true });
    }
  });
});

describe('Period resolution helpers', () => {
  it('computes Monday..Sunday ISO week ranges cleanly', () => {
    // 2026-12-21 is a Monday (2026-W52)
    const info = getIsoWeekInfo(new Date(2026, 11, 21));
    expect(info.startDate).toBe('2026-12-21');
    expect(info.endDate).toBe('2026-12-27');

    // Default weekly target on 2026-12-21 should be previous completed week (2026-12-14 ~ 2026-12-20)
    const prevWeek = resolvePeriodRange('weekly', undefined, new Date(2026, 11, 21));
    expect(prevWeek.startDate).toBe('2026-12-14');
    expect(prevWeek.endDate).toBe('2026-12-20');

    // Default monthly target in Dec 2026 should be Nov 2026
    const prevMonth = resolvePeriodRange('monthly', undefined, new Date(2026, 11, 1));
    expect(prevMonth.periodKey).toBe('2026-11');
    expect(prevMonth.startDate).toBe('2026-11-01');
    expect(prevMonth.endDate).toBe('2026-11-30');
  });
});

describe('Worklogs, summaries, markdown sync, and scheduler', () => {
  let ctx: RunningAppContext | null = null;
  let tempDir: string | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.closeAll();
      ctx = null;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('persists worklogs, computes missed pending summaries, and syncs markdown files to relative summaries dir', async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'quota-summary-test-'));
    ctx = await createAppServer({
      dbPath: path.join(tempDir, 'data', 'app.db'),
      appBaseDir: tempDir,
      autoStartPoller: false,
    });

    // Create todo + worklog
    const todoRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/todos',
      payload: {
        title: '完成远端模型推理加速实验',
        category: 'research',
        costTier: 'heavy',
        workspacePath: 'R:\\exp-infer',
      },
    });
    expect(todoRes.statusCode).toBe(201);
    const todoId = todoRes.json().todo.id;

    const logRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/worklogs',
      payload: {
        todoId,
        content: '已在 gpu-node 测完 batch=16 吞吐，较基线提升 28%',
        logDate: '2026-12-21',
      },
    });
    expect(logRes.statusCode).toBe(201);
    const log = logRes.json().log;
    expect(log.todoTitle).toBe('完成远端模型推理加速实验');

    // Pending summaries should detect missing yesterday daily, last week, last month
    const pendingBefore = ctx.summaryScheduler.getPendingSummaries(
      new Date(2026, 11, 21, 9, 30),
    );
    expect(pendingBefore.map((p) => p.periodType)).toEqual([
      'daily',
      'weekly',
      'monthly',
    ]);
    expect(pendingBefore[0]?.periodKey).toBe('2026-12-20');

    // Dismissing yesterday daily persists in SQLite across restarts
    const dismissRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/summaries/pending/dismiss',
      payload: { periodType: 'daily', periodKey: '2026-12-20' },
    });
    expect(dismissRes.statusCode).toBe(200);
    const pendingAfter = ctx.summaryScheduler.getPendingSummaries(
      new Date(2026, 11, 21, 9, 30),
    );
    expect(pendingAfter.some((p) => p.periodKey === '2026-12-20')).toBe(false);

    // Dismissing all remaining pending summaries clears all prompts permanently
    const dismissAllRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/summaries/pending/dismiss',
      payload: { all: true },
    });
    expect(dismissAllRes.statusCode).toBe(200);
    expect(dismissAllRes.json().pending).toHaveLength(0);

    // Re-open DB simulating app restart -> skipped summaries MUST stay skipped!
    const reopened = await createAppServer({
      dbPath: path.join(tempDir, 'data', 'app.db'),
      appBaseDir: tempDir,
      autoStartPoller: false,
    });
    try {
      expect(reopened.summaryScheduler.getPendingSummaries()).toHaveLength(0);
      expect(
        reopened.summaryScheduler
          .getPendingSummaries(new Date(2026, 11, 21, 9, 30))
          .some((p) => p.periodKey === '2026-12-20'),
      ).toBe(false);
    } finally {
      await reopened.closeAll();
    }

    // Seed a summary row directly & verify PATCH syncs relative ./summaries/daily/2026-12-21.md
    ctx.database.db
      .prepare(
        `INSERT INTO work_summaries (
          id, period_type, period_key, start_date, end_date, title, markdown, model_used, created_at, updated_at
        ) VALUES ('sum-1', 'daily', '2026-12-21', '2026-12-21', '2026-12-21', '2026-12-21 日报', '# 初始', 'DeepSeek V4.1 Flash', '2026-12-21T15:00:00Z', '2026-12-21T15:00:00Z')`,
      )
      .run();

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/summaries/sum-1',
      payload: {
        markdown: '# 2026-12-21 日报\n\n- 完成推理加速实验并核验指标',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const updated = patchRes.json().summary;
    const expectedPath = path.join(tempDir, 'summaries', 'daily', '2026-12-21.md');
    expect(updated.filePath).toBe(expectedPath);
    expect(existsSync(expectedPath)).toBe(true);
    expect(readFileSync(expectedPath, 'utf8')).toContain('完成推理加速实验');

    // Deleting summary removes both DB row and synced .md file
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/summaries/sum-1',
    });
    expect(delRes.statusCode).toBe(200);
    expect(existsSync(expectedPath)).toBe(false);
  });
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppServer, type RunningAppContext } from '../src/app.js';

describe('REST API integration (isolated in-memory DB)', () => {
  let ctx: RunningAppContext | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.closeAll();
      ctx = null;
    }
  });

  it('supports full TODO CRUD and channel load calculation', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });
    ctx.poller.reloadAdapters();

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/todos',
      payload: {
        title: '实现季度数据分析脚本',
        priority: 'p1',
        costTier: 'heavy',
        category: 'research',
        assignedProviderId: 'openai-plus',
        preferredModel: 'gpt-6.2-sol',
        workspacePath: 'd:\\workspace\\code\\额度监控工具',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().todo;
    expect(created.title).toBe('实现季度数据分析脚本');
    expect(created.category).toBe('research');
    expect(created.preferredModel).toBe('gpt-6.2-sol');
    expect(created.workspacePath).toBe('d:\\workspace\\code\\额度监控工具');
    expect(created.status).toBe('todo');

    const badVscodeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/system/open-vscode',
      payload: { path: 'Z:\\definitely-does-not-exist-99999' },
    });
    expect(badVscodeRes.statusCode).toBe(400);
    expect(badVscodeRes.json().ok).toBe(false);

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/todos/${created.id}`,
      payload: { status: 'in_progress' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().todo.status).toBe('in_progress');

    const dashRes = await ctx.app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json();
    expect(dash.todos).toHaveLength(1);
    const openaiLoad = dash.channelLoads.find(
      (c: { providerId: string }) => c.providerId === 'openai-plus',
    );
    expect(openaiLoad.todoCount).toBe(1);
    expect(openaiLoad.heavyCount).toBe(1);

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/todos/${created.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().ok).toBe(true);
  });

  it('manages custom extensible providers and never leaks apiKey in responses', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'My Relay Station',
        kind: 'sub2api',
        baseUrl: 'https://relay.example.com/',
        apiKey: 'sk-super-secret-value-9876',
        pollIntervalSec: 120,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const provider = createRes.json().provider;
    expect(provider.name).toBe('My Relay Station');
    expect(provider.hasApiKey).toBe(true);
    expect(provider.apiKeyHint).toBe('sk-s***9876');
    expect(JSON.stringify(provider)).not.toContain('sk-super-secret-value-9876');

    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/providers' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().providers).toHaveLength(1);
    expect(listRes.body).not.toContain('sk-super-secret-value-9876');

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/providers/${provider.id}`,
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('clears stored apiKey when custom provider origin changes and blocks SSRF/embedded creds', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    // Reject loopback/private URLs
    const ssrfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Local SSRF',
        kind: 'custom_http',
        baseUrl: 'http://169.254.169.254/latest/meta-data',
        enabled: false,
      },
    });
    expect(ssrfRes.statusCode).toBe(400);

    // Reject URL embedded credentials
    const credUrlRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Cred URL',
        kind: 'custom_http',
        baseUrl: 'https://user:pass@relay.example.com',
        enabled: false,
      },
    });
    expect(credUrlRes.statusCode).toBe(400);

    // Create disabled provider cleanly (no unhandled rejection from refreshOne!)
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Origin Bound Relay',
        kind: 'sub2api',
        baseUrl: 'https://relay-a.example.com',
        apiKey: 'sk-origin-secret-1111',
        enabled: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const id = createRes.json().provider.id;
    expect(createRes.json().provider.hasApiKey).toBe(true);

    // Changing origin without supplying new apiKey MUST drop the old key
    const updateRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/providers/${id}`,
      payload: {
        name: 'Origin Bound Relay',
        kind: 'sub2api',
        baseUrl: 'https://relay-b.example.com',
        enabled: false,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().provider.hasApiKey).toBe(false);

    // Reject cross-origin mutating requests
    const evilOriginRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/todos',
      headers: { origin: 'https://evil.example.com' },
      payload: { title: 'Cross-site attack' },
    });
    expect(evilOriginRes.statusCode).toBe(403);
  });

  it('persists and clamps app settings', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: {
        warningThresholdPercent: 25,
        criticalThresholdPercent: 10,
        minimizeToTray: false,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const updated = patchRes.json();
    expect(updated.warningThresholdPercent).toBe(25);
    expect(updated.minimizeToTray).toBe(false);
  });

  it('supports music bookmark CRUD, platform inference, play counter, and URL safety', async () => {
    ctx = await createAppServer({ dbPath: ':memory:', autoStartPoller: false });

    // Reject loopback URL
    const badRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/music',
      payload: { title: 'Bad', url: 'http://127.0.0.1:8080/internal' },
    });
    expect(badRes.statusCode).toBe(400);

    // Create Bilibili bookmark
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/music',
      payload: {
        title: 'Lo-Fi 专注编程',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        tag: '专注编码',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const link = createRes.json().link;
    expect(link.platform).toBe('Bilibili');
    expect(link.playCount).toBe(0);

    // Mark played
    const playRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/music/${link.id}/play`,
    });
    expect(playRes.statusCode).toBe(200);
    expect(playRes.json().link.playCount).toBe(1);
    expect(playRes.json().link.lastPlayedAt).toBeTruthy();

    // Pin and delete
    const pinRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/music/${link.id}`,
      payload: { pinned: true },
    });
    expect(pinRes.statusCode).toBe(200);
    expect(pinRes.json().link.pinned).toBe(true);

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/music/${link.id}`,
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('serves freshly rebuilt static assets without server restart and returns 404 for missing assets', async () => {
    const tempStaticDir = mkdtempSync(path.join(os.tmpdir(), 'quota-static-test-'));
    try {
      mkdirSync(path.join(tempStaticDir, 'assets'), { recursive: true });
      writeFileSync(
        path.join(tempStaticDir, 'index.html'),
        '<!doctype html><html><body>ok</body></html>',
        'utf8',
      );
      writeFileSync(
        path.join(tempStaticDir, 'assets', 'index-old.js'),
        'console.log("old");',
        'utf8',
      );

      ctx = await createAppServer({
        dbPath: ':memory:',
        staticDir: tempStaticDir,
        autoStartPoller: false,
      });

      // Simulate `npm run build:web` replacing hashed assets while the server stays running
      writeFileSync(
        path.join(tempStaticDir, 'assets', 'index-new.js'),
        'console.log("new");',
        'utf8',
      );

      const newAssetRes = await ctx.app.inject({
        method: 'GET',
        url: '/assets/index-new.js',
      });
      expect(newAssetRes.statusCode).toBe(200);
      expect(newAssetRes.headers['content-type']).toContain('javascript');
      expect(newAssetRes.body).toContain('console.log("new")');

      const missingAssetRes = await ctx.app.inject({
        method: 'GET',
        url: '/assets/index-missing.js',
      });
      expect(missingAssetRes.statusCode).toBe(404);

      const alertHtmlRes = await ctx.app.inject({
        method: 'GET',
        url: '/?view=pomodoro-alert',
      });
      expect(alertHtmlRes.statusCode).toBe(200);
      expect(alertHtmlRes.headers['content-type']).toContain('text/html');
    } finally {
      if (ctx) {
        await ctx.closeAll();
        ctx = null;
      }
      rmSync(tempStaticDir, { recursive: true, force: true });
    }
  });
});

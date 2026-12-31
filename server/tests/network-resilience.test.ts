import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { adapterFetch, setAdapterFetch } from '../src/adapters/httpClient.js';
import { AppDatabase } from '../src/db/database.js';
import { QuotaPoller } from '../src/services/poller.js';
import { ProviderStore } from '../src/services/providerStore.js';

describe('HTTP proxy resilience and poller degraded recovery', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    setAdapterFetch(null);
    delete process.env['HTTP_PROXY'];
    delete process.env['HTTPS_PROXY'];
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it('retries transient socket hang up through HTTP proxy and closes sockets cleanly', async () => {
    let attempts = 0;
    const seenConnections: Array<string | undefined> = [];

    const proxyServer = http.createServer((req, res) => {
      attempts += 1;
      seenConnections.push(req.headers.connection);
      if (attempts === 1) {
        // Simulate stale/dropped proxy tunnel on first attempt
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, attempts }));
    });

    await new Promise<void>((resolve) => {
      proxyServer.listen(0, '127.0.0.1', () => resolve());
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          proxyServer.close(() => resolve());
        }),
    );

    const addr = proxyServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind test proxy server');
    }

    process.env['HTTP_PROXY'] = `http://127.0.0.1:${addr.port}`;

    const response = await adapterFetch('http://example.invalid/v1/usage', {
      method: 'GET',
      headers: { Accept: 'application/json', Connection: 'keep-alive' },
    });

    expect(response.ok).toBe(true);
    expect(attempts).toBe(2);
    expect(seenConnections).toEqual(['close', 'close']);
    expect(await response.json()).toEqual({ ok: true, attempts: 2 });
  });

  it('preserves cached windows across consecutive degraded errors and schedules fast retry', async () => {
    const db = new AppDatabase(':memory:');
    cleanups.push(() => db.close());

    const providerStore = new ProviderStore(db);
    providerStore.updateSettings({ syncFromCcSwitch: false });
    const custom = providerStore.create({
      name: 'TestRelay',
      kind: 'sub2api',
      baseUrl: 'https://relay.example.invalid',
      apiKey: 'sk-test-key',
      pollIntervalSec: 180,
    });

    let callCount = 0;
    setAdapterFetch(async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          async text() {
            return '';
          },
          async json() {
            return {
              isValid: true,
              unit: 'USD',
              remaining: 42.5,
              subscription: {
                weekly_limit_usd: 100,
                weekly_usage_usd: 57.5,
                weekly_window_start: new Date().toISOString(),
              },
            };
          },
        };
      }
      throw new Error('socket hang up');
    });

    const poller = new QuotaPoller(db, providerStore);
    cleanups.push(() => poller.stop());
    poller.reloadAdapters();

    const first = await poller.refreshOne(custom.id);
    expect(first.status).toBe('ok');
    expect(first.windows.length).toBeGreaterThan(0);

    const second = await poller.refreshOne(custom.id);
    expect(second.status).toBe('degraded');
    expect(second.stale).toBe(true);
    expect(second.windows.length).toBeGreaterThan(0);

    // Consecutive failure must NOT wipe previously cached windows
    const third = await poller.refreshOne(custom.id);
    expect(third.status).toBe('degraded');
    expect(third.stale).toBe(true);
    expect(third.windows.length).toBeGreaterThan(0);
    expect(third.windows[0]?.remainingAmount).toBe(42.5);
  });
});

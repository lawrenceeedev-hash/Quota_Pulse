import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap against unbounded responses

export interface AdapterFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface AdapterFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type AdapterFetchFn = (
  url: string,
  init?: AdapterFetchInit,
) => Promise<AdapterFetchResponse>;

let customFetchImpl: AdapterFetchFn | null = null;

/**
 * Allows host runtimes (e.g. Electron main process via `net.fetch`) to inject
 * a native network stack that automatically honors OS proxies and certificates.
 */
export function setAdapterFetch(fn: AdapterFetchFn | null): void {
  customFetchImpl = fn;
}

let cachedWinProxy: { value: string | null; expiresAt: number } | null = null;

async function detectWindowsSystemProxy(): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  if (cachedWinProxy && cachedWinProxy.expiresAt > now) {
    return cachedWinProxy.value;
  }

  try {
    const keyPath =
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const [enableRes, serverRes] = await Promise.all([
      execFileAsync('reg', ['query', keyPath, '/v', 'ProxyEnable'], {
        timeout: 2000,
        windowsHide: true,
      }),
      execFileAsync('reg', ['query', keyPath, '/v', 'ProxyServer'], {
        timeout: 2000,
        windowsHide: true,
      }),
    ]);

    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enableRes.stdout);
    if (!enabled) {
      cachedWinProxy = { value: null, expiresAt: now + 30_000 };
      return null;
    }

    const match = serverRes.stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    const raw = match?.[1]?.trim();
    if (!raw) {
      cachedWinProxy = { value: null, expiresAt: now + 30_000 };
      return null;
    }

    let chosen = raw;
    if (raw.includes('=')) {
      const pairs = raw.split(';').map((s) => s.trim());
      const httpsPair = pairs.find((p) => p.toLowerCase().startsWith('https='));
      const httpPair = pairs.find((p) => p.toLowerCase().startsWith('http='));
      chosen = (httpsPair ?? httpPair ?? pairs[0] ?? '').replace(/^[^=]+=/, '');
    }

    if (!chosen) {
      cachedWinProxy = { value: null, expiresAt: now + 30_000 };
      return null;
    }

    const normalized = /^https?:\/\//i.test(chosen)
      ? chosen
      : `http://${chosen}`;
    cachedWinProxy = { value: normalized, expiresAt: now + 30_000 };
    return normalized;
  } catch {
    cachedWinProxy = { value: null, expiresAt: now + 30_000 };
    return null;
  }
}

async function resolveProxyUrl(target: URL): Promise<URL | null> {
  const host = target.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return null;
  }

  const envProxy =
    (target.protocol === 'https:'
      ? process.env['HTTPS_PROXY'] ?? process.env['https_proxy']
      : process.env['HTTP_PROXY'] ?? process.env['http_proxy']) ??
    process.env['ALL_PROXY'] ??
    process.env['all_proxy'];

  const raw = envProxy?.trim() || (await detectWindowsSystemProxy());
  if (!raw) return null;

  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function fetchViaHttpProxy(
  target: URL,
  proxy: URL,
  init?: AdapterFetchInit,
): Promise<AdapterFetchResponse> {
  return new Promise((resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Request aborted'));
      return;
    }

    const headers: Record<string, string> = { ...(init?.headers ?? {}) };
    const method = init?.method ?? 'GET';
    const bodyBuf =
      init?.body !== undefined ? Buffer.from(init.body, 'utf8') : null;
    if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(bodyBuf.length);
    }
    const isHttpsProxy = proxy.protocol === 'https:';
    const proxyPort = Number(proxy.port) || (isHttpsProxy ? 443 : 80);
    const proxyRequester = isHttpsProxy ? https.request : http.request;

    let settled = false;
    let activeCleanup: (() => void) | null = null;

    const finishResolve = (res: AdapterFetchResponse) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeCleanup?.();
      reject(err);
    };
    const onAbort = () => {
      finishReject(signal?.reason ?? new Error('Request aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const proxyAuth =
      proxy.username || proxy.password
        ? `Basic ${Buffer.from(
            `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
          ).toString('base64')}`
        : undefined;

    const handleIncoming = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        finishReject(new Error(`接口返回重定向 HTTP ${status}，已拦截以防凭证泄漏`));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          res.destroy();
          finishReject(new Error('接口响应体积超过 2MB 上限'));
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        finishResolve({
          ok: status >= 200 && status < 300,
          status,
          async text() {
            return bodyText;
          },
          async json() {
            return JSON.parse(bodyText) as unknown;
          },
        });
      });
      res.on('error', finishReject);
    };

    try {
      if (target.protocol === 'http:') {
        const reqHeaders: Record<string, string> = {
          ...headers,
          Host: target.host,
        };
        if (proxyAuth) reqHeaders['Proxy-Authorization'] = proxyAuth;
        const req = proxyRequester(
          {
            host: proxy.hostname,
            port: proxyPort,
            method,
            path: target.toString(),
            headers: reqHeaders,
          },
          handleIncoming,
        );
        activeCleanup = () => req.destroy();
        req.on('error', finishReject);
        if (bodyBuf) req.write(bodyBuf);
        req.end();
        return;
      }

      // HTTPS target through HTTP(S) CONNECT tunnel
      const targetPort = Number(target.port) || 443;
      const connectHeaders: Record<string, string> = {
        Host: `${target.hostname}:${targetPort}`,
      };
      if (proxyAuth) connectHeaders['Proxy-Authorization'] = proxyAuth;

      const connectReq = proxyRequester({
        host: proxy.hostname,
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:${targetPort}`,
        headers: connectHeaders,
      });
      activeCleanup = () => connectReq.destroy();

      connectReq.on('connect', (connectRes, socket) => {
        activeCleanup = () => socket.destroy();

        if (connectRes.statusCode !== 200) {
          socket.destroy();
          finishReject(
            new Error(`Proxy CONNECT failed with HTTP ${connectRes.statusCode}`),
          );
          return;
        }

        try {
          const tlsSocket = tls.connect({
            socket,
            servername: target.hostname,
          });
          activeCleanup = () => {
            tlsSocket.destroy();
            socket.destroy();
          };

          const httpsReq = https.request(
            {
              hostname: target.hostname,
              port: targetPort,
              path: `${target.pathname}${target.search}`,
              method,
              headers,
              createConnection: () => tlsSocket,
            },
            handleIncoming,
          );

          activeCleanup = () => {
            httpsReq.destroy();
            tlsSocket.destroy();
            socket.destroy();
          };

          httpsReq.on('error', finishReject);
          tlsSocket.on('error', finishReject);
          if (bodyBuf) httpsReq.write(bodyBuf);
          httpsReq.end();
        } catch (err) {
          finishReject(err);
        }
      });

      connectReq.on('error', finishReject);
      connectReq.end();
    } catch (err) {
      finishReject(err);
    }
  });
}

async function wrapStandardFetchResponse(
  res: Response,
): Promise<AdapterFetchResponse> {
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`接口返回重定向 HTTP ${res.status}，已拦截以防凭证泄漏`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: res.status,
      async text() {
        return '';
      },
      async json() {
        throw new Error(`HTTP ${res.status}`);
      },
    };
  }
  const textBody = await res.text();
  if (Buffer.byteLength(textBody, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('接口响应体积超过 2MB 上限');
  }
  return {
    ok: true,
    status: res.status,
    async text() {
      return textBody;
    },
    async json() {
      return JSON.parse(textBody) as unknown;
    },
  };
}

export async function adapterFetch(
  url: string,
  init?: AdapterFetchInit,
): Promise<AdapterFetchResponse> {
  if (customFetchImpl) {
    return customFetchImpl(url, init);
  }

  const target = new URL(url);
  const proxy = await resolveProxyUrl(target);
  if (proxy) {
    return fetchViaHttpProxy(target, proxy, init);
  }

  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.headers,
    body: init?.body,
    signal: init?.signal,
    redirect: 'manual',
  });
  return wrapStandardFetchResponse(res);
}

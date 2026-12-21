import { execFileSync, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface OpenVscodeResult {
  ok: boolean;
  error?: string;
}

function findVscodeExecutable(): string | null {
  const fromEnv = process.env['VSCODE_BIN']?.trim();
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  if (process.platform === 'win32') {
    const candidates = [
      'D:\\software\\VSCode\\Code.exe',
      path.join(
        process.env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData', 'Local'),
        'Programs',
        'Microsoft VS Code',
        'Code.exe',
      ),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
      'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe',
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }

    // Resolve `code.cmd` from PATH and map `bin/code.cmd` -> `Code.exe` to avoid cmd.exe shell invocation
    try {
      const out = execFileSync('where.exe', ['code'], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
      });
      const firstLine = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0);
      if (firstLine) {
        const siblingExe = path.resolve(path.dirname(firstLine), '..', 'Code.exe');
        if (existsSync(siblingExe)) {
          return siblingExe;
        }
        if (firstLine.toLowerCase().endsWith('.exe') && existsSync(firstLine)) {
          return firstLine;
        }
      }
    } catch {
      // fall through
    }
    return null;
  }

  return 'code';
}

export function openDirectoryInVscode(rawDirPath: string): OpenVscodeResult {
  const trimmed = rawDirPath.trim();
  if (!trimmed) {
    return { ok: false, error: '请先填写任务的工作目录' };
  }
  if (/[\0\r\n]/.test(trimmed)) {
    return { ok: false, error: '工作目录路径包含非法字符' };
  }

  const resolved = path.resolve(trimmed);
  if (!existsSync(resolved)) {
    return { ok: false, error: `目录不存在：${resolved}` };
  }

  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    return { ok: false, error: `无法访问目录：${resolved}` };
  }

  if (!stat.isDirectory()) {
    return { ok: false, error: `目标路径不是文件夹：${resolved}` };
  }

  const exe = findVscodeExecutable();
  if (!exe) {
    return {
      ok: false,
      error: '未找到 VS Code 可执行文件，请确认已安装或配置 VSCODE_BIN',
    };
  }

  try {
    const child = spawn(exe, [resolved], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '启动 VS Code 失败',
    };
  }
}

import { randomUUID } from 'node:crypto';
import type {
  CreateMusicLinkInput,
  MusicLink,
  UpdateMusicLinkInput,
} from '@quota/shared';
import type { AppDatabase } from '../db/database.js';

interface MusicLinkRow {
  id: string;
  title: string;
  url: string;
  platform: string;
  tag: string;
  pinned: number;
  play_count: number;
  last_played_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: MusicLinkRow): MusicLink {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    platform: row.platform,
    tag: row.tag,
    pinned: row.pinned === 1,
    playCount: row.play_count,
    lastPlayedAt: row.last_played_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function inferMusicPlatform(urlStr: string): string {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host.includes('bilibili.com') || host.includes('b23.tv')) return 'Bilibili';
    if (host.includes('music.youtube.com')) return 'YouTube Music';
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'YouTube';
    if (host.includes('music.163.com')) return '网易云音乐';
    if (host.includes('y.qq.com')) return 'QQ音乐';
    if (host.includes('soundcloud.com')) return 'SoundCloud';
    if (host.includes('spotify.com')) return 'Spotify';
    if (host.includes('douyin.com')) return '抖音';
    return host.replace(/^www\./, '');
  } catch {
    return '网页';
  }
}

function validateMusicUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new Error('请输入有效的视频或音乐链接');
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('链接格式无效，需要以 http:// 或 https:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 网页链接');
  }
  if (parsed.username || parsed.password) {
    throw new Error('链接中不允许包含用户名或密码');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('169.254.')
  ) {
    throw new Error('不允许收藏本机回环或链路本地地址');
  }
  return parsed.toString();
}

export class MusicStore {
  constructor(private readonly database: AppDatabase) {}

  public list(): MusicLink[] {
    const rows = this.database.db
      .prepare(
        `SELECT * FROM music_links
         ORDER BY pinned DESC, COALESCE(last_played_at, '') DESC, created_at DESC`,
      )
      .all() as unknown as MusicLinkRow[];
    return rows.map(mapRow);
  }

  public getById(id: string): MusicLink | null {
    const row = this.database.db
      .prepare('SELECT * FROM music_links WHERE id = ?')
      .get(id) as unknown as MusicLinkRow | undefined;
    return row ? mapRow(row) : null;
  }

  public create(input: CreateMusicLinkInput): MusicLink {
    const url = validateMusicUrl(input.url);
    const platform = inferMusicPlatform(url);
    const title = input.title?.trim() || `${platform} 收藏`;
    const tag = input.tag?.trim() || '专注编码';
    const pinned = input.pinned ? 1 : 0;
    const now = new Date().toISOString();
    const id = randomUUID();

    this.database.db
      .prepare(
        `INSERT INTO music_links (
          id, title, url, platform, tag, pinned, play_count,
          last_played_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(id, title, url, platform, tag, pinned, now, now);

    return this.getById(id)!;
  }

  public update(id: string, input: UpdateMusicLinkInput): MusicLink | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const url = input.url !== undefined ? validateMusicUrl(input.url) : existing.url;
    const platform = inferMusicPlatform(url);
    const title =
      input.title !== undefined
        ? input.title.trim() || `${platform} 收藏`
        : existing.title;
    const tag = input.tag !== undefined ? input.tag.trim() || '专注编码' : existing.tag;
    const pinned =
      input.pinned !== undefined ? (input.pinned ? 1 : 0) : existing.pinned ? 1 : 0;
    const now = new Date().toISOString();

    this.database.db
      .prepare(
        `UPDATE music_links
         SET title = ?, url = ?, platform = ?, tag = ?, pinned = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(title, url, platform, tag, pinned, now, id);

    return this.getById(id);
  }

  public markPlayed(id: string): MusicLink | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.database.db
      .prepare(
        `UPDATE music_links
         SET play_count = play_count + 1, last_played_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, id);
    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.database.db
      .prepare('DELETE FROM music_links WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }
}

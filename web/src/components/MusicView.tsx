import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Headphones,
  Moon,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Star,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { MusicLink } from '@quota/shared';
import { api } from '../api/client';
import { openExternalUrl } from '../lib/format';
import type { ElectronWebviewElement } from '../types/window';

const PRESET_TAGS = ['专注编码', '写论文', '纯音乐', '白噪音', '提神'] as const;
const WEBVIEW_DARK_STORAGE_KEY = 'quotapulse.musicWebviewDarkMode';

function readStoredWebviewDarkMode(): boolean {
  try {
    const raw = window.localStorage.getItem(WEBVIEW_DARK_STORAGE_KEY);
    if (raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

interface MusicViewProps {
  visible: boolean;
  isElectron: boolean;
  activeLink: MusicLink | null;
  onActiveLinkChange: (link: MusicLink | null) => void;
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

function toBrowserEmbedUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    // YouTube watch / short link -> embed
    if (host.includes('youtube.com') && parsed.searchParams.get('v')) {
      return `https://www.youtube.com/embed/${encodeURIComponent(parsed.searchParams.get('v')!)}?autoplay=1`;
    }
    if (host === 'youtu.be' && parsed.pathname.length > 1) {
      return `https://www.youtube.com/embed/${encodeURIComponent(parsed.pathname.slice(1))}?autoplay=1`;
    }
    // Bilibili BV video -> player embed
    const bvMatch = rawUrl.match(/\b(BV[0-9A-Za-z]{10})\b/);
    if (host.includes('bilibili.com') && bvMatch?.[1]) {
      return `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvMatch[1])}&high_quality=1&danmaku=0`;
    }
    return null;
  } catch {
    return null;
  }
}

export function MusicView({
  visible,
  isElectron,
  activeLink,
  onActiveLinkChange,
  onToast,
}: MusicViewProps) {
  const [links, setLinks] = useState<MusicLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('全部');

  // Add form state
  const [urlInput, setUrlInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [tagInput, setTagInput] = useState<string>('专注编码');
  const [submitting, setSubmitting] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editTag, setEditTag] = useState('');

  // Embedded webview player state (Electron <webview> or Native WebView2 child control)
  const nativePlayer = window.desktopApi?.musicPlayer;
  const isNativeWebView2 = Boolean(nativePlayer);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const nativeHostRef = useRef<HTMLDivElement | null>(null);
  const [muted, setMuted] = useState(false);
  const [hideVisual, setHideVisual] = useState(false);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [webviewDarkMode, setWebviewDarkMode] = useState<boolean>(
    readStoredWebviewDarkMode,
  );

  // Sync persisted webview dark mode preference to desktop host process
  useEffect(() => {
    if (nativePlayer) {
      void nativePlayer.setDarkMode(webviewDarkMode).catch(() => {});
      return;
    }
    if (!isElectron || !window.desktopApi?.setMusicWebviewDarkMode) return;
    void window.desktopApi
      .setMusicWebviewDarkMode(webviewDarkMode)
      .catch(() => {});
  }, [isElectron, nativePlayer, webviewDarkMode]);

  // Native WebView2 child player lifecycle: load on activeLink change, stop on unmount/clear
  useEffect(() => {
    if (!nativePlayer) return;
    if (!activeLink) {
      setPlayerLoading(false);
      void nativePlayer.stop().catch(() => {});
      return;
    }
    setPlayerLoading(true);
    void nativePlayer
      .load(activeLink.url, { darkMode: webviewDarkMode, muted })
      .catch(() => {
        setPlayerLoading(false);
      });
  }, [activeLink?.id, activeLink?.url, nativePlayer]);

  // Subscribe to native WebView2 loading state & clean up on unmount
  useEffect(() => {
    if (!nativePlayer) return;
    const unsub = nativePlayer.onLoadingChanged?.((isLoading) => {
      setPlayerLoading(isLoading);
    });
    return () => {
      unsub?.();
      void nativePlayer.stop().catch(() => {});
    };
  }, [nativePlayer]);

  // Sync native WebView2 visibility & exact bounding box with the right-hand placeholder surface
  const shouldShowNativeSurface = Boolean(
    isNativeWebView2 && activeLink && visible && !hideVisual,
  );

  useEffect(() => {
    if (!nativePlayer) return;
    if (!shouldShowNativeSurface) {
      void nativePlayer.setVisible(false).catch(() => {});
      return;
    }

    let rafId: number | null = null;
    const pushBounds = () => {
      const el = nativeHostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        void nativePlayer.setVisible(false).catch(() => {});
        return;
      }
      void nativePlayer
        .setBounds({
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          dpr: window.devicePixelRatio || 1,
        })
        .catch(() => {});
      void nativePlayer.setVisible(true).catch(() => {});
    };

    const scheduleBounds = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        pushBounds();
      });
    };

    scheduleBounds();
    const el = nativeHostRef.current;
    const ro =
      el && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => scheduleBounds())
        : null;
    if (el && ro) ro.observe(el);
    window.addEventListener('resize', scheduleBounds);
    window.addEventListener('scroll', scheduleBounds, true);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', scheduleBounds);
      window.removeEventListener('scroll', scheduleBounds, true);
      void nativePlayer.setVisible(false).catch(() => {});
    };
  }, [nativePlayer, shouldShowNativeSurface, activeLink?.id]);

  const loadLinks = useCallback(async () => {
    try {
      const res = await api.listMusicLinks();
      setLinks(res.links);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加载收藏列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  // Attach Electron webview loading events
  useEffect(() => {
    if (isNativeWebView2) return;
    const wv = webviewRef.current;
    if (!wv || !isElectron) return;
    const onStart = () => setPlayerLoading(true);
    const onStop = () => {
      setPlayerLoading(false);
      try {
        wv.setAudioMuted(muted);
      } catch {
        // ignore if not ready
      }
    };
    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    return () => {
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
    };
  }, [activeLink?.id, isElectron, isNativeWebView2, muted]);

  const allTags = useMemo(() => {
    const set = new Set<string>(['全部', ...PRESET_TAGS]);
    for (const item of links) {
      if (item.tag) set.add(item.tag);
    }
    return Array.from(set);
  }, [links]);

  const filteredLinks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return links.filter((item) => {
      if (selectedTag !== '全部' && item.tag !== selectedTag) return false;
      if (q) {
        const hit =
          item.title.toLowerCase().includes(q) ||
          item.url.toLowerCase().includes(q) ||
          item.platform.toLowerCase().includes(q) ||
          item.tag.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [links, searchQuery, selectedTag]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawUrl = urlInput.trim();
    if (!rawUrl || submitting) return;
    setSubmitting(true);
    try {
      const { link } = await api.createMusicLink({
        url: rawUrl,
        title: titleInput.trim() || undefined,
        tag: tagInput,
      });
      setLinks((prev) => [link, ...prev]);
      setUrlInput('');
      setTitleInput('');
      onToast(`已收藏「${link.title}」`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '收藏失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlay = async (link: MusicLink) => {
    onActiveLinkChange(link);
    setMuted(false);
    try {
      const { link: updated } = await api.markMusicPlayed(link.id);
      setLinks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      onActiveLinkChange(updated);
    } catch {
      // non-fatal
    }
  };

  const handleTogglePin = async (link: MusicLink) => {
    try {
      const { link: updated } = await api.updateMusicLink(link.id, {
        pinned: !link.pinned,
      });
      setLinks((prev) =>
        prev
          .map((item) => (item.id === updated.id ? updated : item))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新置顶失败', 'error');
    }
  };

  const startEdit = (link: MusicLink) => {
    setEditingId(link.id);
    setEditTitle(link.title);
    setEditUrl(link.url);
    setEditTag(link.tag);
  };

  const handleSaveEdit = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    try {
      const { link: updated } = await api.updateMusicLink(id, {
        title: editTitle.trim(),
        url: editUrl.trim(),
        tag: editTag.trim() || '专注编码',
      });
      setLinks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (activeLink?.id === updated.id) {
        onActiveLinkChange(updated);
      }
      setEditingId(null);
      onToast('收藏已更新', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新失败', 'error');
    }
  };

  const handleDelete = async (link: MusicLink) => {
    try {
      await api.deleteMusicLink(link.id);
      setLinks((prev) => prev.filter((item) => item.id !== link.id));
      if (activeLink?.id === link.id) {
        onActiveLinkChange(null);
      }
      onToast(`已删除「${link.title}」`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (nativePlayer) {
      void nativePlayer.setMuted(next).catch(() => {});
      return;
    }
    try {
      webviewRef.current?.setAudioMuted(next);
    } catch {
      // ignore
    }
  };

  const handleToggleWebviewDarkMode = () => {
    const next = !webviewDarkMode;
    setWebviewDarkMode(next);
    try {
      window.localStorage.setItem(WEBVIEW_DARK_STORAGE_KEY, String(next));
    } catch {
      // ignore
    }
  };

  const browserEmbedUrl =
    !isElectron && activeLink ? toBrowserEmbedUrl(activeLink.url) : null;

  return (
    <div
      className={
        visible
          ? 'grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[340px_1fr]'
          : 'hidden'
      }
    >
      {/* Left column: Saved video/music bookmarks */}
      <aside className="flex min-h-0 flex-col border-b border-white/[0.08] p-3.5 lg:border-r lg:border-b-0">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Headphones className="h-4 w-4 text-sky-400" />
            <h2 className="text-[13px] font-semibold tracking-tight text-[#edf0f7]">
              背景播放收藏
            </h2>
            <span className="font-mono-num rounded bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-[#8b95a8]">
              {links.length}
            </span>
          </div>
        </div>

        {/* Add link form */}
        <form
          onSubmit={handleAdd}
          className="mb-3 space-y-2 rounded-xl border border-white/[0.09] bg-[#15181f] p-2.5 focus-within:border-sky-500/40"
        >
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="粘贴 B站 / YouTube / 网易云等链接…"
            className="h-7 w-full rounded-md border border-white/[0.08] bg-[#101319] px-2 font-mono-num text-[12px] text-[#edf0f7] placeholder-[#667085] outline-none focus:border-sky-500/45"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="标题（可选，如 Lo-Fi 编码）"
              className="h-7 min-w-0 flex-1 rounded-md border border-white/[0.08] bg-[#101319] px-2 text-[12px] text-[#d4d9e5] placeholder-[#667085] outline-none focus:border-sky-500/45"
            />
            <select
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              aria-label="场景标签"
              className="h-7 rounded-md border border-white/[0.08] bg-[#101319] px-1.5 text-[11.5px] text-[#d4d9e5] outline-none"
            >
              {PRESET_TAGS.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!urlInput.trim() || submitting}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-sky-500 px-2.5 text-[12px] font-semibold text-[#06131c] transition hover:bg-sky-400 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2.5} />
              收藏
            </button>
          </div>
        </form>

        {/* Search + Tag filter */}
        <div className="mb-2.5 space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#667085]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索歌单、站点或标签..."
              className="h-7 w-full rounded-md border border-white/[0.08] bg-[#15181f] pr-7 pl-8 text-[12px] text-[#d4d9e5] placeholder-[#667085] outline-none focus:border-white/[0.2]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[#667085] hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1">
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedTag(tag)}
                className={`rounded-md border px-2 py-0.5 text-[11.5px] transition ${
                  selectedTag === tag
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                    : 'border-white/[0.07] bg-[#15181f] text-[#8b95a8] hover:text-[#d4d9e5]'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>

        {/* Bookmark list */}
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {loading ? (
            <div className="rounded-xl border border-white/[0.06] bg-[#15181f]/50 px-3 py-8 text-center text-[12px] text-[#7c8599]">
              正在加载收藏…
            </div>
          ) : filteredLinks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#15181f]/40 px-3.5 py-8 text-center">
              <p className="text-[12.5px] font-medium text-[#98a2b3]">
                {links.length === 0 ? '还没有收藏音频/视频链接' : '没有匹配的收藏'}
              </p>
              <p className="mt-1 text-[11.5px] text-[#667085]">
                把常用的 B站合集、YouTube Lo-Fi 或歌单贴到上方，一键直接在软件内播放
              </p>
            </div>
          ) : (
            filteredLinks.map((link) => {
              const isPlaying = activeLink?.id === link.id;
              if (editingId === link.id) {
                return (
                  <form
                    key={link.id}
                    onSubmit={(e) => void handleSaveEdit(e, link.id)}
                    className="space-y-1.5 rounded-xl border border-sky-500/40 bg-[#1b1f29] p-2.5"
                  >
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="标题"
                      className="h-7 w-full rounded border border-white/[0.1] bg-[#101319] px-2 text-[12px] text-[#edf0f7] outline-none"
                    />
                    <input
                      type="text"
                      value={editUrl}
                      onChange={(e) => setEditUrl(e.target.value)}
                      placeholder="链接"
                      className="h-7 w-full rounded border border-white/[0.1] bg-[#101319] px-2 font-mono-num text-[11.5px] text-[#cfd5e2] outline-none"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      <select
                        value={editTag}
                        onChange={(e) => setEditTag(e.target.value)}
                        className="h-6 rounded border border-white/[0.1] bg-[#101319] px-1.5 text-[11.5px] text-[#d4d9e5] outline-none"
                      >
                        {PRESET_TAGS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded border border-white/[0.1] px-2 py-0.5 text-[11.5px] text-[#98a2b3] hover:text-white"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1 rounded bg-sky-500 px-2 py-0.5 text-[11.5px] font-medium text-[#06131c]"
                        >
                          <Check className="h-3 w-3" />
                          保存
                        </button>
                      </div>
                    </div>
                  </form>
                );
              }

              return (
                <div
                  key={link.id}
                  className={`group rounded-xl border px-2.5 py-2 transition ${
                    isPlaying
                      ? 'border-sky-500/45 bg-sky-500/[0.09]'
                      : 'border-white/[0.07] bg-[#15181f] hover:border-white/[0.16] hover:bg-[#191d26]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePlay(link)}
                      className="flex min-w-0 flex-1 items-start gap-2 text-left"
                    >
                      <span
                        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
                          isPlaying
                            ? 'bg-sky-500 text-[#06131c]'
                            : 'bg-white/[0.06] text-[#98a2b3] group-hover:bg-sky-500/20 group-hover:text-sky-300'
                        }`}
                      >
                        <Play className="h-3 w-3 fill-current" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] font-medium text-[#edf0f7]">
                          {link.title}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[0.5px] text-[#98a2b3]">
                            {link.platform}
                          </span>
                          <span className="rounded border border-sky-500/20 bg-sky-500/10 px-1.5 py-[0.5px] text-sky-300/90">
                            {link.tag}
                          </span>
                          {link.playCount > 0 && (
                            <span className="font-mono-num text-[#6f798c]">
                              播放 {link.playCount} 次
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(link)}
                        title={link.pinned ? '取消置顶' : '置顶常用'}
                        className={`inline-flex h-6 w-6 items-center justify-center rounded border transition ${
                          link.pinned
                            ? 'border-amber-400/35 bg-amber-500/15 text-amber-400'
                            : 'border-white/[0.07] bg-white/[0.02] text-[#7c8599] hover:border-amber-400/30 hover:text-amber-300'
                        }`}
                      >
                        <Star
                          className={`h-3 w-3 ${link.pinned ? 'fill-current' : ''}`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(link)}
                        title="编辑链接"
                        className="inline-flex h-6 items-center gap-0.5 rounded border border-white/[0.08] bg-white/[0.025] px-1.5 text-[11px] text-[#98a2b3] transition hover:border-white/[0.2] hover:bg-white/[0.06] hover:text-white"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(link)}
                        title="删除链接"
                        className="inline-flex h-6 items-center gap-0.5 rounded border border-white/[0.08] bg-white/[0.025] px-1.5 text-[11px] text-[#98a2b3] transition hover:border-rose-500/35 hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right column: Built-in Electron webview player */}
      <section className="flex min-h-0 flex-col bg-[#0b0d11]">
        {activeLink ? (
          <>
            {/* Player toolbar */}
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#12151c] px-3.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
                <span className="truncate text-[13px] font-medium text-[#edf0f7]">
                  {activeLink.title}
                </span>
                <span className="shrink-0 rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[11px] text-[#98a2b3]">
                  {activeLink.platform}
                </span>
                {playerLoading && (
                  <span className="text-[11px] text-[#7c8599]">加载中…</span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {isElectron && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        nativePlayer
                          ? void nativePlayer.goBack().catch(() => {})
                          : webviewRef.current?.goBack()
                      }
                      title="后退"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        nativePlayer
                          ? void nativePlayer.goForward().catch(() => {})
                          : webviewRef.current?.goForward()
                      }
                      title="前进"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        nativePlayer
                          ? void nativePlayer.reload().catch(() => {})
                          : webviewRef.current?.reload()
                      }
                      title="刷新页面"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:text-white"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      title={muted ? '取消静音' : '静音'}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition ${
                        muted
                          ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                          : 'border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-white/[0.18] hover:text-white'
                      }`}
                    >
                      {muted ? (
                        <VolumeX className="h-3.5 w-3.5" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleWebviewDarkMode}
                      title={
                        webviewDarkMode
                          ? '当前为暗色网页模式，点击恢复网页原色'
                          : '点击开启网页自动暗色模式（不影响视频画面）'
                      }
                      className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] transition ${
                        webviewDarkMode
                          ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                          : 'border-white/[0.08] bg-[#15181f] text-[#c7cddb] hover:border-white/[0.18] hover:text-white'
                      }`}
                    >
                      {webviewDarkMode ? (
                        <Moon className="h-3.5 w-3.5" />
                      ) : (
                        <Sun className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {webviewDarkMode ? '暗色网页' : '原色网页'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setHideVisual((v) => !v)}
                      title={hideVisual ? '显示网页画面' : '隐藏视频画面，仅后台听声音'}
                      className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] transition ${
                        hideVisual
                          ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                          : 'border-white/[0.08] bg-[#15181f] text-[#c7cddb] hover:border-white/[0.18] hover:text-white'
                      }`}
                    >
                      {hideVisual ? (
                        <Eye className="h-3.5 w-3.5" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {hideVisual ? '显示画面' : '纯背景听'}
                      </span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => openExternalUrl(activeLink.url)}
                  title="在系统默认浏览器中打开"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#15181f] px-2 text-[11.5px] text-[#c7cddb] hover:border-white/[0.18] hover:text-white"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">外部打开</span>
                </button>

                <button
                  type="button"
                  onClick={() => onActiveLinkChange(null)}
                  title="停止并关闭播放器"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 text-[11.5px] text-rose-300 hover:bg-rose-500/20"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>停止</span>
                </button>
              </div>
            </div>

            {/* Player surface (kept mounted even when hideVisual is true so audio never interrupts) */}
            <div className="relative min-h-0 flex-1 bg-[#0b0d11]">
              {isNativeWebView2 ? (
                <>
                  <div
                    ref={nativeHostRef}
                    className={
                      hideVisual
                        ? 'pointer-events-none absolute inset-0 h-full w-full bg-[#0d0f13] opacity-0'
                        : 'flex h-full w-full items-center justify-center bg-[#0d0f13] text-[12px] text-[#667085]'
                    }
                  >
                    {!hideVisual && playerLoading ? '正在加载内置网页播放器…' : null}
                  </div>
                  {hideVisual && (
                    <div className="relative z-10 flex h-full flex-col items-center justify-center p-6 text-center">
                      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/30 bg-sky-500/10 text-sky-400">
                        <Headphones className="h-5 w-5" />
                      </div>
                      <p className="text-[14px] font-semibold text-[#edf0f7]">
                        正在后台背景播放：{activeLink.title}
                      </p>
                      <p className="mt-1 text-[12px] text-[#7c8599]">
                        视频画面已隐藏，音频持续播放中。如需登录账号、切集或点播播放按钮，点击「显示画面」即可操作。
                      </p>
                      <button
                        type="button"
                        onClick={() => setHideVisual(false)}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-sky-500/35 bg-sky-500/15 px-3 py-1.5 text-[12px] font-medium text-sky-200 hover:bg-sky-500/25"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        显示网页画面
                      </button>
                    </div>
                  )}
                </>
              ) : isElectron ? (
                <>
                  <webview
                    key={activeLink.id}
                    ref={webviewRef}
                    src={activeLink.url}
                    partition="persist:music"
                    className={
                      hideVisual
                        ? 'pointer-events-none absolute inset-0 h-full w-full bg-[#0d0f13] opacity-0'
                        : 'h-full w-full bg-[#0d0f13]'
                    }
                  />
                  {hideVisual && (
                    <div className="relative z-10 flex h-full flex-col items-center justify-center p-6 text-center">
                      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/30 bg-sky-500/10 text-sky-400">
                        <Headphones className="h-5 w-5" />
                      </div>
                      <p className="text-[14px] font-semibold text-[#edf0f7]">
                        正在后台背景播放：{activeLink.title}
                      </p>
                      <p className="mt-1 text-[12px] text-[#7c8599]">
                        视频画面已隐藏，音频持续播放中。如需登录账号、切集或点播播放按钮，点击「显示画面」即可操作。
                      </p>
                      <button
                        type="button"
                        onClick={() => setHideVisual(false)}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-sky-500/35 bg-sky-500/15 px-3 py-1.5 text-[12px] font-medium text-sky-200 hover:bg-sky-500/25"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        显示网页画面
                      </button>
                    </div>
                  )}
                </>
              ) : browserEmbedUrl ? (
                <iframe
                  src={browserEmbedUrl}
                  title={activeLink.title}
                  allow="autoplay; encrypted-media; fullscreen"
                  className="h-full w-full border-0"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-[13px] text-[#c7cddb]">
                    当前处于浏览器预览模式，部分视频站点禁止 iframe 嵌入；请使用 Electron 桌面端直接内置播放。
                  </p>
                  <button
                    type="button"
                    onClick={() => openExternalUrl(activeLink.url)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-[#06131c]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    在浏览器打开
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-500/25 bg-sky-500/10 text-sky-400">
              <Headphones className="h-5 w-5" />
            </div>
            <h3 className="text-[14px] font-semibold text-[#edf0f7]">
              背景播放 · 内置网页播放器
            </h3>
            <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-[#7c8599]">
              在左侧收藏你常听的 B站、YouTube、网易云等链接，点击即可直接播放；支持「纯背景听」隐藏画面，切回「监控与任务」「工作总结」或「迷你模式」时声音都会持续在后台播放。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

import { API_BASE } from "@/lib/apiBase";
import SEO from "@/components/SEO";
import { useParams, useLocation } from "wouter";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { ChevronRight, ChevronLeft, Loader2, Search, Eye, EyeOff, Play, Star, MessageCircle, Send, X } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/lib/auth-context";
import { animeHref, isExternalIdSource, watchHref } from "@/lib/animeLink";

interface EpComment {
  id: string;
  userId: string;
  username: string;
  avatarUrl?: string | null;
  text: string;
  likes: number;
  liked: boolean;
  createdAt: string;
}

const ANIME_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id idMal title { romaji english } coverImage { large extraLarge }
    bannerImage episodes duration status nextAiringEpisode { episode airingAt }
    averageScore genres
  }
}`;

// anslayer: الرقم ليس AniList id، فيُحلّ بالاسم فقط.
const ANIME_BY_SEARCH_QUERY = ANIME_QUERY.replace(
  "query ($id: Int) {\n  Media(id: $id, type: ANIME)",
  "query ($search: String) {\n  Media(search: $search, type: ANIME)"
);

function getWatched(animeId: string): Set<number> {
  try { return new Set(JSON.parse(localStorage.getItem(`watched-${animeId}`) || "[]")); }
  catch { return new Set(); }
}

const PAGE_SIZE = 100;

/* ── Episode Row ── */
function EpisodeRow({
  n, anime, epData, animeId, watched, commentCount, arEpTitle, onToggleWatched, onWatch, onComment
}: {
  n: number; anime: any; epData: any; animeId: string;
  watched: boolean; commentCount: number; arEpTitle?: string;
  onToggleWatched: (n: number) => void; onWatch: (n: number) => void; onComment: (n: number) => void;
}) {
  const ep = epData?.find((e: any) => e.mal_id === n || e.episode_id === n);
  const thumb = ep?.images?.jpg?.image_url || anime?.coverImage?.large;
  const displayTitle = arEpTitle || null; // Only show Arabic titles — no English episode titles
  const durationMin = anime?.duration || 24;
  const dur = durationMin >= 60
    ? `${Math.floor(durationMin / 60)}:${String(durationMin % 60).padStart(2, "0")}:00`
    : `${String(durationMin).padStart(2, "0")}:00`;

  return (
    <div
      className="flex items-center gap-3 p-3 rounded-xl border transition-colors hover:opacity-95"
      style={{
        backgroundColor: watched ? "var(--accent-soft)" : "var(--bg-card)",
        borderColor: watched ? "var(--accent-primary)" : "var(--border-subtle)",
      }}
    >
      {/* Thumbnail */}
      <button onClick={() => onWatch(n)}
        className="relative shrink-0 w-[86px] h-[49px] rounded-xl overflow-hidden bg-[var(--bg-card)] border border-[var(--border-subtle)] active:scale-95 transition-transform">
        <img src={thumb} alt="" className="w-full h-full object-cover"
          loading="lazy"
          onError={e => { (e.target as HTMLImageElement).src = anime?.coverImage?.large || ""; }} />
        <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
        <div className="absolute bottom-1 left-1 bg-black/75 text-white text-[8px] font-black px-1 py-0.5 rounded-md">
          {dur}
        </div>
        <div className="absolute inset-0 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity bg-black/20">
          <div className="w-6 h-6 bg-primary/90 rounded-full flex items-center justify-center shadow-lg">
            <Play className="w-3 h-3 fill-white text-white" />
          </div>
        </div>
        {watched && (
          <div className="absolute inset-0 border-2 border-primary/40 rounded-xl" />
        )}
      </button>

      {/* Info */}
      <button onClick={() => onWatch(n)} className="flex-1 min-w-0 text-right">
        <p className="flex items-center justify-end gap-2 text-[14px] font-bold" style={{ color: watched ? "var(--accent-primary)" : "var(--text-main)" }}>
          {ep?.filler === true && (
            <span className="inline-flex shrink-0 items-center rounded-sm bg-[#df2f39] px-2 py-0.5 text-[10px] font-bold leading-none text-white">
              فلر
            </span>
          )}
          <span>الحلقة {n}</span>
        </p>
        {displayTitle && (
          <p className="text-[11.5px] mt-0.5 line-clamp-2 leading-relaxed" style={{ color: "var(--text-muted)" }} dir="rtl">
            {displayTitle}
          </p>
        )}
      </button>

      {/* Comment button */}
      <motion.button
        onClick={e => { e.stopPropagation(); onComment(n); }}
        whileTap={{ scale: 0.82 }}
        className="shrink-0 w-7 h-7 rounded-lg flex flex-col items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] relative"
      >
        <MessageCircle className="w-3.5 h-3.5" />
        {commentCount > 0 && (
          <span className="absolute -top-1 -left-1 min-w-[13px] h-[13px] bg-primary rounded-full text-[7px] font-black text-white flex items-center justify-center px-0.5">
            {commentCount}
          </span>
        )}
      </motion.button>

      {/* Eye icon — with animation */}
      <motion.button
        onClick={e => { e.stopPropagation(); onToggleWatched(n); }}
        whileTap={{ scale: 0.82 }}
        className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center border transition-all
          ${watched
            ? "bg-primary/15 border-primary/30 text-primary"
            : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-muted)]"}`}
      >
        {watched ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
      </motion.button>
    </div>
  );
}

function avatarColorEp(name: string) {
  const colors = ["#EF4444","#F97316","#EAB308","#22C55E","#3B82F6","#8B5CF6","#EC4899"];
  return colors[(name || " ").charCodeAt(0) % colors.length];
}

/* ── Episode Comment Sheet ── */
function EpCommentSheet({ epNum, animeId, onClose, animeTitle }: {
  epNum: number; animeId: string; animeTitle?: string; onClose: () => void;
}) {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const [comments, setComments] = useState<EpComment[]>([]);
  const [loadingCmts, setLoadingCmts] = useState(true);
  const [newText, setNewText] = useState("");
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const username = user?.displayName || user?.username || "مستخدم";
  const avatarUrl = user?.profileImageUrl || (user as any)?.avatarUrl || null;
  const userId = (user as any)?.id || (user as any)?.userId || null;

  useEffect(() => {
    setLoadingCmts(true);
    fetch(`${API_BASE}/api/comments?animeId=${animeId}&ep=${epNum}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => { if (d.comments) setComments(d.comments); })
      .catch(() => {})
      .finally(() => setLoadingCmts(false));
    setTimeout(() => inputRef.current?.focus(), 300);
  }, [animeId, epNum]);

  async function addComment() {
    const text = newText.trim();
    if (!text || !user) return;
    setSending(true);
    try {
      const res = await fetch(API_BASE + "/api/comments", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ animeId: Number(animeId), episodeNumber: epNum, text, username, avatarUrl }),
      });
      const data = await res.json();
      if (data.comment) {
        setComments(prev => [data.comment, ...prev]);
        setNewText("");
      }
    } catch {} finally { setSending(false); }
  }

  async function toggleLike(id: string) {
    if (!user) return;
    setComments(prev => prev.map(c =>
      c.id === id ? { ...c, liked: !c.liked, likes: c.liked ? c.likes - 1 : c.likes + 1 } : c
    ));
    await fetch(`${API_BASE}/api/comments/${id}/like`, { method: "POST", credentials: "include" }).catch(() => {});
  }

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[100]"
      />
      <motion.div
        initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 30, stiffness: 300 }}
        className="fixed bottom-0 left-0 right-0 h-[75vh] bg-[var(--bg-surface)] rounded-t-[28px] z-[101] flex flex-col border-t border-[var(--border-subtle)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)] shrink-0" dir="rtl">
          <div className="flex items-center gap-2">
            <MessageCircle className="w-4 h-4 text-primary" />
            <h2 className="text-sm font-black font-['Cairo']">تعليقات الحلقة {epNum}</h2>
            {comments.length > 0 && (
              <span className="text-[9px] bg-primary/15 text-primary px-2 py-0.5 rounded-full font-black">{comments.length}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="w-8 h-8 bg-[var(--bg-elevated)] rounded-full flex items-center justify-center active:scale-90">
              <X className="w-4 h-4 text-[var(--text-muted)]" />
            </button>
          </div>
        </div>

        {/* Comments */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3" dir="rtl">
          {loadingCmts ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="w-6 h-6 text-primary animate-spin" />
            </div>
          ) : comments.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 opacity-30">
              <MessageCircle className="w-10 h-10" />
              <p className="text-sm font-bold font-['Cairo']">لا تعليقات على هذه الحلقة بعد</p>
            </div>
          ) : comments.map(c => (
            <motion.div key={c.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex gap-3">
              {c.avatarUrl ? (
                <img src={c.avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover shrink-0 border border-[var(--border-subtle)]" />
              ) : (
                <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-black text-white shrink-0"
                  style={{ background: avatarColorEp(c.username) }}>
                  {(c.username || "م").charAt(0).toUpperCase()}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-xs font-black font-['Cairo']">{c.username}</span>
                  <span className="text-[9px] text-[var(--text-muted)]">
                    {(() => {
                      const m = Math.floor((Date.now() - new Date(c.createdAt).getTime()) / 60000);
                      if (m < 1) return "الآن";
                      if (m < 60) return `منذ ${m}د`;
                      if (m < 1440) return `منذ ${Math.floor(m/60)}س`;
                      return `منذ ${Math.floor(m/1440)}ي`;
                    })()}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] bg-[var(--bg-surface)] px-3 py-2.5 rounded-2xl border border-[var(--border-subtle)] font-['Cairo'] leading-relaxed">{c.text}</p>
                <button onClick={() => toggleLike(c.id)}
                  className="mt-1.5 flex items-center gap-1 text-[10px] transition-colors"
                  style={{ color: c.liked ? "#EC4899" : "rgba(255,255,255,0.25)" }}>
                  ♥ {c.likes || 0}
                </button>
              </div>
            </motion.div>
          ))}
        </div>

        {/* Input */}
        <div className="px-4 py-3 border-t border-[var(--border-subtle)] shrink-0" dir="rtl">
          {!user ? (
            <button onClick={() => { onClose(); navigate("/auth"); }}
              className="w-full py-3 rounded-2xl font-black font-['Cairo'] text-sm text-white"
              style={{ background: "linear-gradient(135deg,#8B5CF6,#6D28D9)" }}>
              سجّل الدخول للتعليق
            </button>
          ) : (
            <div className="flex items-center gap-2 bg-[var(--bg-card)] rounded-2xl px-4 py-2.5 border border-[var(--border-subtle)]">
              <input
                ref={inputRef}
                value={newText}
                onChange={e => setNewText(e.target.value)}
                onKeyDown={e => e.key === "Enter" && addComment()}
                placeholder="اكتب تعليقك على هذه الحلقة..."
                className="flex-1 bg-transparent text-white text-sm outline-none font-['Cairo'] placeholder:text-[var(--text-muted)]"
              />
              <motion.button whileTap={{ scale: 0.9 }} onClick={addComment} disabled={!newText.trim() || sending}
                className="w-8 h-8 bg-primary rounded-xl flex items-center justify-center shrink-0 disabled:opacity-40">
                {sending ? <Loader2 className="w-3.5 h-3.5 text-white animate-spin" /> : <Send className="w-3.5 h-3.5 text-white" />}
              </motion.button>
            </div>
          )}
        </div>
      </motion.div>
    </>
  );
}

/* ════════════════════════════════════════════════════════ */
export default function EpisodeListPage() {
  const params = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const linkParams = new URLSearchParams(window.location.search);
  const idSource = linkParams.get("src");
  const sourceTitle = linkParams.get("title") || linkParams.get("english") || "";
  const sourceEnglish = linkParams.get("english") || "";
  const sourceCover = linkParams.get("cover") || "";
  const sourceEpisodes = parseInt(linkParams.get("episodes") || "0", 10) || 0;
  const [anime, setAnime]     = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [epData, setEpData]   = useState<any[]>([]);
  const [jikanEpisodeTotal, setJikanEpisodeTotal] = useState(0);
  const [search, setSearch]   = useState("");
  const [page, setPage]       = useState(1);
  const [watched, setWatched] = useState<Set<number>>(new Set());
  const [activeCommentEp, setActiveCommentEp] = useState<number | null>(null);
  const [epCommentCounts, setEpCommentCounts] = useState<Record<number, number>>({});
  const [arEpTitles, setArEpTitles] = useState<Record<number, string>>({});
  const translateCtrl = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!params.id) return;
    setLoading(true);
    setEpData([]);
    setJikanEpisodeTotal(0);
    setPage(1);
    setSearch("");
    setWatched(getWatched(params.id));
    setEpCommentCounts({});
    setActiveCommentEp(null);
    setArEpTitles({});

    // mal/kitsu يُحلّان من مصدرهما عبر meta-by-id، وanslayer بالاسم؛
    // الرقم الخارجي لا يذهب أبداً إلى Media(id) في AniList.
    const load: Promise<any> = (idSource === "mal" || idSource === "kitsu")
      ? fetch(`${API_BASE}/api/anime/meta-by-id?id=${encodeURIComponent(params.id)}&source=${idSource}`, { cache: "no-store" })
          .then(r => r.json())
      : idSource === "anslayer" && sourceTitle
      ? fetch(API_BASE + "/api/anilist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: ANIME_BY_SEARCH_QUERY, variables: { search: sourceTitle } }),
          cache: "no-store",
        }).then(r => r.json())
      : fetch(API_BASE + "/api/anilist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: ANIME_QUERY, variables: { id: parseInt(params.id) } }),
          cache: "no-store",
        }).then(r => r.json());
    load.then(d => {
      let a = d.data?.Media;
      if (!a && sourceTitle) {
        // احتفظ ببيانات البطاقة نفسها حتى تبقى الحلقات قابلة للوصول
        // بدل «لم يتم العثور على الأنمي» لعمل موجود فعلاً عند مصدره.
        a = {
          id: parseInt(params.id, 10), idMal: null,
          idSource: isExternalIdSource(idSource) ? idSource : undefined,
          title: { romaji: sourceTitle, english: sourceEnglish || sourceTitle },
          coverImage: { large: sourceCover, extraLarge: sourceCover },
          bannerImage: sourceCover || null,
          episodes: sourceEpisodes || null, duration: 0,
          status: sourceEpisodes > 0 ? "FINISHED" : "RELEASING",
          nextAiringEpisode: null, averageScore: 0, genres: [],
        };
      }
      setAnime(a);
    }).catch(() => {
      if (sourceTitle) {
        setAnime({
          id: parseInt(params.id, 10), idMal: null,
          idSource: isExternalIdSource(idSource) ? idSource : undefined,
          title: { romaji: sourceTitle, english: sourceEnglish || sourceTitle },
          coverImage: { large: sourceCover, extraLarge: sourceCover },
          bannerImage: sourceCover || null,
          episodes: sourceEpisodes || null, duration: 0,
          status: sourceEpisodes > 0 ? "FINISHED" : "RELEASING",
          nextAiringEpisode: null, averageScore: 0, genres: [],
        });
      }
    }).finally(() => setLoading(false));
  }, [params.id]);

  // Load only the visible Jikan page. This keeps episode titles responsive
  // even for long-running shows while still exposing the latest total count.
  useEffect(() => {
    const malId = Number(anime?.idMal || 0);
    if (!malId || search.trim()) return;
    const ctrl = new AbortController();
    fetch(`${API_BASE}/api/anime/episode-titles?malId=${malId}&anilistId=${(anime?.idSource === "mal" || anime?.idSource === "kitsu") ? 0 : Number(anime?.id || 0)}&page=${Math.max(1, page)}`, {
      signal: ctrl.signal,
      cache: "no-store",
    })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (ctrl.signal.aborted) return;
        const catalogTotal = anime?.status === "RELEASING"
          ? Number(d?.releasedTotal || 0)
          : Number(d?.total || 0);
        if (catalogTotal > 0) setJikanEpisodeTotal(catalogTotal);
        if (Array.isArray(d?.episodes)) {
          setEpData(prev => {
            const merged = new Map<number, any>();
            for (const item of prev) {
              const n = Number(item?.mal_id || item?.episode_id || 0);
              if (n > 0) merged.set(n, item);
            }
            for (const item of d.episodes) {
              const n = Number(item?.mal_id || item?.episode_id || 0);
              if (n > 0) merged.set(n, item);
            }
            return Array.from(merged.values());
          });
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [anime?.idMal, page, search]);

  const toggleWatched = useCallback((n: number) => {
    setWatched(prev => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n); else next.add(n);
      localStorage.setItem(`watched-${params.id}`, JSON.stringify([...next]));
      return next;
    });
  }, [params.id]);

  function openComment(n: number) {
    const title = anime?.title?.romaji || anime?.title?.english || "";
    navigate(`/comments?animeId=${params.id}&ep=${n}&animeTitle=${encodeURIComponent(title)}`);
  }

  function closeComment() {
    if (activeCommentEp !== null && params.id) {
      fetch(`${API_BASE}/api/comments/count?animeId=${params.id}`, { credentials: "include" })
        .then(r => r.json())
        .then(d => {
          if (d.counts) {
            const upd: Record<number, number> = {};
            for (const [k, v] of Object.entries(d.counts)) {
              if (k !== "anime") upd[Number(k)] = v as number;
            }
            setEpCommentCounts(upd);
          }
        }).catch(() => {});
    }
    setActiveCommentEp(null);
  }

  function watchEp(n: number) {
    if (n < 1 || n > total) return;
    setWatched(prev => {
      const next = new Set(prev);
      next.add(n);
      localStorage.setItem(`watched-${params.id}`, JSON.stringify([...next]));
      return next;
    });
    const resolvedId = anime?.id || params.id;
    const resolvedSrc = anime?.idSource ||
      (String(resolvedId) === String(params.id) ? idSource : undefined);
    navigate(watchHref({
      id: resolvedId, idSource: resolvedSrc, title: anime?.title,
      coverImage: anime?.coverImage,
      episodes: total > 0 && total < 990 ? total : undefined,
      format: anime?.format,
    }, n));
  }

  const total = anime
    ? anime.status === "NOT_YET_RELEASED"
      ? 0
      : Math.max(
          anime.status === "RELEASING"
            ? Math.max(
                0,
                jikanEpisodeTotal,
                Number(anime.nextAiringEpisode?.episode || 0) - 1,
              )
            : Math.max(
                Number(anime.episodes || 0),
                jikanEpisodeTotal,
              ),
          // عدد حلقات البطاقة الخارجية حدّ أدنى موثوق (Mazica: 51)
          isExternalIdSource(idSource) || anime.status === "FINISHED"
            ? sourceEpisodes
            : 0,
        )
    : 0;
  const allEps = useMemo(() => Array.from({ length: total }, (_, i) => i + 1), [total]);
  const watchedCount = useMemo(() => [...watched].filter(n => n >= 1 && n <= total).length, [watched, total]);
  const pct = total > 0 ? Math.round((watchedCount / total) * 100) : 0;

  const isSearching = search.trim().length > 0;
  const searchNum = isSearching ? parseInt(search.trim()) : NaN;

  const filtered = useMemo(() => {
    if (!isSearching) return allEps;
    return allEps.filter(n => n.toString().includes(search.trim()));
  }, [allEps, search, isSearching]);

  const totalPages = isSearching ? 1 : Math.ceil(total / PAGE_SIZE);
  const currentPage = isSearching ? 1 : Math.min(page, totalPages);

  useEffect(() => {
    if (!isNaN(searchNum) && searchNum >= 1 && searchNum <= total) {
      const targetPage = Math.ceil(searchNum / PAGE_SIZE);
      setPage(targetPage);
    }
  }, [searchNum, total]);

  const displayedEps = useMemo(() => {
    if (isSearching) return filtered;
    const start = (currentPage - 1) * PAGE_SIZE;
    return allEps.slice(start, start + PAGE_SIZE);
  }, [allEps, filtered, isSearching, currentPage]);

  /* ── Load cached Arabic titles + translate missing ones per page ── */
  useEffect(() => {
    if (!params.id || !displayedEps.length) return;

    // 1. Load already-cached titles from localStorage
    const cached: Record<number, string> = {};
    for (const n of displayedEps) {
      const v = localStorage.getItem(`ep-title-ar-${params.id}-${n}`);
      if (v && /[\u0600-\u06FF]/.test(v)) cached[n] = v;
      else if (v) localStorage.removeItem(`ep-title-ar-${params.id}-${n}`);
    }
    if (Object.keys(cached).length > 0) {
      setArEpTitles(prev => ({ ...prev, ...cached }));
    }

    // 2. Collect untranslated English titles for batch translation
    const toTranslate: { n: number; title: string }[] = [];
    for (const n of displayedEps) {
      if (cached[n]) continue; // already have Arabic
      // Get English title from Jikan epData
      const ep = epData?.find((e: any) => e.mal_id === n || e.episode_id === n);
      const engTitle = ep?.title || ep?.title_romanji || `Episode ${n}`;
      if (engTitle) toTranslate.push({ n, title: engTitle });
    }
    if (!toTranslate.length) return;

    // 3. Batch-translate (join with separator, translate once, split back)
    if (translateCtrl.current) translateCtrl.current.abort();
    const ctrl = new AbortController();
    translateCtrl.current = ctrl;

    const SEP = "\n§§§\n";
    const combined = toTranslate.map(t => t.title).join(SEP);
    fetch(`${API_BASE}/api/anime/translate?text=${encodeURIComponent(combined)}&from=en&to=ar&kind=title`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : null)
      .then(async (d: any) => {
        if (!d?.translated) return;
        const parts: string[] = String(d.translated).split(/\s*(?:§§§|\|\|\|)\s*/);
        const updates: Record<number, string> = {};
        const aligned = parts.length === toTranslate.length;
        if (aligned) {
          toTranslate.forEach((t, i) => {
            const ar = parts[i]?.trim();
            if (ar && ar.length > 1 && ar !== t.title && /[\u0600-\u06FF]/.test(ar)) {
              localStorage.setItem(`ep-title-ar-${params.id}-${t.n}`, ar);
              updates[t.n] = ar;
            }
          });
        }
        // Google occasionally collapses the separator, which used to attach
        // all translated text to episode 1. Retry the affected page one title
        // at a time so every episode gets its own Arabic value.
        if (!aligned || Object.keys(updates).length === 0) {
          const fallback: Record<number, string> = {};
          await Promise.all(toTranslate.map(async t => {
            try {
              const one = await fetch(`${API_BASE}/api/anime/translate?text=${encodeURIComponent(t.title)}&from=en&to=ar&kind=title`, { signal: ctrl.signal });
              const body = one.ok ? await one.json() : null;
              const ar = String(body?.translated || "").trim();
              if (ar && ar !== t.title && /[\u0600-\u06FF]/.test(ar)) {
                localStorage.setItem(`ep-title-ar-${params.id}-${t.n}`, ar);
                fallback[t.n] = ar;
              }
            } catch {}
          }));
          Object.assign(updates, fallback);
        }
        if (Object.keys(updates).length > 0) {
          setArEpTitles(prev => ({ ...prev, ...updates }));
        }
      })
      .catch(() => {});

    return () => ctrl.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedEps, epData, params.id]);

  if (loading) return (
    <div className="bg-[#09090B] min-h-screen flex items-center justify-center">
      <Loader2 className="w-10 h-10 text-primary animate-spin" />
    </div>
  );
  if (!anime) return (
    <div className="bg-[#09090B] min-h-screen flex items-center justify-center text-[var(--text-muted)] text-sm font-['Cairo']">
      لم يتم العثور على الأنمي
    </div>
  );

  const seoTitle = anime?.title?.romaji || anime?.title?.english || "قائمة الحلقات";
  return (
    <main className="min-h-screen pb-16" style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }} dir="rtl">
      <SEO title={`حلقات ${seoTitle}`} path={`/episodes/${params.id}`} noIndex />

      {/* ── HERO BANNER ── */}
      <div className="relative w-full overflow-hidden" style={{ height: 220 }}>
        <motion.img
          initial={{ scale: 1.08, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
          src={anime.bannerImage || anime.coverImage?.extraLarge || anime.coverImage?.large}
          alt=""
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#09090B]/20 to-transparent" />

        <button onClick={() => { navigate(params.id ? animeHref({ id: params.id, idSource, title: anime?.title, coverImage: anime?.coverImage, episodes: total || anime?.episodes }) : "/"); }}
          className="absolute top-4 right-4 w-9 h-9 bg-black/50 backdrop-blur-md rounded-2xl flex items-center justify-center border border-[var(--border-subtle)] active:scale-90 transition-transform">
          <ChevronRight className="w-4 h-4 text-white" />
        </button>

        <div className="absolute bottom-0 right-0 left-0 max-w-[1160px] mx-auto px-4 sm:px-6 pb-5">
          <div className="flex items-end gap-3">
            <img src={anime.coverImage?.large} alt=""
              className="w-16 rounded-xl object-cover border border-[var(--border-subtle)] shadow-xl shrink-0"
              style={{ height: 88 }} />
            <div className="flex-1 min-w-0 pb-1">
              <h1 className="text-base font-black font-['Cairo'] text-white line-clamp-1 drop-shadow-lg">
                {anime.title?.romaji}
              </h1>
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                <span className="text-[9px] text-primary font-black">{total} حلقة</span>
                {watchedCount > 0 && (
                  <span className="text-[9px] text-emerald-400 font-bold flex items-center gap-0.5">
                    <Eye className="w-2.5 h-2.5" /> {watchedCount} مشاهدة
                  </span>
                )}
                {anime.averageScore && (
                  <span className="text-[9px] text-yellow-400 font-bold flex items-center gap-0.5">
                    <Star className="w-2.5 h-2.5 fill-current" /> {(anime.averageScore / 10).toFixed(1)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Sticky header + search ── */}
      <div className="sticky top-14 md:top-16 z-30 backdrop-blur-xl border-b" style={{ backgroundColor: "var(--header-bg)", borderColor: "var(--border-subtle)" }}><div className="max-w-[1160px] mx-auto">
        <div className="flex items-center gap-3 px-4 pt-3 pb-2">
          <div className="flex-1 flex items-center gap-2">
            <div className="flex-1 h-1.5 bg-[var(--bg-elevated)] rounded-full overflow-hidden">
              <motion.div
                className="h-full bg-primary rounded-full"
                initial={{ width: 0 }}
                animate={{ width: `${pct}%` }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              />
            </div>
            <span className="text-[9px] text-[var(--text-muted)] font-bold shrink-0">{pct}%</span>
          </div>
        </div>
        <div className="px-4 pb-3">
          <div className="flex items-center gap-2 rounded-xl px-3.5 border max-w-md" style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-subtle)" }}>
            <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <input
              type="number"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="اذهب لحلقة..."
              className="flex-1 bg-transparent py-2.5 text-sm outline-none font-semibold" style={{ color: "var(--text-main)" }}
            />
          </div>
        </div>
        {/* Page range label */}
        {!isSearching && totalPages > 1 && (
          <div className="px-4 pb-2 flex items-center justify-between">
            <span className="text-[10px] text-[var(--text-muted)] font-bold font-['Cairo']">
              الحلقات {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, total)}
            </span>
            <span className="text-[10px] text-[var(--text-muted)] font-bold">
              صفحة {currentPage} / {totalPages}
            </span>
          </div>
        )}
      </div>

      </div>
      {/* ── Episode list ── */}
      {displayedEps.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <p className="text-[var(--text-muted)] text-sm font-['Cairo']">لا توجد حلقات مطابقة</p>
        </div>
      ) : (
        <div className="max-w-[1160px] mx-auto px-4 sm:px-6 pt-5 pb-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {displayedEps.map(n => (
            <EpisodeRow
              key={n} n={n} anime={anime} epData={epData}
              animeId={params.id!}
              watched={watched.has(n)}
              commentCount={epCommentCounts[n] ?? 0}
              arEpTitle={arEpTitles[n]}
              onToggleWatched={toggleWatched}
              onWatch={watchEp}
              onComment={openComment}
            />
          ))}
        </div>
      )}

      {/* ── Pagination controls ── */}
      {!isSearching && totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 py-6 px-4 pb-28">
          <button
            onClick={() => { setPage(p => Math.max(1, p - 1)); window.scrollTo(0,0); }}
            disabled={currentPage <= 1}
            className="flex items-center gap-1.5 px-4 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-xl text-sm font-bold font-['Cairo'] disabled:opacity-30 active:scale-95 transition-transform"
          >
            <ChevronRight className="w-4 h-4" />
            السابق
          </button>

          {/* Page number pills */}
          <div className="flex items-center gap-1">
            {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
              let p: number;
              if (totalPages <= 5) p = i + 1;
              else if (currentPage <= 3) p = i + 1;
              else if (currentPage >= totalPages - 2) p = totalPages - 4 + i;
              else p = currentPage - 2 + i;
              return (
                <button key={p} onClick={() => { setPage(p); window.scrollTo(0,0); }}
                  className={`w-8 h-8 rounded-lg text-xs font-black transition-all
                    ${p === currentPage ? "bg-primary text-white" : "bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:bg-white/10"}`}>
                  {p}
                </button>
              );
            })}
          </div>

          <button
            onClick={() => { setPage(p => Math.min(totalPages, p + 1)); window.scrollTo(0,0); }}
            disabled={currentPage >= totalPages}
            className="flex items-center gap-1.5 px-4 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-xl text-sm font-bold font-['Cairo'] disabled:opacity-30 active:scale-95 transition-transform"
          >
            التالي
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}
    </main>
  );
}

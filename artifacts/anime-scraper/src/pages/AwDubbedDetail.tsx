import { API_BASE } from "@/lib/apiBase";
import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useLocation, useSearch } from "wouter";
import { ChevronRight, Play, Loader2, Eye, EyeOff } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { AnimeMascot } from "@/components/AnimeMascot";
import SEO from "@/components/SEO";
import AppOnlyEpisodeDialog from "@/components/AppOnlyEpisodeDialog";

interface Season  { label: string; animeId: string; }
interface Episode { number: number; }

export default function AwDubbedDetail() {
  const { key }  = useParams<{ key: string }>();
  const search   = useSearch();
  const [, navigate] = useLocation();

  const params   = new URLSearchParams(search);
  const title    = params.get("title")   || decodeURIComponent(key || "");
  const titleAr  = params.get("titleAr") || "";
  const rawImg   = params.get("img")     || "";
  const rawSeasons: Season[] = (() => {
    // params.get() decodes URL encoding automatically — no second decodeURIComponent needed
    try { return JSON.parse(params.get("seasons") || "[]"); } catch { return []; }
  })();

  const [selSeason,  setSelSeason]  = useState(0);
  const [episodes,   setEpisodes]   = useState<Episode[]>([]);
  const [epLoading,  setEpLoading]  = useState(false);
  const [epProgress, setEpProgress] = useState<Record<number, number>>({});
  const [watchedSet, setWatchedSet] = useState<Set<number>>(new Set());
  const [epOrder, setEpOrder] = useState<"desc" | "asc">("desc");
  const [exclusiveEpisode, setExclusiveEpisode] = useState<number | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  const seasons    = rawSeasons;
  const curSeason  = seasons[selSeason];
  const poster     = rawImg ? decodeURIComponent(rawImg) : null;
  const displayTitle = titleAr || title;

  /* جلب الحلقات من aw_links */
  useEffect(() => {
    if (!curSeason?.animeId) return;
    setEpLoading(true);
    setEpisodes([]);
    fetch(`${API_BASE}/api/aw-dubbed/episodes?series=${encodeURIComponent(curSeason.animeId)}`)
      .then(r => r.json())
      .then(d => { setEpisodes(d.episodes || []); setEpLoading(false); })
      .catch(() => setEpLoading(false));
  }, [curSeason?.animeId]);

  const watchedStorageKey = `watched-aw-dubbed-${curSeason?.animeId || key || ""}`;

  useEffect(() => {
    if (!curSeason) return;
    try {
      const raw = localStorage.getItem(watchedStorageKey);
      setWatchedSet(new Set(raw ? JSON.parse(raw) : []));
    } catch {
      setWatchedSet(new Set());
    }
  }, [curSeason, watchedStorageKey]);

  const toggleWatched = (epNum: number) => {
    setWatchedSet(prev => {
      const next = new Set(prev);
      if (next.has(epNum)) next.delete(epNum);
      else next.add(epNum);
      try { localStorage.setItem(watchedStorageKey, JSON.stringify([...next])); } catch {}
      return next;
    });
  };

  /* تقدم المشاهدة */
  useEffect(() => {
    if (!episodes.length || !curSeason) return;
    const prog: Record<number, number> = {};
    episodes.forEach(ep => {
      const k = `aw-dubbed-wp-${curSeason.animeId}-${ep.number}`;
      const t = parseFloat(localStorage.getItem(k) || "0");
      if (t > 0) prog[ep.number] = t;
    });
    setEpProgress(prog);
  }, [episodes, curSeason]);

  /* تمرير الموسم النشط */
  useEffect(() => {
    if (!tabsRef.current) return;
    const active = tabsRef.current.querySelector("[data-active='true']") as HTMLElement | null;
    if (active) active.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [selSeason]);

  const progressPct = (ep: Episode) => {
    const t = epProgress[ep.number];
    if (!t) return 0;
    return Math.min(100, Math.round((t / (22 * 60)) * 100));
  };

  return (
    <>
    <main className="bg-[#09090B] min-h-screen text-white pb-28" dir="rtl">
      <SEO title={`${displayTitle} مدبلج`}
        description={`مشاهدة ${displayTitle} مدبلج بالعربية مجاناً.`}
        image={poster || undefined} path={`/aw-dubbed/${key}`} noIndex />

      {/* ── Sticky Header ── */}
      <div className="sticky top-0 z-20 bg-[#09090B]/97 backdrop-blur-xl border-b border-white/5">
        <div className="px-4 pt-4 pb-3 flex items-center gap-3">
          <button onClick={() => navigate("/aw-dubbed")}
            className="w-9 h-9 shrink-0 flex items-center justify-center rounded-xl bg-white/5 border border-white/8 active:scale-90 transition-transform">
            <ChevronRight className="w-4 h-4 text-white/70" />
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-white/30 font-['Cairo']">أنيميشن مدبلج</p>
            <h1 className="text-[14px] font-black text-white font-['Cairo'] truncate leading-tight">{displayTitle}</h1>
          </div>
          {episodes.length > 0 && (
            <div className="shrink-0 px-2.5 py-1 rounded-xl text-[10px] font-black font-['Cairo']"
              style={{ background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.25)", color: "rgba(110,231,183,0.90)" }}>
              {episodes.length} حلقة
            </div>
          )}
        </div>

        {/* Season tabs */}
        {seasons.length > 1 && (
          <div ref={tabsRef} className="flex gap-2.5 px-4 pb-3.5 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
            {seasons.map((s, i) => {
              const isAct = i === selSeason;
              return (
                <button key={s.animeId} data-active={isAct} onClick={() => setSelSeason(i)}
                  className="shrink-0 relative overflow-hidden transition-all active:scale-95"
                  style={{
                    borderRadius: 14, width: 80, height: 108,
                    border: isAct ? "1.5px solid rgba(16,185,129,0.55)" : "1px solid rgba(255,255,255,0.08)",
                    boxShadow: isAct ? "0 0 22px rgba(16,185,129,0.22), 0 4px 16px rgba(0,0,0,0.45)" : "0 2px 8px rgba(0,0,0,0.30)",
                    transform: isAct ? "scale(1.04)" : "scale(1)",
                  }}>
                  {/* بوستر المسلسل كخلفية للموسم */}
                  {poster && (
                    <img src={poster} alt="" className="absolute inset-0 w-full h-full object-cover"
                      style={{ opacity: isAct ? 0.55 : 0.35 }} />
                  )}
                  <div className="absolute inset-0"
                    style={{ background: isAct
                      ? "linear-gradient(145deg, rgba(4,120,87,0.45), rgba(16,185,129,0.20))"
                      : "linear-gradient(145deg, rgba(0,0,0,0.50), rgba(0,0,0,0.30))" }} />
                  <div className="absolute inset-0"
                    style={{ background: "linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.20) 55%, rgba(0,0,0,0.05) 100%)" }} />
                  {isAct && <div className="absolute inset-0" style={{ background: "rgba(16,185,129,0.10)" }} />}
                  <div className="absolute bottom-0 left-0 right-0 px-1.5 pb-1.5 text-center">
                    <p className="text-[8px] font-black font-['Cairo'] leading-tight"
                      style={{ color: isAct ? "#6ee7b7" : "rgba(255,255,255,0.70)" }}>{s.label}</p>
                  </div>
                  {isAct && (
                    <div className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400"
                      style={{ boxShadow: "0 0 6px rgba(52,211,153,0.80)" }} />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Hero */}
      {poster && (
        <div className="relative h-36 overflow-hidden">
          <img src={poster} alt={displayTitle} className="absolute inset-0 w-full h-full object-cover opacity-20 blur-sm scale-105" />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#09090B]/60 to-[#09090B]" />
          <div className="absolute bottom-0 left-0 right-0 px-4 pb-3 flex gap-3 items-end">
            <div className="w-14 aspect-[2/3] rounded-xl overflow-hidden shrink-0 border border-white/15 shadow-xl">
              <img src={poster} alt={displayTitle} className="w-full h-full object-cover" />
            </div>
            <div className="pb-0.5">
              <h2 className="text-[15px] font-black font-['Cairo'] text-white leading-tight">{displayTitle}</h2>
              <div className="flex items-center gap-2 mt-1">
                <span className="px-2 py-0.5 rounded-lg text-[10px] font-black font-['Cairo']"
                  style={{ background: "rgba(16,185,129,0.20)", border: "1px solid rgba(16,185,129,0.30)", color: "#6ee7b7" }}>
                  مدبلج عربي
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Episodes */}
      <div className="px-4 mt-4 space-y-2">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/5">
          <div className="flex items-center gap-2">
            <div className="w-1 h-5 rounded-full bg-emerald-500" />
            <h3 className="text-[13px] font-black font-['Cairo'] text-white">الحلقات ({episodes.length})</h3>
          </div>
          <button
            onClick={() => setEpOrder(o => o === "desc" ? "asc" : "desc")}
            className="px-2.5 py-1 rounded-xl text-[11px] font-bold font-['Cairo'] bg-white/5 hover:bg-white/10 border border-white/10 text-emerald-300 flex items-center gap-1.5 transition active:scale-95"
            title="تبديل ترتيب الحلقات"
          >
            <span>⇅</span>
            <span>{epOrder === "desc" ? "الأحدث أولاً" : "الأقدم أولاً"}</span>
          </button>
        </div>
        {epLoading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <AnimeMascot mood="loading" />
            <p className="text-white/30 text-[11px] font-['Cairo']">جاري تحميل الحلقات…</p>
          </div>
        ) : episodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <div className="w-14 h-14 rounded-2xl bg-white/4 border border-white/6 flex items-center justify-center">
              <Play className="w-6 h-6 text-white/15" />
            </div>
            <p className="text-white/25 text-sm font-['Cairo']">لا توجد حلقات لهذا الموسم</p>
          </div>
        ) : (
          [...episodes].sort((a, b) => epOrder === "desc" ? b.number - a.number : a.number - b.number).map((ep, i) => {
            const pct     = progressPct(ep);
            const watched = watchedSet.has(ep.number) || pct >= 90;
            const progSec = epProgress[ep.number] || 0;
            return (
              <motion.div key={ep.number}
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(i * 0.025, 0.3), duration: 0.2 }}
                whileTap={{ scale: 0.97 }}
                onClick={() => setExclusiveEpisode(ep.number)}
                role="button"
                tabIndex={0}
                aria-label={`فتح تنبيه الحلقة ${ep.number}`}
                data-testid={`aw-dubbed-episode-exclusive-${ep.number}`}
                className={`flex items-center gap-3 p-3 rounded-2xl border cursor-pointer active:bg-white/8 transition-colors ${
                  watched ? "bg-white/3 border-white/4 opacity-55" : "bg-[#111116] border-white/6"
                }`}>
                {/* Thumbnail — بوستر المسلسل كـ fallback */}
                <div className="w-[88px] h-[52px] rounded-xl overflow-hidden bg-white/6 flex-shrink-0 relative"
                  style={{ background: "linear-gradient(135deg, rgba(4,120,87,0.20), rgba(16,185,129,0.10))" }}>
                  {poster && (
                    <img src={poster} alt="" className="absolute inset-0 w-full h-full object-cover opacity-50" />
                  )}
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Play className="w-4 h-4 text-emerald-400/70" />
                  </div>
                  {/* Progress bar */}
                  {pct > 0 && !watched && (
                    <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/15">
                      <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  {/* Watched checkmark */}
                  {watched && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                      <div className="w-5 h-5 rounded-full bg-emerald-500/85 flex items-center justify-center">
                        <svg viewBox="0 0 12 12" className="w-3 h-3 text-white">
                          <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                        </svg>
                      </div>
                    </div>
                  )}
                  {/* Episode number badge */}
                  <div className="absolute bottom-1 right-1.5 text-[8px] font-black text-white/80 bg-black/60 px-1.5 py-[2px] rounded-md font-mono backdrop-blur-sm">
                    {ep.number}
                  </div>
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0 text-right">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-[12px] font-black text-white font-['Cairo'] leading-tight">الحلقة {ep.number}</p>
                    {watched && (
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-['Cairo'] bg-emerald-500/15 border border-emerald-500/35 text-emerald-400">
                        تمت المشاهدة
                      </span>
                    )}
                  </div>
                  {progSec > 30 && !watched && (
                    <span className="text-[8.5px] text-emerald-400/70 font-['Cairo'] font-bold mt-0.5 block">
                      {Math.floor(progSec / 60)}:{String(Math.floor(progSec % 60)).padStart(2, "0")} ▶
                    </span>
                  )}
                </div>

                {/* Eye toggle + Play button */}
                <div className="shrink-0 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); toggleWatched(ep.number); }}
                    aria-label={watched ? `إلغاء مشاهدة الحلقة ${ep.number}` : `تحديد الحلقة ${ep.number} كمشاهدة`}
                    className={`w-8 h-8 rounded-xl flex items-center justify-center border transition-all active:scale-90 ${
                      watched
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                        : "bg-white/5 border-white/10 text-white/35 hover:text-white/60"
                    }`}
                  >
                    {watched ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                  </button>
                  <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                    style={{ background: "rgba(16,185,129,0.10)", border: "1px solid rgba(16,185,129,0.22)" }}>
                    <Play className="w-3.5 h-3.5 text-emerald-400 fill-emerald-400" />
                  </div>
                </div>
              </motion.div>
            );
          })
        )}
      </div>
    </main>
    <AppOnlyEpisodeDialog
      open={exclusiveEpisode !== null}
      episodeLabel={`الحلقة ${exclusiveEpisode ?? ""}`}
      onClose={() => setExclusiveEpisode(null)}
    />
    </>
  );
}

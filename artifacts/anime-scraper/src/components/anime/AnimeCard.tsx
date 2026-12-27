import { memo, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Star, Film } from "lucide-react";
import { animeHref } from "@/lib/animeLink";

export interface AnimeCardItem {
  id: number;
  idSource?: string;
  title: { romaji: string; english?: string; native?: string };
  title_ar?: string;
  coverImage?: { extraLarge?: string; large?: string; medium?: string };
  averageScore?: number;
  episodes?: number;
  seasonYear?: number;
  format?: string;
}

function AnimeCardInner({
  anime,
  href,
  subtitle,
  badgeText,
  eager = false,
}: {
  anime: AnimeCardItem;
  href?: string;
  subtitle?: string;
  badgeText?: string;
  eager?: boolean;
}) {
  const candidates = useMemo(() => {
    const urls = [
      anime.coverImage?.large,
      anime.coverImage?.extraLarge,
      anime.coverImage?.medium,
    ].filter((u): u is string => typeof u === "string" && u.trim().length > 0);
    return Array.from(new Set(urls));
  }, [anime.coverImage?.large, anime.coverImage?.extraLarge, anime.coverImage?.medium]);

  const [srcIdx, setSrcIdx] = useState(0);
  const candidatesKey = candidates.join("|");
  useEffect(() => {
    setSrcIdx(0);
  }, [candidatesKey]);

  const cover = candidates[srcIdx] || "";
  const primaryTitle =
    anime.title_ar || anime.title?.english || anime.title?.romaji || "";
  const secondaryTitle =
    subtitle ||
    (anime.title_ar && (anime.title?.english || anime.title?.romaji)
      ? anime.title?.english || anime.title?.romaji
      : anime.seasonYear
        ? String(anime.seasonYear)
        : "");
  const score = anime.averageScore ? (anime.averageScore / 10).toFixed(1) : null;

  return (
    <Link href={href || animeHref(anime)} className="group block focus:outline-none">
      <div
        className="relative aspect-[2/3] w-full rounded-xl overflow-hidden border"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {cover ? (
          <img
            src={cover}
            alt={primaryTitle}
            loading={eager ? "eager" : "lazy"}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setSrcIdx((i) => i + 1)}
            className="w-full h-full object-cover md:transition-transform md:duration-200 md:group-hover:scale-[1.03]"
          />
        ) : (
          <div
            className="w-full h-full flex flex-col items-center justify-center gap-2 p-3 text-center"
            style={{ backgroundColor: "var(--bg-elevated)" }}
          >
            <Film className="w-7 h-7 opacity-40" style={{ color: "var(--text-muted)" }} />
            <span
              className="text-[11px] font-bold line-clamp-3 leading-snug"
              style={{ color: "var(--text-secondary)" }}
            >
              {primaryTitle}
            </span>
          </div>
        )}

        {score && (
          <div
            className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-black/80 text-[11px] font-bold flex items-center gap-1 tabular-nums"
            style={{ color: "#FBBF24" }}
          >
            <Star className="w-3 h-3 fill-current" />
            <span>{score}</span>
          </div>
        )}

        {badgeText && (
          <div
            className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-bold text-white"
            style={{ backgroundColor: "var(--accent-btn)" }}
          >
            {badgeText}
          </div>
        )}
      </div>

      {/* Title cleanly BELOW poster — zero dark gradient obscuring artwork */}
      <div className="pt-2 px-0.5 text-right">
        <h3
          className="text-[13px] sm:text-[13.5px] font-bold leading-snug line-clamp-2"
          style={{ color: "var(--text-main)" }}
        >
          {primaryTitle}
        </h3>
        {secondaryTitle && (
          <p
            className="mt-0.5 text-[11.5px] truncate tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            {secondaryTitle}
          </p>
        )}
      </div>
    </Link>
  );
}

const AnimeCard = memo(AnimeCardInner);
export default AnimeCard;

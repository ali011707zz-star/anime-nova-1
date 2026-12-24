/**
 * روابط الأنمي مع الحفاظ على مصدر الـ id غير AniList.
 *
 * أثناء انقطاع AniList تُبنى بعض القوائم من Jikan (MAL) أو Kitsu، وتأتي
 * بطاقات أخرى من كتالوج AnimeSlayer؛ عندها تكون قيمة anime.id هي MAL id
 * أو Kitsu id أو AnimeSlayer id وليست AniList id. بدون تمييز المصدر،
 * صفحات التفاصيل/الحلقات/المشاهدة كانت تعامل الرقم كأنه AniList id
 * فتقول «لم يتم العثور» أو تفتح أنمي مختلفاً بتطابق رقمي عشوائي.
 * لذلك تمرَّر src/title/english/cover/episodes في كل رابط خارجي،
 * وتُحلّ mal/kitsu عبر meta-by-id وanslayer بالاسم.
 */
export type ExternalIdSource = "mal" | "kitsu" | "anslayer";

export function isExternalIdSource(value: unknown): value is ExternalIdSource {
  return value === "mal" || value === "kitsu" || value === "anslayer";
}

export interface AnimeLinkInput {
  id: number | string;
  idSource?: string | null;
  title?: string | { romaji?: string | null; english?: string | null; native?: string | null } | null;
  cover?: string | null;
  coverImage?: { large?: string | null; extraLarge?: string | null; medium?: string | null } | null;
  episodes?: number | null;
  format?: string | null;
}

function externalParams(anime: AnimeLinkInput): URLSearchParams | null {
  if (!isExternalIdSource(anime.idSource)) return null;
  const romaji = typeof anime.title === "string" ? anime.title : anime.title?.romaji || "";
  const english = typeof anime.title === "string" ? "" : anime.title?.english || "";
  const cover = anime.cover || anime.coverImage?.large || anime.coverImage?.extraLarge || anime.coverImage?.medium || "";
  const q = new URLSearchParams({ src: anime.idSource });
  if (romaji) q.set("title", romaji);
  if (english && english !== romaji) q.set("english", english);
  if (cover) q.set("cover", cover);
  if (anime.episodes && anime.episodes > 0) q.set("episodes", String(anime.episodes));
  return q;
}

export function animeHref(anime: AnimeLinkInput): string {
  const q = externalParams(anime);
  return q ? `/anime/${anime.id}?${q.toString()}` : `/anime/${anime.id}`;
}

export function episodesHref(anime: AnimeLinkInput): string {
  const q = externalParams(anime);
  return q ? `/episodes/${anime.id}?${q.toString()}` : `/episodes/${anime.id}`;
}

export function watchHref(anime: AnimeLinkInput, ep = 1): string {
  const romaji = typeof anime.title === "string" ? anime.title : anime.title?.romaji || "";
  const english = typeof anime.title === "string" ? "" : anime.title?.english || "";
  const cover = anime.cover || anime.coverImage?.large || anime.coverImage?.extraLarge || anime.coverImage?.medium || "";
  const q = new URLSearchParams({ anime: String(anime.id), ep: String(ep) });
  // الرقم الخارجي لا يُكتب أبداً في anilistId؛ Watch يشتق anilistId=0 منه.
  if (isExternalIdSource(anime.idSource)) q.set("src", anime.idSource);
  if (romaji) q.set("title", romaji);
  if (english) q.set("english", english);
  if (cover) q.set("cover", cover);
  if (anime.episodes && anime.episodes > 0 && anime.episodes < 990) {
    q.set("totalEps", String(anime.episodes));
    q.set("episodes", String(anime.episodes));
  }
  if (anime.format) q.set("format", anime.format);
  return `/watch?${q.toString()}`;
}

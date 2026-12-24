import { useEffect, useState } from "react";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";

export interface PartyMember {
  id: string;
  name: string;
  isHost: boolean;
}

export interface PartyMessage {
  id: string;
  system?: boolean;
  memberId: string;
  name: string;
  text: string;
  createdAt: number;
}

export interface PartyRoomState {
  playing: boolean;
  positionSec: number;
  episodeNumber: number | null;
  chapterSlug: string | null;
  chapterLabel: string | null;
  scrollPct: number;
  updatedAt: number;
}

export interface PartyNavParams {
  anime?: string;
  anilistId?: string;
  title?: string;
  english?: string;
  titleAr?: string;
  cover?: string;
  format?: string;
  totalEps?: string;
  year?: string;
  native?: string;
  anslayerId?: string;
  awAnimeId?: string;
  awSeries?: string;
  src?: string;
  source?: string;
  mangaId?: string;
}

export interface PartyRoom {
  code: string;
  mode: "anime" | "manga";
  mediaId: string;
  title: string;
  cover?: string;
  navParams?: PartyNavParams;
  hostId: string;
  version: number;
  state: PartyRoomState;
  members: PartyMember[];
  messages: PartyMessage[];
}

export interface PartyRoomPreview {
  code: string;
  mode: "anime" | "manga";
  mediaId: string;
  title: string;
  cover?: string;
  navParams?: PartyNavParams;
  hostName: string;
  membersCount: number;
  maxMembers: number;
  state: PartyRoomState;
}

export interface ActivePartySession {
  code: string;
  memberId: string;
  isHost: boolean;
  room: PartyRoom;
}

type Listener = (session: ActivePartySession | null) => void;

let currentSession: ActivePartySession | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const fn of listeners) {
    try {
      fn(currentSession);
    } catch {
      /* ignore */
    }
  }
}

export function getActivePartySession(): ActivePartySession | null {
  return currentSession;
}

export function setActivePartySession(
  next: ActivePartySession | null | ((prev: ActivePartySession | null) => ActivePartySession | null)
): void {
  currentSession = typeof next === "function" ? next(currentSession) : next;
  emit();
}

export function subscribePartySession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useActivePartySession(): ActivePartySession | null {
  const [session, setSession] = useState<ActivePartySession | null>(currentSession);
  useEffect(() => {
    setSession(currentSession);
    return subscribePartySession(setSession);
  }, []);
  return session;
}

export function cleanPartyDigits(raw: string): string {
  const normalized = String(raw || "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  return normalized.replace(/\D+/g, "").slice(0, 6);
}

export function formatPartyCode(raw: string): string {
  const clean = cleanPartyDigits(raw);
  // NEVER split into two groups ("123 456"): inside this RTL app (and RTL
  // chat apps when shared) the groups visually swap to "456 123", so hosts
  // shared a code that did not exist. One digit token + LTR isolate marks
  // keeps the order identical everywhere; cleanPartyDigits strips the marks
  // when the code is pasted back into the join field.
  return clean ? `\u2066${clean}\u2069` : clean;
}

export function isSamePartyMedia(
  room: Pick<PartyRoom, "mode" | "mediaId" | "navParams">,
  currentMode: "anime" | "manga",
  currentMediaId: string
): boolean {
  if (room.mode !== currentMode) return false;
  const target = String(room.mediaId || "").trim().toLowerCase();
  const cur = String(currentMediaId || "").trim().toLowerCase();
  if (target && cur && target === cur) return true;
  const nav = room.navParams || {};
  const candidates = [nav.anilistId, nav.anime, nav.awSeries, nav.mangaId]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  return Boolean(cur && candidates.includes(cur));
}

export function buildPartyNavigationTarget(
  room: Pick<PartyRoom, "mode" | "mediaId" | "title" | "cover" | "navParams" | "state">
): { pathname: string; params?: Record<string, string> } | string {
  const nav = room.navParams || {};
  if (room.mode === "manga") {
    const id = nav.mangaId || room.mediaId;
    const params: Record<string, string> = {
      id: String(id || ""),
      title: nav.title || room.title || "مانجا",
    };
    if (nav.cover || room.cover) params.cover = nav.cover || room.cover || "";
    if (nav.source) params.source = nav.source;
    if (room.state?.chapterSlug) params.jumpChapter = room.state.chapterSlug;
    return { pathname: "/manga/[id]", params };
  }

  const ep = Math.max(1, Number(room.state?.episodeNumber || 1));
  const q = new URLSearchParams();
  if (nav.awSeries) {
    q.set("awSeries", nav.awSeries);
    q.set("ep", String(ep));
  } else {
    q.set("anime", nav.anime || nav.anilistId || room.mediaId);
    q.set("ep", String(ep));
  }
  if (nav.anilistId) q.set("anilistId", nav.anilistId);
  if (nav.src) q.set("src", nav.src);
  if (nav.title || room.title) q.set("title", nav.title || room.title);
  if (nav.english) q.set("english", nav.english);
  if (nav.titleAr) q.set("titleAr", nav.titleAr);
  if (nav.cover || room.cover) q.set("cover", nav.cover || room.cover || "");
  if (nav.format) q.set("format", nav.format);
  if (nav.totalEps) q.set("totalEps", nav.totalEps);
  if (nav.year) q.set("year", nav.year);
  if (nav.native) q.set("native", nav.native);
  if (nav.anslayerId) q.set("anslayerId", nav.anslayerId);
  if (nav.awAnimeId) q.set("awAnimeId", nav.awAnimeId);
  return `/watch?${q.toString()}`;
}

export async function leaveActivePartyRoom(): Promise<void> {
  const cur = currentSession;
  setActivePartySession(null);
  if (!cur) return;
  try {
    const base = getBaseUrl();
    await secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/leave`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memberId: cur.memberId }),
    });
  } catch {
    /* ignore */
  }
}

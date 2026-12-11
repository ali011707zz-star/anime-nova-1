/**
 * Ultra-lightweight in-memory Watch & Read Party room store.
 * Designed for near-zero VPS overhead:
 * - Zero database reads/writes
 * - Simple 6-digit numeric room codes (100000-999999)
 * - Stores sanitized navigation params so guests auto-open the exact anime/episode or manga/chapter
 * - Strict hard caps on total rooms, members per room, chat history, and payload size
 * - Automatic eviction of idle rooms and stale members
 */

const ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const PARTY_LIMITS = {
  MAX_ROOMS: 80,
  MAX_MEMBERS_PER_ROOM: 12,
  MAX_MESSAGES_PER_ROOM: 50,
  ROOM_IDLE_TTL_MS: 30 * 60 * 1000,
  // Host often backgrounds the app to send the code to a friend; 55s killed
  // the room before the guest could join. 5 min of silence = really gone.
  MEMBER_STALE_TTL_MS: 5 * 60 * 1000,
  // A room whose members all went silent stays joinable this long (guest
  // arriving late resurrects it as host) instead of dying with the host.
  EMPTY_ROOM_TTL_MS: 15 * 60 * 1000,
  // Remember recently-ended codes so errors can honestly say "ended"
  // instead of the ambiguous "wrong code or ended".
  ENDED_CODE_TTL_MS: 30 * 60 * 1000,
  CHAT_RATE_LIMIT_MS: 900,
  MAX_CHAT_LENGTH: 240,
  MAX_NAME_LENGTH: 32,
};

const ALLOWED_NAV_KEYS = [
  "anime",
  "anilistId",
  "title",
  "english",
  "titleAr",
  "cover",
  "format",
  "totalEps",
  "year",
  "native",
  "anslayerId",
  "awAnimeId",
  "awSeries",
  "source",
  "mangaId",
];

function sanitizeText(value, maxLen) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizeRoomCode(rawCode) {
  return String(rawCode ?? "")
    .replace(/[\s-]+/g, "")
    .trim()
    .toUpperCase()
    .slice(0, 10);
}

function generateId(len = 10) {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  }
  return out;
}

function generateNumericCode(len = 6) {
  const first = 1 + Math.floor(Math.random() * 9); // 1-9 (never starts with 0)
  let out = String(first);
  for (let i = 1; i < len; i++) {
    out += String(Math.floor(Math.random() * 10));
  }
  return out;
}

function sanitizeNavParams(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const k of ALLOWED_NAV_KEYS) {
    const v = raw[k];
    if (v === undefined || v === null) continue;
    const maxLen = k === "cover" ? 500 : 180;
    const clean = sanitizeText(v, maxLen);
    if (clean) out[k] = clean;
  }
  return out;
}

export function createPartyRoomStore(overrides = {}) {
  const limits = { ...PARTY_LIMITS, ...overrides };
  /** @type {Map<string, any>} */
  const rooms = new Map();
  /** @type {Map<string, number>} code -> when it ended */
  const endedCodes = new Map();

  function markEnded(code, now) {
    endedCodes.set(code, now);
    if (endedCodes.size > 500) {
      for (const [c, at] of endedCodes) {
        if (now - at > limits.ENDED_CODE_TTL_MS || endedCodes.size > 500) endedCodes.delete(c);
        if (endedCodes.size <= 500) break;
      }
    }
  }

  function notFoundError(code, now) {
    const endedAt = endedCodes.get(code);
    if (endedAt && now - endedAt <= limits.ENDED_CODE_TTL_MS) {
      return { ok: false, status: 404, error: "انتهت هذه الغرفة، اطلب من صديقك إنشاء غرفة جديدة وإرسال كودها" };
    }
    return { ok: false, status: 404, error: "كود الغرفة غير صحيح، تأكد من الأرقام الستة وحاول مجدداً" };
  }

  // Older app versions displayed the code as two groups ("123 456") inside an
  // RTL screen, so it visually read as "456 123" and hosts shared the swapped
  // halves. Accept the half-swapped form when no exact room matches.
  function resolveRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const exact = rooms.get(code);
    if (exact) return exact;
    if (/^\d{6}$/.test(code)) {
      const swapped = code.slice(3) + code.slice(0, 3);
      const room = rooms.get(swapped);
      if (room) return room;
    }
    return null;
  }

  function pushSystemMsg(room, text, now) {
    room.messages.push({
      id: generateId(8),
      system: true,
      memberId: "system",
      name: "النظام",
      text,
      createdAt: now,
    });
    if (room.messages.length > limits.MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - limits.MAX_MESSAGES_PER_ROOM);
    }
  }

  function pruneStale(now = Date.now()) {
    for (const [code, room] of rooms.entries()) {
      let changed = false;
      for (const [mId, member] of room.members.entries()) {
        if (now - member.lastSeenAt > limits.MEMBER_STALE_TTL_MS) {
          room.members.delete(mId);
          changed = true;
        }
      }
      const idleFor = now - room.lastActivityAt;
      if (
        idleFor > limits.ROOM_IDLE_TTL_MS ||
        (room.members.size === 0 && idleFor > limits.EMPTY_ROOM_TTL_MS)
      ) {
        rooms.delete(code);
        markEnded(code, now);
        continue;
      }
      if (changed) {
        if (!room.members.has(room.hostId)) {
          const nextHost = room.members.values().next().value;
          if (nextHost) {
            room.hostId = nextHost.id;
            pushSystemMsg(room, `أصبح ${nextHost.name} مضيف الغرفة`, now);
          }
        }
        room.version += 1;
      }
    }
  }

  function serializeRoom(room) {
    return {
      code: room.code,
      mode: room.mode,
      mediaId: room.mediaId,
      title: room.title,
      cover: room.cover,
      navParams: { ...(room.navParams || {}) },
      hostId: room.hostId,
      version: room.version,
      createdAt: room.createdAt,
      state: { ...room.state },
      members: Array.from(room.members.values()).map((m) => ({
        id: m.id,
        name: m.name,
        isHost: m.id === room.hostId,
      })),
      messages: room.messages.slice(-limits.MAX_MESSAGES_PER_ROOM),
    };
  }

  function createRoom(input, now = Date.now()) {
    pruneStale(now);
    if (rooms.size >= limits.MAX_ROOMS) {
      return { ok: false, status: 503, error: "الغرف ممتلئة حالياً، حاول بعد قليل" };
    }
    const mode = input?.mode === "manga" ? "manga" : "anime";
    const mediaId = sanitizeText(input?.mediaId, 160);
    if (!mediaId) {
      return { ok: false, status: 400, error: "معرّف العمل مطلوب لإنشاء الغرفة" };
    }
    const hostName = sanitizeText(input?.memberName || "مستخدم", limits.MAX_NAME_LENGTH) || "مستخدم";
    const title = sanitizeText(input?.title || "", 120);
    const cover = sanitizeText(input?.cover || "", 500);
    const navParams = sanitizeNavParams(input?.navParams);

    let code = "";
    for (let attempt = 0; attempt < 30; attempt++) {
      const candidate = generateNumericCode(6);
      if (!rooms.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      return { ok: false, status: 503, error: "تعذر توليد كود غرفة حالياً" };
    }

    const memberId = generateId(12);
    const initialState = {
      playing: Boolean(input?.playing),
      positionSec: Math.max(0, Number(input?.positionSec) || 0),
      episodeNumber: input?.episodeNumber != null ? Math.max(1, Math.floor(Number(input.episodeNumber) || 1)) : null,
      chapterSlug: input?.chapterSlug ? sanitizeText(input.chapterSlug, 180) : null,
      chapterLabel: input?.chapterLabel ? sanitizeText(input.chapterLabel, 60) : null,
      scrollPct: Math.max(0, Math.min(100, Number(input?.scrollPct) || 0)),
      updatedAt: now,
    };

    const room = {
      code,
      mode,
      mediaId,
      title,
      cover,
      navParams,
      hostId: memberId,
      version: 1,
      createdAt: now,
      lastActivityAt: now,
      state: initialState,
      members: new Map([
        [memberId, { id: memberId, name: hostName, lastSeenAt: now, lastChatAt: 0 }],
      ]),
      messages: [
        {
          id: generateId(8),
          system: true,
          memberId: "system",
          name: "النظام",
          text: `أنشأ ${hostName} غرفة ${mode === "manga" ? "قراءة" : "مشاهدة"} مشتركة`,
          createdAt: now,
        },
      ],
    };

    rooms.set(code, room);
    return { ok: true, code, memberId, room: serializeRoom(room) };
  }

  function previewRoom(rawCode, now = Date.now()) {
    pruneStale(now);
    const room = resolveRoom(rawCode);
    if (!room) {
      return notFoundError(normalizeRoomCode(rawCode), now);
    }
    const host = room.members.get(room.hostId);
    return {
      ok: true,
      preview: {
        code: room.code,
        mode: room.mode,
        mediaId: room.mediaId,
        title: room.title,
        cover: room.cover,
        navParams: { ...(room.navParams || {}) },
        hostName: host?.name || "المضيف",
        membersCount: room.members.size,
        maxMembers: limits.MAX_MEMBERS_PER_ROOM,
        state: { ...room.state },
      },
    };
  }

  function joinRoom(rawCode, rawMemberName, now = Date.now()) {
    pruneStale(now);
    const room = resolveRoom(rawCode);
    if (!room) {
      return notFoundError(normalizeRoomCode(rawCode), now);
    }
    const code = room.code;
    if (room.members.size >= limits.MAX_MEMBERS_PER_ROOM) {
      return { ok: false, status: 409, error: "الغرفة ممتلئة (الحد الأقصى 12 عضواً)" };
    }
    const name = sanitizeText(rawMemberName || "ضيف", limits.MAX_NAME_LENGTH) || "ضيف";
    const memberId = generateId(12);
    // Resurrecting an empty (host went silent) room: joiner becomes host.
    if (room.members.size === 0) room.hostId = memberId;
    room.members.set(memberId, { id: memberId, name, lastSeenAt: now, lastChatAt: 0 });
    pushSystemMsg(room, `انضم ${name} إلى الغرفة`, now);
    room.lastActivityAt = now;
    room.version += 1;
    return { ok: true, code, memberId, room: serializeRoom(room) };
  }

  function getRoomState(rawCode, memberId, sinceVersion = 0, now = Date.now()) {
    pruneStale(now);
    const room = resolveRoom(rawCode);
    if (!room) {
      return { ok: false, status: 404, error: "انتهت الغرفة" };
    }
    if (memberId && room.members.has(memberId)) {
      room.members.get(memberId).lastSeenAt = now;
      room.lastActivityAt = now;
    }
    if (Number(sinceVersion) > 0 && Number(sinceVersion) === room.version) {
      return { ok: true, unchanged: true, version: room.version, serverNow: now };
    }
    return { ok: true, unchanged: false, version: room.version, serverNow: now, room: serializeRoom(room) };
  }

  function syncRoomState(rawCode, memberId, patch, now = Date.now()) {
    pruneStale(now);
    const room = resolveRoom(rawCode);
    if (!room) {
      return { ok: false, status: 404, error: "الغرفة غير موجودة" };
    }
    const member = room.members.get(memberId);
    if (!member) {
      return { ok: false, status: 403, error: "لست عضواً في هذه الغرفة" };
    }
    member.lastSeenAt = now;
    if (room.hostId !== memberId) {
      return { ok: false, status: 403, error: "فقط مضيف الغرفة يمكنه التحكم بالمزامنة" };
    }

    const prevEpisode = room.state.episodeNumber;
    const prevChapterSlug = room.state.chapterSlug;

    if (typeof patch?.playing === "boolean") {
      room.state.playing = patch.playing;
    }
    if (patch?.positionSec != null && Number.isFinite(Number(patch.positionSec))) {
      room.state.positionSec = Math.max(0, Number(patch.positionSec));
    }
    if (patch?.episodeNumber != null && Number.isFinite(Number(patch.episodeNumber))) {
      const nextEp = Math.max(1, Math.floor(Number(patch.episodeNumber)));
      room.state.episodeNumber = nextEp;
      if (prevEpisode != null && nextEp !== prevEpisode) {
        pushSystemMsg(room, `انتقل المضيف إلى الحلقة ${nextEp}`, now);
      }
    }
    if (typeof patch?.chapterSlug === "string" && patch.chapterSlug.trim()) {
      const nextSlug = sanitizeText(patch.chapterSlug, 180);
      room.state.chapterSlug = nextSlug;
      if (typeof patch?.chapterLabel === "string" && patch.chapterLabel.trim()) {
        room.state.chapterLabel = sanitizeText(patch.chapterLabel, 60);
      }
      if (prevChapterSlug && nextSlug !== prevChapterSlug) {
        pushSystemMsg(room, `انتقل المضيف إلى ${room.state.chapterLabel || "فصل جديد"}`, now);
      }
    } else if (typeof patch?.chapterLabel === "string" && patch.chapterLabel.trim()) {
      room.state.chapterLabel = sanitizeText(patch.chapterLabel, 60);
    }
    if (patch?.scrollPct != null && Number.isFinite(Number(patch.scrollPct))) {
      room.state.scrollPct = Math.max(0, Math.min(100, Number(patch.scrollPct)));
    }
    if (patch?.navParams && typeof patch.navParams === "object") {
      room.navParams = { ...(room.navParams || {}), ...sanitizeNavParams(patch.navParams) };
    }
    room.state.updatedAt = now;
    room.lastActivityAt = now;
    room.version += 1;
    return { ok: true, version: room.version, state: { ...room.state } };
  }

  function postChat(rawCode, memberId, rawText, now = Date.now()) {
    pruneStale(now);
    const room = resolveRoom(rawCode);
    if (!room) {
      return { ok: false, status: 404, error: "الغرفة غير موجودة" };
    }
    const member = room.members.get(memberId);
    if (!member) {
      return { ok: false, status: 403, error: "لست عضواً في هذه الغرفة" };
    }
    member.lastSeenAt = now;
    if (now - member.lastChatAt < limits.CHAT_RATE_LIMIT_MS) {
      return { ok: false, status: 429, error: "مهلاً، انتظر لحظة قبل إرسال رسالة أخرى" };
    }
    const text = sanitizeText(rawText, limits.MAX_CHAT_LENGTH);
    if (!text) {
      return { ok: false, status: 400, error: "الرسالة فارغة" };
    }
    member.lastChatAt = now;
    const msg = {
      id: generateId(8),
      memberId,
      name: member.name,
      text,
      createdAt: now,
    };
    room.messages.push(msg);
    if (room.messages.length > limits.MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - limits.MAX_MESSAGES_PER_ROOM);
    }
    room.lastActivityAt = now;
    room.version += 1;
    return { ok: true, version: room.version, message: msg };
  }

  function leaveRoom(rawCode, memberId, now = Date.now()) {
    const room = resolveRoom(rawCode);
    const code = room ? room.code : normalizeRoomCode(rawCode);
    if (!room) return { ok: true, closed: true };
    const member = room.members.get(memberId);
    if (member) {
      room.members.delete(memberId);
      if (room.members.size === 0) {
        rooms.delete(code);
        markEnded(code, now);
        return { ok: true, closed: true };
      }
      pushSystemMsg(room, `غادر ${member.name} الغرفة`, now);
      if (room.hostId === memberId) {
        const nextHost = room.members.values().next().value;
        if (nextHost) {
          room.hostId = nextHost.id;
          pushSystemMsg(room, `أصبح ${nextHost.name} مضيف الغرفة`, now);
        }
      }
      room.lastActivityAt = now;
      room.version += 1;
    }
    return { ok: true, closed: false };
  }

  // Persistence across API restarts/deploys: rooms used to vanish whenever
  // the process restarted, stranding guests with a valid-looking code.
  function snapshot() {
    return {
      savedAt: Date.now(),
      rooms: Array.from(rooms.values()).map((r) => ({
        ...r,
        members: Array.from(r.members.values()),
      })),
      endedCodes: Array.from(endedCodes.entries()),
    };
  }

  function restore(data, now = Date.now()) {
    if (!data || !Array.isArray(data.rooms)) return 0;
    let restored = 0;
    for (const r of data.rooms) {
      if (!r || !/^\d{6}$/.test(String(r.code || ""))) continue;
      if (now - (r.lastActivityAt || 0) > limits.ROOM_IDLE_TTL_MS) continue;
      const members = new Map(
        (Array.isArray(r.members) ? r.members : [])
          .filter((m) => m && m.id)
          .map((m) => [m.id, m])
      );
      rooms.set(r.code, { ...r, members });
      restored += 1;
    }
    for (const [code, at] of Array.isArray(data.endedCodes) ? data.endedCodes : []) {
      if (now - at <= limits.ENDED_CODE_TTL_MS) endedCodes.set(code, at);
    }
    pruneStale(now);
    return restored;
  }

  function getStats() {
    let totalMembers = 0;
    for (const r of rooms.values()) totalMembers += r.members.size;
    return { activeRooms: rooms.size, totalMembers, limits };
  }

  return {
    createRoom,
    previewRoom,
    joinRoom,
    getRoomState,
    syncRoomState,
    postChat,
    leaveRoom,
    pruneStale,
    getStats,
    snapshot,
    restore,
  };
}

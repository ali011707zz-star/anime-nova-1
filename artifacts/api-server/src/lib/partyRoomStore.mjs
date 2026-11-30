/**
 * Ultra-lightweight in-memory Watch & Read Party room store.
 * Designed for near-zero VPS overhead:
 * - Zero database reads/writes
 * - Strict hard caps on total rooms, members per room, chat history, and payload size
 * - Automatic eviction of idle rooms and stale members
 */

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const PARTY_LIMITS = {
  MAX_ROOMS: 80,
  MAX_MEMBERS_PER_ROOM: 12,
  MAX_MESSAGES_PER_ROOM: 50,
  ROOM_IDLE_TTL_MS: 15 * 60 * 1000,
  MEMBER_STALE_TTL_MS: 45 * 1000,
  CHAT_RATE_LIMIT_MS: 900,
  MAX_CHAT_LENGTH: 240,
  MAX_NAME_LENGTH: 32,
};

function sanitizeText(value, maxLen) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function generateId(len = 10) {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return out;
}

export function createPartyRoomStore(overrides = {}) {
  const limits = { ...PARTY_LIMITS, ...overrides };
  /** @type {Map<string, any>} */
  const rooms = new Map();

  function pruneStale(now = Date.now()) {
    for (const [code, room] of rooms.entries()) {
      let changed = false;
      for (const [mId, member] of room.members.entries()) {
        if (now - member.lastSeenAt > limits.MEMBER_STALE_TTL_MS) {
          room.members.delete(mId);
          changed = true;
        }
      }

      if (room.members.size === 0 || now - room.lastActivityAt > limits.ROOM_IDLE_TTL_MS) {
        rooms.delete(code);
        continue;
      }

      if (changed) {
        if (!room.members.has(room.hostId)) {
          const nextHost = room.members.values().next().value;
          if (nextHost) {
            room.hostId = nextHost.id;
            room.messages.push({
              id: generateId(8),
              system: true,
              memberId: "system",
              name: "النظام",
              text: `أصبح ${nextHost.name} مضيف الغرفة`,
              createdAt: now,
            });
            if (room.messages.length > limits.MAX_MESSAGES_PER_ROOM) {
              room.messages.splice(0, room.messages.length - limits.MAX_MESSAGES_PER_ROOM);
            }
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

    let code = "";
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = generateId(6);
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
      positionSec: Number.isFinite(Number(input?.positionSec)) ? Math.max(0, Number(input.positionSec)) : 0,
      episodeNumber: input?.episodeNumber != null && Number.isFinite(Number(input.episodeNumber))
        ? Math.max(1, Math.floor(Number(input.episodeNumber)))
        : null,
      chapterSlug: sanitizeText(input?.chapterSlug || "", 180) || null,
      chapterLabel: sanitizeText(input?.chapterLabel || "", 60) || null,
      scrollPct: Number.isFinite(Number(input?.scrollPct))
        ? Math.max(0, Math.min(100, Number(input.scrollPct)))
        : 0,
      updatedAt: now,
    };

    const room = {
      code,
      mode,
      mediaId,
      title,
      cover,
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
          text: `أنشأ ${hostName} الغرفة`,
          createdAt: now,
        },
      ],
    };

    rooms.set(code, room);
    return { ok: true, code, memberId, room: serializeRoom(room) };
  }

  function joinRoom(rawCode, memberNameInput, now = Date.now()) {
    pruneStale(now);
    const code = sanitizeText(rawCode, 10).toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      return { ok: false, status: 404, error: "كود الغرفة غير صحيح أو انتهت الغرفة" };
    }
    if (room.members.size >= limits.MAX_MEMBERS_PER_ROOM) {
      return { ok: false, status: 409, error: "الغرفة مكتملة العدد حالياً" };
    }

    const name = sanitizeText(memberNameInput || "ضيف", limits.MAX_NAME_LENGTH) || "ضيف";
    const memberId = generateId(12);
    room.members.set(memberId, { id: memberId, name, lastSeenAt: now, lastChatAt: 0 });
    room.lastActivityAt = now;
    room.messages.push({
      id: generateId(8),
      system: true,
      memberId: "system",
      name: "النظام",
      text: `انضم ${name} إلى الغرفة`,
      createdAt: now,
    });
    if (room.messages.length > limits.MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - limits.MAX_MESSAGES_PER_ROOM);
    }
    room.version += 1;

    return { ok: true, code, memberId, room: serializeRoom(room) };
  }

  function getRoomState(rawCode, memberId, sinceVersion = 0, now = Date.now()) {
    pruneStale(now);
    const code = sanitizeText(rawCode, 10).toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      return { ok: false, status: 404, error: "انتهت الغرفة" };
    }

    if (memberId && room.members.has(memberId)) {
      room.members.get(memberId).lastSeenAt = now;
    }

    const since = Number.isFinite(Number(sinceVersion)) ? Number(sinceVersion) : 0;
    if (since > 0 && since === room.version) {
      return { ok: true, unchanged: true, version: room.version, serverNow: now };
    }

    return { ok: true, unchanged: false, version: room.version, serverNow: now, room: serializeRoom(room) };
  }

  function syncRoomState(rawCode, memberId, patch, now = Date.now()) {
    pruneStale(now);
    const code = sanitizeText(rawCode, 10).toUpperCase();
    const room = rooms.get(code);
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

    if (typeof patch?.playing === "boolean") {
      room.state.playing = patch.playing;
    }
    if (patch?.positionSec != null && Number.isFinite(Number(patch.positionSec))) {
      room.state.positionSec = Math.max(0, Number(patch.positionSec));
    }
    if (patch?.episodeNumber != null && Number.isFinite(Number(patch.episodeNumber))) {
      room.state.episodeNumber = Math.max(1, Math.floor(Number(patch.episodeNumber)));
    }
    if (typeof patch?.chapterSlug === "string" && patch.chapterSlug.trim()) {
      room.state.chapterSlug = sanitizeText(patch.chapterSlug, 180);
    }
    if (typeof patch?.chapterLabel === "string" && patch.chapterLabel.trim()) {
      room.state.chapterLabel = sanitizeText(patch.chapterLabel, 60);
    }
    if (patch?.scrollPct != null && Number.isFinite(Number(patch.scrollPct))) {
      room.state.scrollPct = Math.max(0, Math.min(100, Number(patch.scrollPct)));
    }
    room.state.updatedAt = now;
    room.lastActivityAt = now;
    room.version += 1;

    return { ok: true, version: room.version, state: { ...room.state } };
  }

  function postChat(rawCode, memberId, textInput, now = Date.now()) {
    pruneStale(now);
    const code = sanitizeText(rawCode, 10).toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      return { ok: false, status: 404, error: "الغرفة غير موجودة" };
    }
    const member = room.members.get(memberId);
    if (!member) {
      return { ok: false, status: 403, error: "انضم إلى الغرفة أولاً" };
    }
    member.lastSeenAt = now;

    if (now - member.lastChatAt < limits.CHAT_RATE_LIMIT_MS) {
      return { ok: false, status: 429, error: "انتظر ثانية قبل إرسال رسالة أخرى" };
    }

    const text = sanitizeText(textInput, limits.MAX_CHAT_LENGTH);
    if (!text) {
      return { ok: false, status: 400, error: "الرسالة فارغة" };
    }

    member.lastChatAt = now;
    const message = {
      id: generateId(8),
      system: false,
      memberId,
      name: member.name,
      text,
      createdAt: now,
    };
    room.messages.push(message);
    if (room.messages.length > limits.MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - limits.MAX_MESSAGES_PER_ROOM);
    }
    room.lastActivityAt = now;
    room.version += 1;

    return { ok: true, version: room.version, message };
  }

  function leaveRoom(rawCode, memberId, now = Date.now()) {
    const code = sanitizeText(rawCode, 10).toUpperCase();
    const room = rooms.get(code);
    if (!room) return { ok: true };

    const member = room.members.get(memberId);
    room.members.delete(memberId);
    if (room.members.size === 0) {
      rooms.delete(code);
      return { ok: true, closed: true };
    }

    if (member) {
      room.messages.push({
        id: generateId(8),
        system: true,
        memberId: "system",
        name: "النظام",
        text: `غادر ${member.name} الغرفة`,
        createdAt: now,
      });
    }
    if (room.hostId === memberId) {
      const nextHost = room.members.values().next().value;
      if (nextHost) room.hostId = nextHost.id;
    }
    room.lastActivityAt = now;
    room.version += 1;
    return { ok: true, closed: false };
  }

  function getStats() {
    pruneStale();
    let totalMembers = 0;
    for (const room of rooms.values()) totalMembers += room.members.size;
    return { activeRooms: rooms.size, totalMembers, maxRooms: limits.MAX_ROOMS };
  }

  return {
    createRoom,
    joinRoom,
    getRoomState,
    syncRoomState,
    postChat,
    leaveRoom,
    pruneStale,
    getStats,
  };
}

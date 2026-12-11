import test from "node:test";
import assert from "node:assert/strict";
import { createPartyRoomStore, normalizeRoomCode } from "./partyRoomStore.mjs";

test("party room uses 6-digit numeric codes, supports spaced input, previewRoom, navParams, and episode switch", () => {
  const store = createPartyRoomStore({ MAX_ROOMS: 2, MAX_MEMBERS_PER_ROOM: 2, CHAT_RATE_LIMIT_MS: 1000 });
  const t0 = 1_000_000;

  const created = store.createRoom(
    {
      mode: "anime",
      mediaId: "21856",
      title: "My Hero Academia",
      cover: "https://example.com/mha.jpg",
      memberName: "علي",
      episodeNumber: 3,
      playing: true,
      positionSec: 45,
      navParams: { anime: "21856", anilistId: "21856", title: "My Hero Academia", totalEps: "25" },
    },
    t0
  );
  assert.equal(created.ok, true);
  assert.match(created.code, /^[1-9]\d{5}$/);
  assert.equal(created.room.members.length, 1);
  assert.equal(created.room.navParams.anime, "21856");

  // Preview works with spaced numeric code and does NOT join
  const spaced = `${created.code.slice(0, 3)} ${created.code.slice(3)}`;
  assert.equal(normalizeRoomCode(spaced), created.code);
  const preview = store.previewRoom(spaced, t0 + 50);
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.hostName, "علي");
  assert.equal(preview.preview.membersCount, 1);
  assert.equal(preview.preview.state.episodeNumber, 3);
  assert.equal(preview.preview.navParams.totalEps, "25");

  const joined = store.joinRoom(spaced, "أحمد", t0 + 100);
  assert.equal(joined.ok, true);
  assert.equal(joined.room.members.length, 2);

  // Room cap (2 members)
  const third = store.joinRoom(created.code, "سارة", t0 + 200);
  assert.equal(third.ok, false);
  assert.equal(third.status, 409);

  // Only host can sync
  const guestSync = store.syncRoomState(created.code, joined.memberId, { playing: false, positionSec: 90 }, t0 + 300);
  assert.equal(guestSync.ok, false);
  assert.equal(guestSync.status, 403);

  // Host switches episode -> posts system notice and updates episodeNumber
  const hostSync = store.syncRoomState(
    created.code,
    created.memberId,
    { playing: true, positionSec: 0, episodeNumber: 4 },
    t0 + 400
  );
  assert.equal(hostSync.ok, true);
  assert.equal(hostSync.state.episodeNumber, 4);

  const stateAfterSwitch = store.getRoomState(created.code, joined.memberId, 0, t0 + 450);
  assert.equal(stateAfterSwitch.room.state.episodeNumber, 4);
  assert.ok(stateAfterSwitch.room.messages.some((m) => m.system && m.text.includes("الحلقة 4")));

  // Unchanged poll returns lightweight payload
  const pollSame = store.getRoomState(created.code, joined.memberId, hostSync.version, t0 + 500);
  assert.equal(pollSame.ok, true);
  assert.equal(pollSame.unchanged, true);

  // Chat + rate limit
  const msg1 = store.postChat(created.code, joined.memberId, "أهلاً شباب!", t0 + 1500);
  assert.equal(msg1.ok, true);
  const msgTooFast = store.postChat(created.code, joined.memberId, "سريع جداً", t0 + 1800);
  assert.equal(msgTooFast.ok, false);
  assert.equal(msgTooFast.status, 429);

  // Host leaves -> promotes guest
  store.leaveRoom(created.code, created.memberId, t0 + 2000);
  const afterLeave = store.getRoomState(created.code, joined.memberId, 0, t0 + 2100);
  assert.equal(afterLeave.ok, true);
  assert.equal(afterLeave.room.hostId, joined.memberId);

  // Last member leaves -> room deleted immediately
  const closed = store.leaveRoom(created.code, joined.memberId, t0 + 2200);
  assert.equal(closed.closed, true);
  assert.equal(store.getStats().activeRooms, 0);
});

test("party room enforces max rooms cap and idle TTL eviction", () => {
  const store = createPartyRoomStore({ MAX_ROOMS: 1, ROOM_IDLE_TTL_MS: 5000, MEMBER_STALE_TTL_MS: 5000 });
  const t0 = 5_000_000;
  const r1 = store.createRoom({ mode: "manga", mediaId: "solo-leveling", memberName: "علي" }, t0);
  assert.equal(r1.ok, true);
  const r2 = store.createRoom({ mode: "manga", mediaId: "naruto", memberName: "أحمد" }, t0 + 100);
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 503);
  const r3 = store.createRoom({ mode: "manga", mediaId: "naruto", memberName: "أحمد" }, t0 + 6000);
  assert.equal(r3.ok, true);
});

test("half-swapped code from old RTL display still joins, returns canonical code", () => {
  const store = createPartyRoomStore();
  const t0 = 9_000_000;
  const created = store.createRoom({ mode: "anime", mediaId: "1", memberName: "host", episodeNumber: 2 }, t0);
  const swapped = created.code.slice(3) + created.code.slice(0, 3);
  if (swapped !== created.code) {
    const preview = store.previewRoom(swapped, t0 + 100);
    assert.equal(preview.ok, true);
    assert.equal(preview.preview.code, created.code);
    const joined = store.joinRoom(swapped, "guest", t0 + 200);
    assert.equal(joined.ok, true);
    assert.equal(joined.code, created.code);
    assert.equal(joined.room.members.length, 2);
  }
});

test("host silent >55s (sharing code in another app) does not kill room; empty room resurrects", () => {
  const store = createPartyRoomStore();
  const t0 = 20_000_000;
  const created = store.createRoom({ mode: "anime", mediaId: "1", memberName: "host" }, t0);
  // 2 minutes later: old 55s rule deleted the room here
  assert.equal(store.previewRoom(created.code, t0 + 120_000).ok, true);
  // 6 minutes: host pruned as stale, room empty but still joinable, guest becomes host
  const joined = store.joinRoom(created.code, "late guest", t0 + 360_000);
  assert.equal(joined.ok, true);
  assert.equal(joined.room.hostId, joined.memberId);
});

test("ended room vs wrong code get different honest errors; snapshot/restore survives restart", () => {
  const store = createPartyRoomStore();
  const t0 = 30_000_000;
  const created = store.createRoom({ mode: "anime", mediaId: "1", memberName: "host" }, t0);
  const snap = store.snapshot();
  const store2 = createPartyRoomStore();
  assert.equal(store2.restore(JSON.parse(JSON.stringify(snap)), t0 + 60_000), 1);
  assert.equal(store2.previewRoom(created.code, t0 + 61_000).ok, true);
  // host leaves alone -> room ended -> honest ended message
  store.leaveRoom(created.code, created.memberId, t0 + 1000);
  const ended = store.previewRoom(created.code, t0 + 2000);
  assert.equal(ended.ok, false);
  assert.match(ended.error, /انتهت هذه الغرفة/);
  const wrong = store.previewRoom("000001", t0 + 2000);
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /غير صحيح/);
});

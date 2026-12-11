import { Router, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { createPartyRoomStore } from "../lib/partyRoomStore.mjs";

const router = Router();
const store = createPartyRoomStore();

// Rooms survive API restarts/deploys via a tiny JSON snapshot (max 80 rooms).
const snapshotPath = path.resolve(
  process.cwd(),
  "artifacts/api-server/data/party-rooms.json"
);
try {
  const restored = store.restore(JSON.parse(fs.readFileSync(snapshotPath, "utf8")));
  if (restored) console.log(`[party] restored ${restored} room(s) after restart`);
} catch {
  /* first run / no snapshot yet */
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persistSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
      const tmp = `${snapshotPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store.snapshot()));
      fs.renameSync(tmp, snapshotPath);
    } catch {
      /* non-fatal: rooms still work in memory */
    }
  }, 400);
  if (typeof saveTimer.unref === "function") saveTimer.unref();
}

// Lightweight periodic sweep every 2 minutes to ensure zero memory leaks
const sweepTimer = setInterval(() => {
  try {
    store.pruneStale();
    persistSoon();
  } catch {
    /* ignore */
  }
}, 120_000);
if (typeof sweepTimer.unref === "function") sweepTimer.unref();

router.get("/party/stats", (_req: Request, res: Response) => {
  res.json(store.getStats());
});

router.use("/party", (_req, res, next) => { if (_req.method !== "GET") res.on("finish", persistSoon); next(); });

router.post("/party/create", (req: Request, res: Response) => {
  const result = store.createRoom(req.body || {});
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({
    code: result.code,
    memberId: result.memberId,
    room: result.room,
  });
});

router.get("/party/:code/preview", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const result = store.previewRoom(code);
  if (!result.ok) {
    res.status(result.status || 404).json({ error: result.error });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json(result);
});

router.post("/party/:code/join", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const memberName = String(req.body?.memberName || "ضيف");
  const result = store.joinRoom(code, memberName);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({
    code: result.code,
    memberId: result.memberId,
    room: result.room,
  });
});

router.get("/party/:code/state", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const memberId = String(req.query.memberId || "");
  const since = Number(req.query.since || 0);
  const result = store.getRoomState(code, memberId, since);
  if (!result.ok) {
    res.status(result.status || 404).json({ error: result.error });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json(result);
});

router.post("/party/:code/sync", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const memberId = String(req.body?.memberId || "");
  const result = store.syncRoomState(code, memberId, req.body || {});
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json(result);
});

router.post("/party/:code/chat", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const memberId = String(req.body?.memberId || "");
  const text = String(req.body?.text || "");
  const result = store.postChat(code, memberId, text);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json(result);
});

router.post("/party/:code/leave", (req: Request, res: Response) => {
  const code = String(req.params.code || "");
  const memberId = String(req.body?.memberId || "");
  const result = store.leaveRoom(code, memberId);
  res.json(result);
});

export default router;

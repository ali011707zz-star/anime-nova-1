import type { Request, Response, NextFunction } from "express";

type Waiter = { resolve: () => void; req: Request; cancelled: boolean; availability: boolean };

// Heavy extraction / playback requests stay tightly bounded to protect VPS RAM/CPU.
const maxActive = Math.max(1, Number(process.env.SCRAPER_CONCURRENCY || 4));
// Lightweight mode=check availability scans run in their own pool so heavy
// playback extractions never block users from seeing the server list (and vice versa).
const maxAvailabilityActive = Math.max(12, Number(process.env.SCRAPER_AVAILABILITY_CONCURRENCY || 16));
const maxQueued = Math.max(32, Number(process.env.SCRAPER_QUEUE_MAX || 64));

let active = 0, availabilityActive = 0, accepted = 0, rejected = 0, completed = 0, cancelled = 0, peakQueued = 0;
const waiters: Waiter[] = [];
const availabilityWaiters: Waiter[] = [];

export function scraperQueueStats() {
  return {
    active,
    availabilityActive,
    queued: waiters.length + availabilityWaiters.length,
    maxActive,
    maxAvailabilityActive,
    maxQueued,
    accepted,
    rejected,
    completed,
    cancelled,
    peakQueued,
  };
}

export function scraperQueueMiddleware(req: Request, res: Response, next: NextFunction) {
  const queueStartedAt = Date.now();
  const playbackTrace = String(req.query.trace || "");
  const traceQueuedPlayback = req.path.endsWith("/anime/fetch-source")
    && /^[a-z0-9._:-]{1,96}$/i.test(playbackTrace);
  const availability = req.path.endsWith("/anime/sources-stream")
    && String(req.query.mode || "").toLowerCase() === "check";

  let waiter: Waiter;
  const removeWaiter = (queue: Waiter[]) => {
    const index = queue.indexOf(waiter);
    if (index >= 0) queue.splice(index, 1);
  };
  const cancel = () => {
    if (waiter.cancelled) return;
    waiter.cancelled = true;
    removeWaiter(waiters);
    removeWaiter(availabilityWaiters);
    cancelled++;
  };

  const enter = () => {
    if (waiter.cancelled) return;
    res.removeListener("close", cancel);
    if (traceQueuedPlayback) {
      console.info(
        `[playback-trace] id=${playbackTrace} route=fetch-source stage=queue_wait elapsed_ms=${Date.now() - queueStartedAt}`,
      );
    }
    accepted++;
    if (waiter.availability) availabilityActive++;
    else active++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (waiter.availability) availabilityActive = Math.max(0, availabilityActive - 1);
      else active = Math.max(0, active - 1);
      completed++;
      dispatch();
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };

  waiter = { resolve: enter, req, cancelled: false, availability };

  const dispatch = () => {
    while (active < maxActive && waiters.length) {
      const candidate = waiters.shift()!;
      if (!candidate.cancelled) candidate.resolve();
    }
    while (availabilityActive < maxAvailabilityActive && availabilityWaiters.length) {
      const candidate = availabilityWaiters.shift()!;
      if (!candidate.cancelled) candidate.resolve();
    }
  };

  const canEnterImmediately = availability
    ? availabilityActive < maxAvailabilityActive
    : active < maxActive;

  if (canEnterImmediately) {
    enter();
  } else {
    if (waiters.length + availabilityWaiters.length >= maxQueued) {
      rejected++;
      res.setHeader("Retry-After", "3");
      res.status(429).json({
        error: "Scraper queue is busy",
        code: "SCRAPER_QUEUE_FULL",
        retryAfterSeconds: 3,
      });
      return;
    }
    res.once("close", cancel);
    (availability ? availabilityWaiters : waiters).push(waiter);
    const queued = waiters.length + availabilityWaiters.length;
    peakQueued = Math.max(peakQueued, queued);
  }
}

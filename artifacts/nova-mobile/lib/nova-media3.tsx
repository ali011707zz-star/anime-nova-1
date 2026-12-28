import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { requireNativeModule, requireNativeViewManager } from "expo-modules-core";
import { extrapolatePosition } from "@/utils/novaMedia3ProgressLogic.mjs";

export type NovaMedia3Event =
  | "playingChange"
  | "statusChange"
  | "progress"
  | "ended"
  | "playToEnd";

export type NovaMedia3Status = "idle" | "loading" | "readyToPlay" | "error";

type NativePlaybackEvent = {
  state?: "idle" | "loading" | "readyToPlay" | "ended" | "error";
  isPlaying?: boolean;
  currentTime?: number;
  duration?: number;
  bufferedPosition?: number;
  message?: string;
};

export type NovaMedia3ReplaceSource =
  | string
  | {
      uri?: string;
      headers?: Record<string, string>;
      contentType?: "hls" | "progressive";
    };

export type NovaMedia3ReplaceOptions =
  | Record<string, string>
  | {
      headers?: Record<string, string>;
      initialPosition?: number;
      forceReload?: boolean;
    };

export type NovaMedia3ViewProps = {
  sourceUrl?: string;
  sourceHeaders?: string;
  initialPosition?: number;
  command?: string;
  onPlaybackState?: (event: NativePlaybackEvent) => void;
  onProgress?: (event: NativePlaybackEvent) => void;
  onPlayerError?: (event: NativePlaybackEvent) => void;
  style?: unknown;
  contentFit?: "contain" | "cover" | "fill";
  /** Native NovaMedia3View surface; only honoured by APKs that ship it. */
  surfaceType?: "surfaceView" | "textureView";
};

let cachedNativeView: any | null | undefined = undefined;

function getNativeView(): any | null {
  if (Platform.OS !== "android") return null;
  if (cachedNativeView !== undefined) return cachedNativeView;
  try {
    cachedNativeView = requireNativeViewManager<NovaMedia3ViewProps>("NovaMedia3");
  } catch {
    cachedNativeView = null;
  }
  return cachedNativeView;
}

export function isNovaMedia3Available(): boolean {
  return getNativeView() !== null;
}

let cachedSurfaceViewSupport: boolean | undefined = undefined;

/**
 * True only when the installed APK's NovaMedia3 native module advertises
 * the surfaceType prop (SurfaceView inside the in-process player). Older
 * APKs ignore the prop and would stay black on Pad 6 / Note 10, so OTA
 * must keep routing those installs to the isolated player until updated.
 */
export function isNovaMedia3SurfaceViewSupported(): boolean {
  if (Platform.OS !== "android") return false;
  if (cachedSurfaceViewSupport !== undefined) return cachedSurfaceViewSupport;
  try {
    const mod: any = requireNativeModule("NovaMedia3");
    cachedSurfaceViewSupport = Boolean(mod?.supportsSurfaceView);
  } catch {
    cachedSurfaceViewSupport = false;
  }
  return cachedSurfaceViewSupport;
}

function encodeCommand(sequence: number, action: string, value?: number) {
  return `${sequence}:${action}${value === undefined ? "" : `:${value}`}`;
}

function unwrapNativeEvent(event: any): NativePlaybackEvent {
  if (!event || typeof event !== "object") return {};
  return (event.nativeEvent ?? event) as NativePlaybackEvent;
}

function normalizeStatus(state?: NativePlaybackEvent["state"]): NovaMedia3Status {
  if (state === "loading" || state === "readyToPlay" || state === "error") return state;
  return "idle";
}

/**
 * Adapter matching the player surface used by RiftPlayer & RiftPlayerNative.
 * Native callbacks update refs (no synchronous runBlocking bridge getters),
 * while commands are serialized through a single commit queue so back-to-back
 * calls like seek() + play() are never coalesced away by React batching.
 */
export function useNovaMedia3Player(
  initialUrl: string,
  initialHeaders?: Record<string, string>,
  initialPosition = 0,
) {
  const safeInitPos = initialPosition > 5 ? initialPosition : 0;
  const [sourceUrl, setSourceUrl] = useState(initialUrl);
  const [sourceHeaders, setSourceHeaders] = useState(
    JSON.stringify(initialHeaders ?? {}),
  );
  const [initialPositionProp, setInitialPositionProp] = useState(safeInitPos);
  const [surfaceKey, setSurfaceKey] = useState(0);
  const [command, setCommand] = useState("");

  const sourceUrlRef = useRef(initialUrl);
  sourceUrlRef.current = sourceUrl;

  const sequenceRef = useRef(0);
  const commandQueueRef = useRef<string[]>([]);
  const inFlightCommitRef = useRef(false);

  const currentTimeRef = useRef(safeInitPos);
  const pendingSeekGuardRef = useRef<{ target: number; expiresAt: number } | null>(null);
  const progressAnchorRef = useRef<{ pos: number; at: number }>({
    pos: safeInitPos,
    at: Date.now(),
  });
  const durationRef = useRef(0);
  const bufferedRef = useRef(0);
  const playingRef = useRef(false);
  const statusRef = useRef<NovaMedia3Status>(initialUrl ? "loading" : "idle");
  const playbackRateRef = useRef(1);
  const volumeRef = useRef(1);

  const listenersRef = useRef(
    new Map<NovaMedia3Event, Set<(event: any) => void>>(),
  );

  const emit = useCallback((event: NovaMedia3Event, payload: any) => {
    listenersRef.current.get(event)?.forEach((listener) => listener(payload));
  }, []);

  useEffect(() => {
    inFlightCommitRef.current = false;
    if (commandQueueRef.current.length > 0) {
      const nextCmd = commandQueueRef.current.shift()!;
      inFlightCommitRef.current = true;
      setCommand(nextCmd);
    }
  }, [command]);

  const onPlaybackState = useCallback(
    (rawEvent: NativePlaybackEvent) => {
      const event = unwrapNativeEvent(rawEvent);
      const nextStatus = normalizeStatus(event.state);
      const wasPlaying = playingRef.current;
      statusRef.current = nextStatus;

      if (typeof event.currentTime === "number" && Number.isFinite(event.currentTime)) {
        const prevPos = progressAnchorRef.current.pos;
        const moved = Math.abs(event.currentTime - prevPos) > 0.01;
        currentTimeRef.current = event.currentTime;
        if (moved || (!wasPlaying && Boolean(event.isPlaying))) {
          progressAnchorRef.current = { pos: event.currentTime, at: Date.now() };
        }
      }
      if (typeof event.duration === "number" && Number.isFinite(event.duration)) {
        durationRef.current = event.duration;
      }
      if (typeof event.bufferedPosition === "number" && Number.isFinite(event.bufferedPosition)) {
        bufferedRef.current = event.bufferedPosition;
      }
      if (typeof event.isPlaying === "boolean") {
        playingRef.current = event.isPlaying;
      }
      if (event.state === "ended") {
        playingRef.current = false;
      }

      const normalized = {
        ...event,
        status: nextStatus,
        ...(nextStatus === "error"
          ? { error: { message: event.message || "Playback error" } }
          : {}),
      };
      emit("statusChange", normalized);
      emit("playingChange", normalized);
      if (event.state === "ended") {
        emit("ended", normalized);
        emit("playToEnd", normalized);
      }
    },
    [emit],
  );

  const onProgress = useCallback(
    (rawEvent: NativePlaybackEvent) => {
      const event = unwrapNativeEvent(rawEvent);
      if (typeof event.currentTime === "number" && Number.isFinite(event.currentTime)) {
        const guard = pendingSeekGuardRef.current;
        const nowMs = Date.now();
        let acceptNativePos = true;
        if (guard) {
          if (Math.abs(event.currentTime - guard.target) <= 12 || nowMs >= guard.expiresAt) {
            pendingSeekGuardRef.current = null;
          } else {
            acceptNativePos = false;
          }
        }
        if (acceptNativePos) {
          const prevPos = progressAnchorRef.current.pos;
          const moved = Math.abs(event.currentTime - prevPos) > 0.01;
          currentTimeRef.current = event.currentTime;
          if (moved) {
            progressAnchorRef.current = { pos: event.currentTime, at: nowMs };
          }
        }
      }
      if (typeof event.duration === "number" && Number.isFinite(event.duration)) {
        durationRef.current = event.duration;
      }
      if (typeof event.bufferedPosition === "number" && Number.isFinite(event.bufferedPosition)) {
        bufferedRef.current = event.bufferedPosition;
      }
      if (typeof event.isPlaying === "boolean") {
        playingRef.current = event.isPlaying;
      }
      if (event.state === "loading" || event.state === "readyToPlay") {
        statusRef.current = event.state;
      }
      emit("progress", event);
    },
    [emit],
  );

  const onPlayerError = useCallback(
    (rawEvent: NativePlaybackEvent) => {
      const event = unwrapNativeEvent(rawEvent);
      statusRef.current = "error";
      playingRef.current = false;
      emit("statusChange", {
        ...event,
        state: "error",
        status: "error",
        error: { message: event.message || "Playback error" },
      });
    },
    [emit],
  );

  const send = useCallback((action: string, value?: number) => {
    sequenceRef.current += 1;
    const encoded = encodeCommand(sequenceRef.current, action, value);
    if (!inFlightCommitRef.current) {
      inFlightCommitRef.current = true;
      setCommand(encoded);
      return;
    }
    const queue = commandQueueRef.current;
    if (action === "seek" && queue.length > 0 && queue[queue.length - 1].includes(":seek:")) {
      queue[queue.length - 1] = encoded;
    } else {
      queue.push(encoded);
    }
  }, []);

  const readExtrapolatedPosition = useCallback(() => extrapolatePosition({
    anchorPos: progressAnchorRef.current.pos,
    anchorAt: progressAnchorRef.current.at,
    now: Date.now(),
    rate: playbackRateRef.current,
    playing: playingRef.current,
    ready: statusRef.current === "readyToPlay",
    duration: durationRef.current,
  }), []);

  const player = useMemo(() => {
    const api = {
      get currentTime() {
        return readExtrapolatedPosition();
      },
      set currentTime(value: number) {
        const target = Math.max(0, Number.isFinite(value) ? value : 0);
        currentTimeRef.current = target;
        progressAnchorRef.current = { pos: target, at: Date.now() };
        pendingSeekGuardRef.current = { target, expiresAt: Date.now() + 3200 };
        send("seek", target);
      },
      get duration() {
        return durationRef.current;
      },
      get bufferedPosition() {
        return Math.max(bufferedRef.current, currentTimeRef.current);
      },
      get playing() {
        return playingRef.current;
      },
      get status() {
        return statusRef.current;
      },
      get volume() {
        return volumeRef.current;
      },
      set volume(value: number) {
        const next = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
        volumeRef.current = next;
        send("volume", next);
      },
      get playbackRate() {
        return playbackRateRef.current;
      },
      set playbackRate(value: number) {
        const next = Math.max(0.25, Math.min(3, value || 1));
        progressAnchorRef.current = { pos: readExtrapolatedPosition(), at: Date.now() };
        playbackRateRef.current = next;
        send("speed", next);
      },
      preservesPitch: true,
      loop: false,
      play() {
        progressAnchorRef.current = { pos: readExtrapolatedPosition(), at: Date.now() };
        if (statusRef.current === "readyToPlay") playingRef.current = true;
        send("play");
      },
      pause() {
        progressAnchorRef.current = { pos: readExtrapolatedPosition(), at: Date.now() };
        currentTimeRef.current = progressAnchorRef.current.pos;
        playingRef.current = false;
        send("pause");
      },
      replace(next: NovaMedia3ReplaceSource, headersOrOpts?: NovaMedia3ReplaceOptions) {
        const url = typeof next === "string" ? next : String(next?.uri || "");
        const inlineHeaders = typeof next === "object" && next ? next.headers : undefined;
        const isOptsObject =
          headersOrOpts &&
          typeof headersOrOpts === "object" &&
          ("initialPosition" in headersOrOpts || "forceReload" in headersOrOpts || "headers" in headersOrOpts);
        const headers = isOptsObject
          ? ((headersOrOpts as { headers?: Record<string, string> }).headers ?? inlineHeaders)
          : ((headersOrOpts as Record<string, string> | undefined) ?? inlineHeaders);
        const nextInitPos = isOptsObject
          ? Number((headersOrOpts as { initialPosition?: number }).initialPosition) || 0
          : 0;
        const forceReload = isOptsObject
          ? Boolean((headersOrOpts as { forceReload?: boolean }).forceReload)
          : false;

        commandQueueRef.current = [];
        inFlightCommitRef.current = false;
        setCommand("");

        statusRef.current = url ? "loading" : "idle";
        playingRef.current = false;
        durationRef.current = 0;
        const safePos = nextInitPos > 5 ? nextInitPos : 0;
        currentTimeRef.current = safePos;
        progressAnchorRef.current = { pos: safePos, at: Date.now() };
        setInitialPositionProp(safePos);

        const nextHeadersJson = JSON.stringify(headers ?? {});
        const sameUrl = url && url === sourceUrlRef.current;
        sourceUrlRef.current = url;
        setSourceUrl(url);
        setSourceHeaders(nextHeadersJson);
        if (forceReload || sameUrl) {
          setSurfaceKey((k) => k + 1);
        }
      },
      enterPictureInPicture() {
        send("pip");
      },
      addListener(event: NovaMedia3Event, listener: (payload: any) => void) {
        let listeners = listenersRef.current.get(event);
        if (!listeners) {
          listeners = new Set();
          listenersRef.current.set(event, listeners);
        }
        listeners.add(listener);
        return {
          remove: () => {
            listeners?.delete(listener);
          },
        };
      },
    };
    return api;
  }, [send, readExtrapolatedPosition]);

  const viewProps = useMemo(
    () => ({
      sourceUrl,
      sourceHeaders,
      initialPosition: initialPositionProp,
      command,
      onPlaybackState,
      onProgress,
      onPlayerError,
    }),
    [sourceUrl, sourceHeaders, initialPositionProp, command, onPlaybackState, onProgress, onPlayerError],
  );

  return Object.assign(player, { viewProps, surfaceKey });
}

export function NovaMedia3View(props: NovaMedia3ViewProps) {
  const NativeView = getNativeView() ?? View;
  return <NativeView {...props} />;
}

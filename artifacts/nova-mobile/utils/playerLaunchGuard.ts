import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import {
  evaluateLaunchGuardOnEnter,
  type LaunchGuardRecord,
} from "./playerCrashGuardLogic.mjs";

const STORAGE_KEY = "nova_player_launch_guard_v1";

async function readRecord(): Promise<LaunchGuardRecord | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LaunchGuardRecord;
  } catch {
    return null;
  }
}

async function writeRecord(record: LaunchGuardRecord): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {}
}

/**
 * Marks the start of an Android in-process player session and inspects whether
 * the previous session terminated natively before reaching readyToPlay or exit.
 */
export async function beginPlayerLaunchGuard(): Promise<{
  shouldUseIsolated: boolean;
  detectedCrash: boolean;
}> {
  if (Platform.OS !== "android") {
    return { shouldUseIsolated: false, detectedCrash: false };
  }
  const existing = await readRecord();
  const evalResult = evaluateLaunchGuardOnEnter(existing);
  const now = Date.now();
  await writeRecord({
    status: "launching",
    startedAt: now,
    crashCount: evalResult.crashCount,
    isolatedFallback: evalResult.shouldUseIsolated,
    isolatedAt: evalResult.shouldUseIsolated
      ? (existing?.isolatedFallback && existing.isolatedAt ? existing.isolatedAt : now)
      : undefined,
  });
  return {
    shouldUseIsolated: evalResult.shouldUseIsolated,
    detectedCrash: evalResult.detectedCrash,
  };
}

export async function markPlayerLaunchReady(): Promise<void> {
  if (Platform.OS !== "android") return;
  await writeRecord({
    status: "ready",
    startedAt: Date.now(),
    crashCount: 0,
    isolatedFallback: false,
  });
}

export async function markPlayerLaunchOutcome(
  status: "clean" | "backgrounded" | "error",
): Promise<void> {
  if (Platform.OS !== "android") return;
  const existing = await readRecord();
  await writeRecord({
    status,
    startedAt: existing?.startedAt,
    crashCount: existing?.crashCount ?? 0,
    isolatedFallback: existing?.isolatedFallback ?? false,
    isolatedAt: existing?.isolatedAt,
  });
}

export async function clearIsolatedFallbackPreference(): Promise<void> {
  if (Platform.OS !== "android") return;
  await writeRecord({
    status: "clean",
    crashCount: 0,
    isolatedFallback: false,
  });
}

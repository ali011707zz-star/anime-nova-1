import { Platform } from "react-native";
import Constants from "expo-constants";
import {
  LevelPlay,
  LevelPlayInitRequest,
  LevelPlayRewardedAd,
  type LevelPlayAdError,
  type LevelPlayAdInfo,
  type LevelPlayConfiguration,
  type LevelPlayInitError,
  type LevelPlayInitListener,
  type LevelPlayReward,
  type LevelPlayRewardedAdListener,
} from "unity-levelplay-mediation";
import { getBaseUrl } from "./baseUrl";
import {
  extractLevelPlayError,
  formatSupportAdDiagnostic,
  formatSupportAdResultMessage,
  type SupportAdStatus,
} from "./supportAdLogic.mjs";

// Android app key from IronSource / Unity LevelPlay dashboard.
const LEVELPLAY_ANDROID_APP_KEY = "27bfd367d";
// Generated Rewarded Video Ad Unit ID from LevelPlay dashboard.
const LEVELPLAY_REWARDED_AD_UNIT_ID = "0p2nzpuv2zkI178qo";
// Empty string tells LevelPlay v8/v9 SDK to use the ad unit default placement.
const LEVELPLAY_DEFAULT_PLACEMENT = "";
const INIT_TIMEOUT_MS = 15_000;
const AD_LOAD_TIMEOUT_MS = 22_000;
const AD_SHOW_GUARD_MS = 8_000;

export interface RewardedAdOutcome {
  ok: boolean;
  status: SupportAdStatus;
  messageAr: string;
  diagnostic?: string;
}

type AdLoadState = "idle" | "loading" | "ready";

interface ActivePresentation {
  onLoaded: () => void;
  onLoadFailed: (error: LevelPlayAdError) => void;
  onDisplayed: () => void;
  onDisplayFailed: (error: LevelPlayAdError) => void;
  onRewarded: () => void;
  onClosed: () => void;
}

let adsInitialization: Promise<void> | null = null;
let rewardedAd: LevelPlayRewardedAd | null = null;
let adLoadState: AdLoadState = "idle";
let activePresentation: ActivePresentation | null = null;
let adRequestInFlight: Promise<RewardedAdOutcome> | null = null;
let preloadStarted = false;

function reportSupportAdEvent(
  stage: string,
  status: string,
  error?: unknown,
): void {
  try {
    const { code, message } = extractLevelPlayError(error);
    const appVersion = Constants.expoConfig?.version || "unknown";
    const base = getBaseUrl().replace(/\/+$/, "");
    void fetch(`${base}/api/ads/support-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage,
        status,
        code,
        message,
        adUnitId: LEVELPLAY_REWARDED_AD_UNIT_ID,
        appVersion,
        platform: `${Platform.OS}-${String(Platform.Version ?? "")}`,
      }),
    }).catch(() => {});
  } catch {
    // Non-blocking diagnostic only
  }
}

function logAdFailure(label: string, error: LevelPlayAdError | unknown) {
  console.warn(`[rewarded-ad] LevelPlay ${label}`, error);
}

function ensureRewardedAd(): LevelPlayRewardedAd {
  if (!rewardedAd) {
    const ad = new LevelPlayRewardedAd(LEVELPLAY_REWARDED_AD_UNIT_ID);
    const permanentListener: LevelPlayRewardedAdListener = {
      onAdLoaded: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay loaded", info);
        adLoadState = "ready";
        activePresentation?.onLoaded();
      },
      onAdLoadFailed: (error: LevelPlayAdError) => {
        logAdFailure("load failed", error);
        adLoadState = "idle";
        activePresentation?.onLoadFailed(error);
      },
      onAdDisplayed: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay displayed", info);
        adLoadState = "idle";
        activePresentation?.onDisplayed();
      },
      onAdDisplayFailed: (error: LevelPlayAdError, info: LevelPlayAdInfo) => {
        logAdFailure("display failed", { error, info });
        adLoadState = "idle";
        activePresentation?.onDisplayFailed(error);
      },
      onAdClicked: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay clicked", info);
      },
      onAdRewarded: (reward: LevelPlayReward, info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay reward granted", { reward, info });
        activePresentation?.onRewarded();
      },
      onAdClosed: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay closed", info);
        adLoadState = "idle";
        activePresentation?.onClosed();
      },
    };
    ad.setListener(permanentListener);
    rewardedAd = ad;
  }
  return rewardedAd;
}

export function initializeRewardedAds(): Promise<void> {
  if (Platform.OS !== "android") return Promise.resolve();
  if (!adsInitialization) {
    adsInitialization = new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        adsInitialization = null;
        reject({ errorCode: -100, errorMessage: "LevelPlay init timed out" });
      }, INIT_TIMEOUT_MS);

      const finishOk = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };

      const finishErr = (error: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        adsInitialization = null;
        reject(error);
      };

      const initListener: LevelPlayInitListener = {
        onInitSuccess: (configuration: LevelPlayConfiguration) => {
          console.log("[rewarded-ad] LevelPlay initialized", configuration);
          finishOk();
        },
        onInitFailed: (error: LevelPlayInitError) => {
          logAdFailure("initialization failed", error);
          finishErr(error);
        },
      };
      try {
        const request = LevelPlayInitRequest.builder(LEVELPLAY_ANDROID_APP_KEY).build();
        void LevelPlay.init(request, initListener).catch((err) => {
          logAdFailure("init invoke failed", err);
          finishErr(err);
        });
      } catch (error) {
        finishErr(error);
      }
    });
  }
  return adsInitialization;
}

/**
 * Quietly initializes LevelPlay and pre-fetches a rewarded video while the
 * user is in Settings so tapping the optional Support button opens fast.
 */
export function preloadRewardedAd(): void {
  if (Platform.OS !== "android" || preloadStarted) return;
  preloadStarted = true;
  void initializeRewardedAds()
    .then(async () => {
      const ad = ensureRewardedAd();
      if (adLoadState !== "idle") return;
      if (await ad.isAdReady()) {
        adLoadState = "ready";
        return;
      }
      adLoadState = "loading";
      await ad.loadAd();
    })
    .catch((err) => {
      preloadStarted = false;
      adLoadState = "idle";
      logAdFailure("preload failed", err);
    });
}

/**
 * Loads (if needed) and shows an optional LevelPlay rewarded video ad.
 * Properly shares state with any in-flight preload, avoids duplicate loadAd() calls,
 * uses LevelPlay default placement (""), guards display start, and reports clear
 * diagnostic codes on failure.
 */
export function showOptionalSupportRewardedAd(): Promise<RewardedAdOutcome> {
  if (Platform.OS !== "android") {
    return Promise.resolve({
      ok: false,
      status: "unsupported",
      messageAr: formatSupportAdResultMessage("unsupported"),
    });
  }
  if (adRequestInFlight) return adRequestInFlight;

  const request = new Promise<RewardedAdOutcome>((resolve) => {
    let settled = false;
    let showRequested = false;
    let displayed = false;
    let rewarded = false;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    let showGuardTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (loadTimer) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      if (showGuardTimer) {
        clearTimeout(showGuardTimer);
        showGuardTimer = undefined;
      }
    };

    const finish = (status: SupportAdStatus, stage?: string, error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimers();
      activePresentation = null;
      const diagnostic =
        status === "rewarded"
          ? undefined
          : formatSupportAdDiagnostic(stage || status, error);
      reportSupportAdEvent(stage || status, status, error);
      resolve({
        ok: status === "rewarded",
        status,
        messageAr: formatSupportAdResultMessage(status),
        diagnostic,
      });
    };

    const ad = ensureRewardedAd();

    const presentAd = () => {
      if (settled || showRequested) return;
      showRequested = true;
      if (loadTimer) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      showGuardTimer = setTimeout(() => {
        if (!displayed && !settled) {
          adLoadState = "idle";
          finish("no_fill", "show_stalled", {
            errorCode: -101,
            errorMessage: "showAd did not trigger onAdDisplayed",
          });
        }
      }, AD_SHOW_GUARD_MS);

      void ad.showAd(LEVELPLAY_DEFAULT_PLACEMENT).catch((error) => {
        logAdFailure("showAd call failed", error);
        adLoadState = "idle";
        finish("no_fill", "show_throw", error);
      });
    };

    activePresentation = {
      onLoaded: () => {
        presentAd();
      },
      onLoadFailed: (error) => {
        finish("no_fill", "load", error);
      },
      onDisplayed: () => {
        displayed = true;
        clearTimers();
      },
      onDisplayFailed: (error) => {
        finish("no_fill", "display", error);
      },
      onRewarded: () => {
        rewarded = true;
      },
      onClosed: () => {
        finish(rewarded ? "rewarded" : "closed_early", rewarded ? "rewarded" : "closed_early");
        // Quietly warm the next ad after close in case the user supports again later.
        setTimeout(() => {
          if (adLoadState === "idle" && !activePresentation) {
            adLoadState = "loading";
            void ad.loadAd().catch(() => {
              adLoadState = "idle";
            });
          }
        }, 2000);
      },
    };

    loadTimer = setTimeout(() => {
      if (!showRequested && !displayed) {
        adLoadState = "idle";
        logAdFailure("timed out", { timeoutMs: AD_LOAD_TIMEOUT_MS });
        finish("timeout", "load_timeout", {
          errorCode: -102,
          errorMessage: "Ad load timed out",
        });
      }
    }, AD_LOAD_TIMEOUT_MS);

    void initializeRewardedAds()
      .then(async () => {
        if (settled) return;
        const ready = await ad.isAdReady();
        if (settled) return;
        if (ready) {
          adLoadState = "ready";
          presentAd();
          return;
        }
        // If preload already started loadAd(), wait for its onAdLoaded / onAdLoadFailed callback.
        if (adLoadState === "loading") {
          return;
        }
        adLoadState = "loading";
        await ad.loadAd();
      })
      .catch((error) => {
        adLoadState = "idle";
        logAdFailure("lifecycle failed", error);
        finish("init_failed", "init", error);
      });
  }).finally(() => {
    adRequestInFlight = null;
  });

  adRequestInFlight = request;
  return request;
}

export async function showRewardedAd(): Promise<boolean> {
  const outcome = await showOptionalSupportRewardedAd();
  return outcome.ok;
}

export const NOVA_ADS_TEST_MODE = false;
export const showRewardedTestAd = showRewardedAd;

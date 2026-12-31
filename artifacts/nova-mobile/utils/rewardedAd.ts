import { Platform } from "react-native";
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
import {
  formatSupportAdResultMessage,
  type SupportAdStatus,
} from "./supportAdLogic.mjs";

// This is the Android app key shown in the IronSource/LevelPlay account.
const LEVELPLAY_ANDROID_APP_KEY = "27bfd367d";
// LevelPlay rewarded-ad constructor expects the generated Ad Unit ID.
const LEVELPLAY_REWARDED_AD_UNIT_ID = "0p2nzpuv2zkI178qo";
const LEVELPLAY_REWARDED_PLACEMENT = "Default";
const AD_LOAD_TIMEOUT_MS = 25_000;

export interface RewardedAdOutcome {
  ok: boolean;
  status: SupportAdStatus;
  messageAr: string;
}

let adsInitialization: Promise<void> | null = null;
let rewardedAd: LevelPlayRewardedAd | null = null;
let adRequestInFlight: Promise<RewardedAdOutcome> | null = null;
let preloadStarted = false;

function getRewardedAd(): LevelPlayRewardedAd {
  if (!rewardedAd) {
    rewardedAd = new LevelPlayRewardedAd(LEVELPLAY_REWARDED_AD_UNIT_ID);
  }
  return rewardedAd;
}

function logAdFailure(label: string, error: LevelPlayAdError | unknown) {
  console.warn(`[rewarded-ad] LevelPlay ${label}`, error);
}

export function initializeRewardedAds(): Promise<void> {
  if (Platform.OS !== "android") return Promise.resolve();
  if (!adsInitialization) {
    adsInitialization = new Promise((resolve, reject) => {
      const initListener: LevelPlayInitListener = {
        onInitSuccess: (configuration: LevelPlayConfiguration) => {
          console.log("[rewarded-ad] LevelPlay initialized", configuration);
          resolve();
        },
        onInitFailed: (error: LevelPlayInitError) => {
          logAdFailure("initialization failed", error);
          adsInitialization = null;
          reject(error);
        },
      };
      try {
        const request = LevelPlayInitRequest.builder(LEVELPLAY_ANDROID_APP_KEY).build();
        void LevelPlay.init(request, initListener);
      } catch (error) {
        adsInitialization = null;
        reject(error);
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
      const ad = getRewardedAd();
      if (!(await ad.isAdReady())) {
        await ad.loadAd();
      }
    })
    .catch((err) => {
      preloadStarted = false;
      logAdFailure("preload failed", err);
    });
}

/**
 * Loads (if needed) and shows an optional LevelPlay rewarded video ad.
 * Properly waits for the async onAdLoaded callback before calling showAd(),
 * clears the load timeout once displayed, and resolves on ad completion/close.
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
    let shown = false;
    let rewarded = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const ad = getRewardedAd();

    const clearLoadTimer = () => {
      if (timeout) {
        clearTimeout(timeout);
        timeout = undefined;
      }
    };

    const finish = (status: SupportAdStatus) => {
      if (settled) return;
      settled = true;
      clearLoadTimer();
      resolve({
        ok: status === "rewarded",
        status,
        messageAr: formatSupportAdResultMessage(status),
      });
    };

    const presentAd = () => {
      if (settled || shown) return;
      shown = true;
      clearLoadTimer();
      void ad.showAd(LEVELPLAY_REWARDED_PLACEMENT).catch((error) => {
        logAdFailure("showAd call failed", error);
        finish("no_fill");
      });
    };

    const listener: LevelPlayRewardedAdListener = {
      onAdLoaded: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay loaded", info);
        presentAd();
      },
      onAdLoadFailed: (error: LevelPlayAdError) => {
        logAdFailure("load failed", error);
        finish("no_fill");
      },
      onAdDisplayed: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay displayed", info);
        shown = true;
        clearLoadTimer();
      },
      onAdDisplayFailed: (error: LevelPlayAdError, info: LevelPlayAdInfo) => {
        logAdFailure("display failed", { error, info });
        finish("no_fill");
      },
      onAdClicked: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay clicked", info);
      },
      onAdRewarded: (reward: LevelPlayReward, info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay reward granted", { reward, info });
        rewarded = true;
      },
      onAdClosed: (info: LevelPlayAdInfo) => {
        console.log("[rewarded-ad] LevelPlay closed", info);
        finish(rewarded ? "rewarded" : "closed_early");
        // Quietly warm the next ad after close in case the user supports again later.
        setTimeout(() => {
          void ad.loadAd().catch(() => {});
        }, 1500);
      },
    };

    timeout = setTimeout(() => {
      if (!shown) {
        logAdFailure("timed out", { timeoutMs: AD_LOAD_TIMEOUT_MS });
        finish("timeout");
      }
    }, AD_LOAD_TIMEOUT_MS);

    void initializeRewardedAds()
      .then(async () => {
        if (settled) return;
        ad.setListener(listener);
        if (await ad.isAdReady()) {
          presentAd();
          return;
        }
        await ad.loadAd();
      })
      .catch((error) => {
        logAdFailure("lifecycle failed", error);
        finish("init_failed");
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

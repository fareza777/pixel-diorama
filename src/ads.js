// AdMob (v1.3): a bottom banner during play, an occasional interstitial at natural breaks (island
// travel) and opt-in rewarded ads. Ad ids live in ./ads-config.js (test ids except in release builds).
// Buying "Remove Ads" (./billing.js) turns the banner and interstitials off for good; rewarded ads stay
// available because the player chooses to watch them for a bonus.
// The navigation bar always stays visible (MainActivity); the plugin places the banner right above it and
// the game UI moves up by the banner height (--ad-h), so the banner never covers any button. In the browser (development) ads are simulated.
import { Capacitor } from '@capacitor/core';
import { AD_UNITS, TESTING } from './ads-config.js';

export { AD_UNITS };
const INTERSTITIAL_GAP_MS = 3 * 60 * 1000; // at most one interstitial every 3 minutes
const INTERSTITIAL_GRACE_MS = 4 * 60 * 1000; // and none in the first minutes of a session

const native = Capacitor.isNativePlatform();
let AdMob = null, E = null;
let ready = false, initPromise = null, bannerOn = false, bannerWanted = false, bannerRetryT = null;
let lastInterstitial = 0;
let adsRemoved = false;
const sessionStart = Date.now();
const root = document.documentElement;

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export async function initAds() {
  if (ready) return;
  if (initPromise) return initPromise;
  if (!native) {
    ready = true;
    return;
  }
  initPromise = (async () => {
    try {
      const mod = await import('@capacitor-community/admob');
      AdMob = mod.AdMob;
      E = mod;
      await AdMob.initialize({ initializeForTesting: TESTING });
      // privacy: ask for consent where the law requires it (EEA/UK), bounded so a slow UMP reply never stalls ads
      try {
        const info = await withTimeout(AdMob.requestConsentInfo(), 6000);
        if (info?.isConsentFormAvailable && info.status === mod.AdmobConsentStatus.REQUIRED) await AdMob.showConsentForm();
      } catch (e) {
        console.warn('consent', e);
      }
      AdMob.addListener(mod.BannerAdPluginEvents.SizeChanged, (size) => {
        root.style.setProperty('--ad-h', `${Math.max(0, Math.round(size?.height || 0))}px`);
      });
      AdMob.addListener(mod.BannerAdPluginEvents.FailedToLoad, (err) => {
        console.warn('banner load failed', err);
        bannerOn = false;
        root.style.setProperty('--ad-h', '0px');
        if (bannerWanted && !adsRemoved && !bannerRetryT) {
          bannerRetryT = setTimeout(() => {
            bannerRetryT = null;
            if (bannerWanted && !adsRemoved) showBanner();
          }, 30000);
        }
      });
      ready = true;
      if (!adsRemoved) prepareInterstitial();
      if (bannerWanted) showBanner();
    } catch (e) {
      console.warn('ads unavailable', e);
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

/** Called by billing when the Remove Ads purchase is owned (or revoked after a refund). */
export function setAdsRemoved(removed) {
  adsRemoved = !!removed;
  if (adsRemoved) {
    const wanted = bannerWanted;
    hideBanner();
    bannerWanted = wanted; // remember the screen state in case ownership is revoked later
  } else if (bannerWanted) {
    showBanner();
  }
}

export function areAdsRemoved() {
  return adsRemoved;
}

export async function showBanner() {
  bannerWanted = true;
  if (adsRemoved || bannerOn) return;
  if (!native) return;
  if (!ready) {
    await initAds();
    if (!ready || adsRemoved || bannerOn || !bannerWanted) return;
  }
  if (bannerRetryT) {
    clearTimeout(bannerRetryT);
    bannerRetryT = null;
  }
  bannerOn = true;
  try {
    await AdMob.showBanner({ adId: AD_UNITS.banner, adSize: E.BannerAdSize.ADAPTIVE_BANNER, position: E.BannerAdPosition.BOTTOM_CENTER, margin: 0, isTesting: TESTING });
  } catch (e) {
    bannerOn = false;
    console.warn('banner', e);
  }
}

export async function hideBanner() {
  bannerWanted = false;
  if (bannerRetryT) {
    clearTimeout(bannerRetryT);
    bannerRetryT = null;
  }
  root.style.setProperty('--ad-h', '0px');
  if (!native || !bannerOn) return;
  bannerOn = false;
  try {
    await AdMob.removeBanner();
  } catch (e) {
    console.warn('banner', e);
  }
}

async function prepareInterstitial() {
  if (!native || !ready || adsRemoved) return;
  try {
    await AdMob.prepareInterstitial({ adId: AD_UNITS.interstitial, isTesting: TESTING });
  } catch (e) {
    console.warn('interstitial', e);
  }
}

/** Show an interstitial at a natural break, if enough time has passed. Resolves when it is closed. */
export async function maybeInterstitial() {
  if (adsRemoved) return false;
  const now = Date.now();
  if (now - sessionStart < INTERSTITIAL_GRACE_MS || now - lastInterstitial < INTERSTITIAL_GAP_MS) return false;
  if (!native) {
    lastInterstitial = now;
    return false;
  }
  if (!ready) return false;
  try {
    await AdMob.showInterstitial();
    lastInterstitial = now;
    return true;
  } catch (e) {
    console.warn('interstitial', e);
    return false;
  } finally {
    prepareInterstitial();
  }
}

/** Google's privacy options form (to change ad consent). Resolves false where it is not needed. */
export async function showAdPrivacy() {
  if (!native || !ready) return false;
  try {
    const info = await AdMob.requestConsentInfo();
    if (info.privacyOptionsRequirementStatus !== 'REQUIRED') return false;
    await AdMob.showPrivacyOptionsForm();
    return true;
  } catch (e) {
    console.warn('privacy', e);
    return false;
  }
}

/**
 * An opt-in rewarded ad. Resolves true only when the player earned the reward.
 * In the browser it simulates a short ad so the flow can be tested.
 */
export async function showRewarded() {
  if (!native) {
    await new Promise((r) => setTimeout(r, 900));
    return true;
  }
  if (!ready) await initAds();
  if (!ready) return false;
  let earned = false, sub = null;
  try {
    sub = await AdMob.addListener(E.RewardAdPluginEvents.Rewarded, () => (earned = true));
    await AdMob.prepareRewardVideoAd({ adId: AD_UNITS.rewarded, isTesting: TESTING });
    const reward = await AdMob.showRewardVideoAd();
    return earned || (reward?.amount || 0) > 0;
  } catch (e) {
    console.warn('rewarded', e);
    return false;
  } finally {
    sub?.remove();
  }
}

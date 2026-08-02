// Shared data-use consent helpers (popup, export tab, background service worker).
// Chrome Web Store User Data FAQ #10: consent before collecting or handling data.

export const CONSENT_KEY = "dataUseConsent.v2";

export async function hasConsent() {
  try {
    const stored = await chrome.storage.local.get(CONSENT_KEY);
    const rec = stored?.[CONSENT_KEY];
    return !!(rec && rec.accepted === true);
  } catch (_) {
    return false;
  }
}

export async function grantConsent() {
  await chrome.storage.local.set({
    [CONSENT_KEY]: {
      accepted: true,
      at: Date.now(),
      version: chrome.runtime.getManifest().version,
    },
  });
}

export async function revokeConsent() {
  await chrome.storage.local.remove(CONSENT_KEY);
}

/**
 * Block until the user accepts the in-page disclosure (checkbox + button).
 * No-op when consent was granted earlier.
 */
export async function requireConsentUI({ root, checkbox, button, onBeforeGrant }) {
  if (await hasConsent()) return;
  root.hidden = false;
  const syncBtn = () => {
    button.disabled = !checkbox.checked;
  };
  syncBtn();
  checkbox.addEventListener("change", syncBtn);
  checkbox.addEventListener("input", syncBtn);
  await new Promise((resolve) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      if (onBeforeGrant) await onBeforeGrant();
      await grantConsent();
      root.hidden = true;
      resolve();
    });
  });
}

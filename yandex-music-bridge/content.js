// Lightweight keepalive for Ember Universal Music Bridge
let keepaliveTimer = null;

function isLikelyMediaPage() {
  const host = (location.hostname || "").toLowerCase();
  if (
    host.includes("music.yandex.") ||
    host === "open.spotify.com" ||
    host === "music.youtube.com" ||
    host.includes("soundcloud.com") ||
    host === "music.vk.com" ||
    (host.includes("vk.com") && (location.pathname.startsWith("/audio") || location.pathname.startsWith("/music")))
  ) {
    return true;
  }

  try {
    if (navigator.mediaSession?.metadata?.title) return true;
  } catch {
    // Ignore
  }

  return document.querySelector("audio, video") !== null;
}

function sendBridgeKeepalive(force = false) {
  try {
    if (!chrome.runtime?.id) {
      if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
      return;
    }
    if (!force && !isLikelyMediaPage()) return;
    chrome.runtime.sendMessage({ type: "ember-keepalive" }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
  }
}

sendBridgeKeepalive(false);
keepaliveTimer = setInterval(() => sendBridgeKeepalive(false), 2500);

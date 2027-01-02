(function (root) {
  "use strict";

  const BUILTIN_SERVICES = [
    {
      id: "yandex",
      name: "Яндекс Музыка",
      hosts: ["music.yandex.ru", "music.yandex.by", "music.yandex.kz", "music.yandex.uz", "music.yandex.com"]
    },
    {
      id: "spotify",
      name: "Spotify Web",
      hosts: ["open.spotify.com"]
    },
    {
      id: "ytmusic",
      name: "YouTube Music",
      hosts: ["music.youtube.com"]
    },
    {
      id: "soundcloud",
      name: "SoundCloud",
      hosts: ["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"]
    },
    {
      id: "vk",
      name: "VK Музыка",
      hosts: ["music.vk.com", "vk.com", "www.vk.com", "m.vk.com"]
    }
  ];

  function isRestrictedUrl(url) {
    if (!url || typeof url !== "string") return true;
    const lower = url.trim().toLowerCase();
    return !(lower.startsWith("http://") || lower.startsWith("https://"));
  }

  function safeParseUrl(url) {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  }

  function hostMatches(actualHost, patternHost) {
    if (!actualHost || !patternHost) return false;
    const a = actualHost.toLowerCase();
    const p = patternHost.toLowerCase().replace(/^www\./, "");
    return a === p || a === `www.${p}` || a.endsWith(`.${p}`);
  }

  function isVkMusicPath(parsedUrl) {
    if (!parsedUrl) return false;
    const host = parsedUrl.hostname.toLowerCase();
    if (host === "music.vk.com") return true;
    const path = (parsedUrl.pathname || "").toLowerCase();
    return path.startsWith("/audio") || path.startsWith("/music");
  }

  function detectServiceByUrl(url, customSites = []) {
    const parsed = safeParseUrl(url);
    if (!parsed) {
      return {
        serviceId: "generic",
        serviceName: "Сайт",
        host: "",
        origin: "",
        isKnownMusic: false,
        vkAllowedWhenPaused: false,
        customConfig: null
      };
    }

    const host = parsed.hostname.toLowerCase();
    const origin = parsed.origin;

    for (const svc of BUILTIN_SERVICES) {
      if (svc.hosts.some((h) => hostMatches(host, h))) {
        const isVk = svc.id === "vk";
        const vkAllowedWhenPaused = isVk ? isVkMusicPath(parsed) : true;
        return {
          serviceId: svc.id,
          serviceName: svc.name,
          host,
          origin,
          isKnownMusic: isVk ? vkAllowedWhenPaused : true,
          vkAllowedWhenPaused,
          customConfig: null
        };
      }
    }

    if (Array.isArray(customSites)) {
      for (const custom of customSites) {
        if (!custom || !custom.host) continue;
        if (hostMatches(host, custom.host)) {
          return {
            serviceId: String(custom.id || "custom"),
            serviceName: String(custom.name || host),
            host,
            origin,
            isKnownMusic: true,
            vkAllowedWhenPaused: true,
            customConfig: custom
          };
        }
      }
    }

    const displayHost = host.replace(/^www\./, "");
    return {
      serviceId: "generic",
      serviceName: displayHost || "Сайт",
      host,
      origin,
      isKnownMusic: false,
      vkAllowedWhenPaused: false,
      customConfig: null
    };
  }

  function selectTargetTab(tabs, customSites = []) {
    if (!Array.isArray(tabs) || tabs.length === 0) return null;

    const validTabs = tabs.filter((t) => t && !isRestrictedUrl(t.url));
    if (validTabs.length === 0) return null;

    const pool = validTabs.filter((t) => !t.discarded);
    const candidates = pool.length > 0 ? pool : validTabs;

    const annotated = candidates.map((tab) => ({
      tab,
      meta: detectServiceByUrl(tab.url, customSites)
    }));

    // Priority 1: Audible tab on a known music service (including any audible VK tab)
    const audibleMusic = annotated.find(
      (x) => x.tab.audible && (x.meta.isKnownMusic || x.meta.serviceId === "vk")
    );
    if (audibleMusic) return audibleMusic.tab;

    // Priority 2: Any audible tab (YouTube, Bandcamp, web radio, etc.)
    const anyAudible = annotated.find((x) => x.tab.audible);
    if (anyAudible) return anyAudible.tab;

    // Priority 3: Paused known music tab (active first, excluding vk.com non-music tabs)
    const pausedMusic =
      annotated.find((x) => x.tab.active && x.meta.isKnownMusic) ||
      annotated.find((x) => x.meta.isKnownMusic);
    if (pausedMusic) return pausedMusic.tab;

    // Priority 4: Active non-restricted tab (for lightweight media/DOM probe only)
    const activeTab = annotated.find((x) => x.tab.active);
    return activeTab ? activeTab.tab : null;
  }

  function inferBrowserName(userAgent) {
    const ua = String(userAgent || "");
    if (/YaBrowser/i.test(ua)) return "Яндекс Браузер";
    if (/Edg\//i.test(ua)) return "Edge";
    if (/OPR\/|Opera/i.test(ua)) return "Opera";
    if (/Firefox\//i.test(ua)) return "Firefox";
    if (/Chrome\//i.test(ua)) return "Chrome";
    return "Браузер";
  }

  function isMediaElementActive(media) {
    if (!media) return false;
    const dur = Number(media.duration);
    if (!Number.isFinite(dur) || dur <= 0) return false;
    return (!media.paused && !media.ended) || Number(media.currentTime) > 0;
  }

  function resolveEffectiveTabServiceMeta(tab, serviceMeta) {
    if (!serviceMeta) return serviceMeta;
    if (serviceMeta.serviceId === "vk" && !serviceMeta.vkAllowedWhenPaused && !tab?.audible) {
      return {
        ...serviceMeta,
        serviceId: "generic",
        serviceName: serviceMeta.host ? serviceMeta.host.replace(/^www\./, "") : "vk.com",
        isKnownMusic: false
      };
    }
    return serviceMeta;
  }

  function shouldNavigateForVibe(currentUrl, targetVibeUrl) {
    const cur = safeParseUrl(currentUrl);
    const tgt = safeParseUrl(targetVibeUrl);
    if (!cur || !tgt) return true;
    if (cur.origin !== tgt.origin) return true;
    const isYandex = cur.hostname.toLowerCase().includes("music.yandex.");
    const norm = (p) => {
      const s = (p || "/").replace(/\/+$/, "") || "/";
      return isYandex && s === "/home" ? "/" : s;
    };
    return norm(cur.pathname) !== norm(tgt.pathname);
  }

  const exported = {
    BUILTIN_SERVICES,
    isRestrictedUrl,
    detectServiceByUrl,
    selectTargetTab,
    inferBrowserName,
    isMediaElementActive,
    resolveEffectiveTabServiceMeta,
    shouldNavigateForVibe
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.EmberBridgeCore = exported;
})(typeof globalThis !== "undefined" ? globalThis : self);

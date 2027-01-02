importScripts("bridge-core.js");

const POLL_URL = "http://127.0.0.1:48912/poll";
const PASSIVE_POLL_URL = "http://127.0.0.1:48912/poll?passive=1";
const LYRIC_URL = "http://127.0.0.1:48912/lyric";
const STATE_URL = "http://127.0.0.1:48912/state";

let cachedCustomSites = [];
let lastPassiveSyncAt = 0;

function readUniversalMediaState(serviceMeta, browserName) {
  const sid = serviceMeta?.serviceId || "generic";

  function getDescriptor(btn) {
    if (!btn) return "";
    const parts = [
      btn.getAttribute?.("data-test-id") || "",
      btn.getAttribute?.("data-testid") || "",
      btn.getAttribute?.("aria-label") || "",
      btn.getAttribute?.("title") || "",
      typeof btn.className === "string" ? btn.className : ""
    ];
    if (btn.querySelectorAll) {
      const uses = btn.querySelectorAll("use, svg");
      for (const el of uses) {
        parts.push(
          el.getAttribute("href") || "",
          el.getAttribute("xlink:href") || "",
          typeof el.className?.baseVal === "string" ? el.className.baseVal : ""
        );
      }
    }
    return parts.join(" ").toLowerCase();
  }

  function isButtonActive(btn, desc) {
    if (!btn) return false;
    if (
      btn.getAttribute("aria-pressed") === "true" ||
      btn.getAttribute("aria-checked") === "true" ||
      btn.getAttribute("data-active") === "true" ||
      btn.getAttribute("aria-selected") === "true"
    ) {
      return true;
    }
    return (
      desc.includes("_active") ||
      desc.includes("active_") ||
      desc.includes("sc-button-selected") ||
      desc.includes("selected") ||
      desc.includes("enabled") ||
      desc.includes("liked") ||
      desc.includes("heart_filled") ||
      desc.includes("выключить") ||
      desc.includes("убрать из коллекции") ||
      desc.includes("удалить лайк") ||
      desc.includes("удалить из медиатеки") ||
      desc.includes("remove from your library") ||
      desc.includes("unlike")
    );
  }

  function parseTimeText(txt) {
    const m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(txt || "");
    if (!m) return null;
    if (m[3] !== undefined) {
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    }
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function getPlayerBarSelectors() {
    if (sid === "yandex") {
      return [
        '[class*="PlayerBarDesktop"]',
        '[class*="VibePlayerBar"]',
        '[class*="PlayerBar_root"]',
        '[class*="PlayerBar"]',
        '[class*="player-bar"]',
        ".player-controls",
        "footer"
      ];
    }
    if (sid === "spotify") {
      return ['[data-testid="now-playing-bar"]', 'footer[data-testid="now-playing-bar"]', "footer"];
    }
    if (sid === "ytmusic") {
      return ["ytmusic-player-bar", "#player-bar-background"];
    }
    if (sid === "soundcloud") {
      return [".playControls", ".playControls__inner", '[class*="PlayerBar" i]', '[class*="player" i]', "footer"];
    }
    if (sid === "vk") {
      return [".audio_page_player", ".top_audio_player", '[class*="AudioPlayer" i]', '[data-testid*="audio_player" i]'];
    }
    return [
      '[class*="PlayerBar" i]',
      '[class*="player-bar" i]',
      '[class*="playerBar" i]',
      '[class*="audio-player" i]',
      '[class*="AudioPlayer" i]',
      '[role="region"][aria-label*="player" i]',
      '[role="region"][aria-label*="плеер" i]',
      "footer"
    ];
  }

  const barSelectors = getPlayerBarSelectors();
  const bars = [];
  for (const sel of barSelectors) {
    bars.push(...document.querySelectorAll(sel));
  }

  let buttons = [];
  for (const bar of bars) {
    buttons.push(...bar.querySelectorAll('button, [role="button"]'));
  }
  if (buttons.length === 0) {
    const vh = window.innerHeight || 800;
    buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= vh - 220;
    });
  }

  // Lyrics extraction
  let current = "";
  let next = "";
  const lyricSets = {
    yandex: [
      '[class*="SyncLyricsLine"][class*="active"]',
      '[class*="SyncLyricsLine_active"]',
      '[class*="LyricsLine"][class*="active"]',
      '[class*="lyrics" i] [class*="active"]',
      '[class*="Lyrics" i] [aria-current="true"]'
    ],
    spotify: [
      '[data-testid="lyrics-line"][class*="active" i]',
      '[data-testid="fullscreen-lyric"][aria-current="true"]',
      '[data-testid="lyrics-line"][aria-current="true"]'
    ],
    ytmusic: [
      'ytmusic-description-shelf-renderer [class*="active" i]',
      '#tab-renderer [class*="lyric" i] [class*="active" i]'
    ]
  };

  for (const sel of lyricSets[sid] || []) {
    const active = document.querySelector(sel);
    if (active && active.innerText && active.innerText.trim()) {
      current = active.innerText.trim();
      let sib = active.nextElementSibling;
      while (sib) {
        if (sib.innerText && sib.innerText.trim()) {
          next = sib.innerText.trim();
          break;
        }
        sib = sib.nextElementSibling;
      }
      break;
    }
  }

  // Metadata via navigator.mediaSession + site selectors + generic fallback
  let title = "";
  let artist = "";
  let coverUrl = "";
  let isPlaying = null;
  let position = null;
  let duration = null;

  try {
    const ms = navigator.mediaSession;
    if (ms?.metadata) {
      title = (ms.metadata.title || "").trim();
      artist = (ms.metadata.artist || "").trim();
      const art = ms.metadata.artwork;
      if (Array.isArray(art) && art.length > 0) {
        coverUrl = art[art.length - 1]?.src || art[0]?.src || "";
      }
    }
    if (ms?.playbackState === "playing") isPlaying = true;
    else if (ms?.playbackState === "paused") isPlaying = false;
  } catch {
    // Ignore
  }

  const titleByService = {
    yandex: [
      '[class*="PlayerBar"] [class*="Meta_title"]',
      '[class*="PlayerBar"] [class*="title" i] a',
      '[class*="PlayerBar"] [class*="title" i]',
      '[data-test-id*="TRACK_TITLE" i]'
    ],
    spotify: ['[data-testid="context-item-link"]', '[data-testid="now-playing-widget"] a[href*="/track/"]'],
    ytmusic: ["ytmusic-player-bar .title.ytmusic-player-bar"],
    soundcloud: [".playbackSoundBadge__titleLink"],
    vk: [".audio_page_player_title_song", ".top_audio_player_title"]
  };
  const artistByService = {
    yandex: [
      '[class*="PlayerBar"] [class*="Meta_artist"]',
      '[class*="PlayerBar"] [class*="artist" i]',
      '[data-test-id*="ARTIST" i]'
    ],
    spotify: ['[data-testid="context-item-info-subtitles"] a', '[data-testid="now-playing-widget"] a[href*="/artist/"]'],
    ytmusic: ["ytmusic-player-bar .byline.ytmusic-player-bar a", "ytmusic-player-bar .byline.ytmusic-player-bar"],
    soundcloud: [".playbackSoundBadge__lightLink"],
    vk: [".audio_page_player_title_performer", ".top_audio_player_title"]
  };

  if (!title) {
    for (const sel of titleByService[sid] || []) {
      const el = document.querySelector(sel);
      if (el && (el.getAttribute?.("title") || el.innerText)) {
        title = (el.getAttribute?.("title") || el.innerText || "").trim();
        if (title) break;
      }
    }
  }
  if (!artist) {
    for (const sel of artistByService[sid] || []) {
      const el = document.querySelector(sel);
      if (el && (el.getAttribute?.("title") || el.innerText)) {
        artist = (el.getAttribute?.("title") || el.innerText || "").trim();
        if (artist) break;
      }
    }
  }
  if (!coverUrl) {
    if (sid === "soundcloud") {
      const scArt = document.querySelector(".playbackSoundBadge__avatar .sc-artwork, .playControls .sc-artwork");
      if (scArt) {
        const bg = getComputedStyle(scArt).backgroundImage || scArt.style?.backgroundImage || "";
        const m = /url\(["']?(https?:[^"')]+)["']?\)/i.exec(bg);
        if (m?.[1]) coverUrl = m[1];
      }
    }
    if (!coverUrl) {
      for (const bar of bars) {
        const img = bar.querySelector("img[src]");
        if (img && img.src && !img.src.startsWith("data:")) {
          coverUrl = img.src;
          break;
        }
      }
    }
  }

  // Spotify Web exact timeline from DOM (EME <audio>/<video> often reports 6s buffer chunk duration)
  if (sid === "spotify") {
    const posEl = document.querySelector('[data-testid="playback-position"]');
    const durEl = document.querySelector('[data-testid="playback-duration"]');
    const pTxt = posEl ? parseTimeText(posEl.textContent) : null;
    const dTxt = durEl ? parseTimeText(durEl.textContent) : null;
    if (dTxt !== null && dTxt > 0) {
      duration = dTxt;
      position = pTxt !== null ? Math.min(dTxt, Math.max(0, pTxt)) : 0;
    }
  }

  // Direct HTML5 media elements
  const mediaEls = Array.from(document.querySelectorAll("audio, video"));
  let primaryMedia = null;
  for (const m of mediaEls) {
    if (Number.isFinite(m.duration) && m.duration > 0) {
      if (!primaryMedia || !m.paused) {
        primaryMedia = m;
      }
    }
  }
  const isPrimaryMediaActive = Boolean(
    primaryMedia && ((!primaryMedia.paused && !primaryMedia.ended) || primaryMedia.currentTime > 0)
  );
  if (primaryMedia) {
    if (duration === null && sid !== "spotify") {
      duration = primaryMedia.duration;
      position = Number.isFinite(primaryMedia.currentTime) ? primaryMedia.currentTime : 0;
    }
    if (isPlaying === null && isPrimaryMediaActive) {
      isPlaying = !primaryMedia.paused && !primaryMedia.ended;
    }
  }

  // Fallback generic title from og:title / document.title ONLY if media element is actively playing or progressed
  if (!title && isPrimaryMediaActive) {
    const og = document.querySelector('meta[property="og:title"]')?.getAttribute("content");
    title = (og || document.title || "").trim();
  }

  // Playback buttons state
  let shuffle = null;
  let repeat = null;
  let liked = null;
  let disliked = null;
  let volume = null;
  let muted = null;

  // Service-specific explicit button lookup first
  if (sid === "spotify") {
    const shBtn = document.querySelector('[data-testid="control-button-shuffle"]');
    if (shBtn) shuffle = shBtn.getAttribute("aria-checked") === "true" || shBtn.getAttribute("aria-pressed") === "true";

    const rpBtn = document.querySelector('[data-testid="control-button-repeat"]');
    if (rpBtn) {
      const rpLabel = getDescriptor(rpBtn);
      const checked = rpBtn.getAttribute("aria-checked");
      if (checked === "mixed" || rpLabel.includes("один") || rpLabel.includes("one") || rpLabel.includes("repeat-one")) {
        repeat = "track";
      } else if (checked === "true" || isButtonActive(rpBtn, rpLabel)) {
        repeat = "list";
      } else {
        repeat = "none";
      }
    }

    const likeBtn = document.querySelector(
      '[data-testid="now-playing-widget"] [data-testid="add-button"], [data-testid="now-playing-widget"] button[aria-label*="Любим" i], [data-testid="now-playing-widget"] button[aria-label*="медиатек" i], [data-testid="now-playing-widget"] button[aria-label*="Liked" i], [data-testid="now-playing-widget"] button[aria-label*="Save to" i], [data-testid="now-playing-widget"] button[aria-label*="Remove from" i]'
    );
    if (likeBtn) {
      const d = getDescriptor(likeBtn);
      liked = likeBtn.getAttribute("aria-checked") === "true" || isButtonActive(likeBtn, d);
    }

    const muteBtn = document.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
    if (muteBtn) {
      const md = getDescriptor(muteBtn);
      muted = md.includes("включить звук") || md.includes("unmute");
    }

    const volInp = document.querySelector('[data-testid="volume-bar"] input[type="range"]');
    if (volInp) {
      const min = Number(volInp.min === "" ? 0 : volInp.min);
      const max = Number(volInp.max === "" ? 1 : volInp.max);
      const val = Number(volInp.value);
      if (Number.isFinite(val) && Number.isFinite(max) && max > min) {
        volume = Math.round(Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)));
        if (muted === null) muted = volume === 0;
      }
    }
  } else if (sid === "ytmusic") {
    const likeBtn = document.querySelector("ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like button, ytmusic-player-bar tp-yt-paper-icon-button.like");
    if (likeBtn) liked = likeBtn.getAttribute("aria-pressed") === "true";
    const dislikeBtn = document.querySelector("ytmusic-player-bar ytmusic-like-button-renderer #button-shape-dislike button, ytmusic-player-bar tp-yt-paper-icon-button.dislike");
    if (dislikeBtn) disliked = dislikeBtn.getAttribute("aria-pressed") === "true";
    const shBtn = document.querySelector("ytmusic-player-bar tp-yt-paper-icon-button.shuffle, ytmusic-player-bar button[aria-label*='Перемешать' i], ytmusic-player-bar button[aria-label*='Shuffle' i]");
    if (shBtn) shuffle = shBtn.getAttribute("aria-pressed") === "true";
    const rpBtn = document.querySelector("ytmusic-player-bar tp-yt-paper-icon-button.repeat, ytmusic-player-bar button[aria-label*='Повтор' i], ytmusic-player-bar button[aria-label*='Repeat' i]");
    if (rpBtn) {
      const d = getDescriptor(rpBtn);
      if (d.includes("одного") || d.includes("one")) repeat = "track";
      else if (rpBtn.getAttribute("aria-pressed") === "true" || d.includes("всех") || d.includes("all")) repeat = "list";
      else repeat = "none";
    }
    const ytmVol = document.querySelector("ytmusic-player-bar #volume-slider");
    if (ytmVol && ytmVol.value !== undefined) {
      const v = Number(ytmVol.value);
      if (Number.isFinite(v)) volume = Math.round(Math.max(0, Math.min(100, v)));
    }
  } else if (sid === "soundcloud") {
    const scShuffle = document.querySelector(".playControls .shuffleControl");
    if (scShuffle) {
      shuffle =
        scShuffle.classList.contains("m-shuffling") ||
        scShuffle.getAttribute("aria-checked") === "true" ||
        scShuffle.getAttribute("aria-pressed") === "true";
    }
    const scRepeat = document.querySelector(".playControls .repeatControl");
    if (scRepeat) {
      const rd = getDescriptor(scRepeat);
      if (scRepeat.classList.contains("m-one") || rd.includes("repeat one")) repeat = "track";
      else if (scRepeat.classList.contains("m-all") || rd.includes("repeat all")) repeat = "list";
      else repeat = "none";
    }
    const scLike = document.querySelector(".playControls .sc-button-like, .playbackSoundBadge .sc-button-like");
    if (scLike) {
      liked =
        scLike.classList.contains("sc-button-selected") ||
        scLike.getAttribute("aria-pressed") === "true" ||
        scLike.getAttribute("aria-checked") === "true";
    }
    const scVolWrap = document.querySelector(".playControls .volume");
    if (scVolWrap) {
      muted = scVolWrap.classList.contains("muted");
    }
    const scVolSlider = document.querySelector(".playControls .volume__sliderWrapper[aria-valuenow]");
    if (scVolSlider) {
      const min = Number(scVolSlider.getAttribute("aria-valuemin") ?? 0);
      const max = Number(scVolSlider.getAttribute("aria-valuemax") ?? 1);
      const val = Number(scVolSlider.getAttribute("aria-valuenow"));
      if (Number.isFinite(val) && Number.isFinite(max) && max > min) {
        volume = Math.round(Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)));
      }
    }
    const scPos = document.querySelector(".playbackTimeline__timePassed span[aria-hidden='true'], .playbackTimeline__timePassed span:last-child");
    const scDur = document.querySelector(".playbackTimeline__duration span[aria-hidden='true'], .playbackTimeline__duration span:last-child");
    const pTxt = scPos ? parseTimeText(scPos.textContent) : null;
    const dTxt = scDur ? parseTimeText(scDur.textContent) : null;
    if (dTxt !== null && dTxt > 0) {
      duration = dTxt;
      position = pTxt !== null ? Math.min(dTxt, Math.max(0, pTxt)) : 0;
    }
    const scPlay = document.querySelector(".playControls .playControl");
    if (scPlay && isPlaying === null) {
      isPlaying = scPlay.classList.contains("playing");
    }
  }

  // Generic / fallback button scan across player bar
  for (const btn of buttons) {
    const desc = getDescriptor(btn);
    if (!desc) continue;

    if (shuffle === null && (desc.includes("shuffle") || desc.includes("перемеш") || desc.includes("вразброс") || desc.includes("случайн"))) {
      shuffle = isButtonActive(btn, desc);
    }

    if (repeat === null && (desc.includes("repeat") || desc.includes("повтор") || desc.includes("зацикл"))) {
      const isOne =
        desc.includes("repeat_one") ||
        desc.includes("repeat-1") ||
        desc.includes("repeatone") ||
        desc.includes("repeat1") ||
        desc.includes("один трек") ||
        desc.includes("текущ") ||
        desc.includes("повтор трека") ||
        desc.includes("повтор одного");
      if (isOne) repeat = "track";
      else if (isButtonActive(btn, desc) || desc.includes("плейлист") || desc.includes("повтор списка")) repeat = "list";
      else repeat = "none";
    }

    const isDislikeBtn =
      desc.includes("dislike") ||
      desc.includes("не нравится") ||
      desc.includes("не рекомендовать") ||
      desc.includes("дизлайк");
    if (disliked === null && isDislikeBtn) {
      disliked = isButtonActive(btn, desc);
    } else if (
      liked === null &&
      !isDislikeBtn &&
      (desc.includes("нравится") || desc.includes("like") || desc.includes("heart") || desc.includes("лайк") || desc.includes("коллекц") || desc.includes("favorite") || desc.includes("избран"))
    ) {
      liked = isButtonActive(btn, desc);
    }

    if (muted === null && (desc.includes("mute") || desc.includes("звук") || desc.includes("громк") || desc.includes("volume"))) {
      const pressed =
        btn.getAttribute("aria-pressed") === "true" ||
        btn.getAttribute("aria-checked") === "true" ||
        btn.getAttribute("data-active") === "true";
      muted = pressed || desc.includes("unmute") || desc.includes("включить звук") || desc.includes("без звука");
    }
  }

  // Volume sliders fallback
  if (volume === null) {
    const volContainers = [
      ...bars,
      ...document.querySelectorAll('[class*="ChangeVolume"], [class*="Volume" i], [data-test-id*="volume" i], [data-testid*="volume" i]')
    ];
    for (const container of volContainers) {
      if (volume !== null) break;
      for (const inp of container.querySelectorAll('input[type="range"]')) {
        const desc = getDescriptor(inp) + " " + getDescriptor(inp.parentElement);
        if (desc.includes("time") || desc.includes("seek") || desc.includes("progress") || desc.includes("время") || desc.includes("перемот")) continue;
        const min = Number(inp.min || 0);
        const max = Number(inp.max === "" ? 1 : inp.max);
        const val = Number(inp.value);
        if (!Number.isFinite(val) || !Number.isFinite(max) || max <= min) continue;
        if (desc.includes("vol") || desc.includes("громк") || desc.includes("звук") || max <= 1.05) {
          volume = Math.round(Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)));
          break;
        }
      }
      if (volume !== null) break;
      for (const sl of container.querySelectorAll('[role="slider"]')) {
        const desc = getDescriptor(sl) + " " + getDescriptor(sl.parentElement);
        if (desc.includes("time") || desc.includes("seek") || desc.includes("progress") || desc.includes("время")) continue;
        const nowAttr = sl.getAttribute("aria-valuenow");
        if (nowAttr !== null) {
          const min = Number(sl.getAttribute("aria-valuemin") ?? 0);
          const max = Number(sl.getAttribute("aria-valuemax") ?? 100);
          const val = Number(nowAttr);
          if (Number.isFinite(val) && Number.isFinite(max) && max > min) {
            volume = Math.round(Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)));
            break;
          }
        }
      }
    }
  }

  // Fallback volume from HTML5 <audio>/<video> (only when known music site or active media)
  if (volume === null && primaryMedia && (serviceMeta?.isKnownMusic || isPrimaryMediaActive) && Number.isFinite(primaryMedia.volume)) {
    volume = Math.round(Math.max(0, Math.min(100, primaryMedia.volume * 100)));
    if (muted === null) muted = Boolean(primaryMedia.muted);
  }
  if (volume !== null && muted === null) {
    muted = volume === 0;
  }

  // Seek bar fallback for duration/position if <audio> didn't provide it
  if (duration === null) {
    for (const bar of bars) {
      const seekInp = bar.querySelector('input[type="range"][aria-label*="время" i], input[type="range"][aria-label*="time" i], input[type="range"][class*="Timecode" i], input[type="range"][class*="Seek" i], input[type="range"][class*="Progress" i]');
      if (seekInp) {
        const max = Number(seekInp.max);
        const val = Number(seekInp.value);
        if (Number.isFinite(max) && max > 0 && Number.isFinite(val)) {
          duration = max;
          position = val;
          break;
        }
      }
      const roleSeek = bar.querySelector('[role="slider"][aria-valuemax], [role="progressbar"][aria-valuemax]');
      if (roleSeek) {
        const d = getDescriptor(roleSeek) + " " + getDescriptor(roleSeek.parentElement);
        if (d.includes("time") || d.includes("seek") || d.includes("progress") || d.includes("время") || d.includes("перемот") || d.includes("позиц") || sid === "spotify") {
          const max = Number(roleSeek.getAttribute("aria-valuemax"));
          const val = Number(roleSeek.getAttribute("aria-valuenow"));
          if (Number.isFinite(max) && max > 0 && Number.isFinite(val)) {
            duration = max;
            position = val;
            break;
          }
        }
      }
    }
  }

  if (duration === null) {
    for (const bar of bars) {
      const timeEls = Array.from(bar.querySelectorAll("span, div, time")).filter((el) => {
        if (el.children.length > 0) return false;
        return /^\s*\d{1,2}:\d{2}(?::\d{2})?\s*$/.test(el.textContent || "");
      });
      if (timeEls.length >= 2) {
        const t0 = parseTimeText(timeEls[0].textContent);
        const t1 = parseTimeText(timeEls[timeEls.length - 1].textContent);
        if (t0 !== null && t1 !== null && t1 > 0 && t1 >= t0) {
          position = t0;
          duration = t1;
          break;
        }
      }
    }
  }

  if (isPlaying === null) {
    for (const btn of buttons) {
      const desc = getDescriptor(btn);
      if (desc.includes("pause") || desc.includes("пауза")) {
        isPlaying = true;
        break;
      }
    }
  }

  const hasSearchInput = Boolean(
    document.querySelector('input[type="search"], input[placeholder*="поиск" i], input[placeholder*="search" i], input[aria-label*="поиск" i], input[aria-label*="search" i]')
  );

  const capabilities = {
    like: liked !== null || sid === "yandex" || sid === "spotify" || sid === "ytmusic" || (sid === "soundcloud" && bars.length > 0) || sid === "vk",
    dislike: disliked !== null || sid === "yandex" || sid === "ytmusic",
    shuffle: shuffle !== null || sid === "yandex" || sid === "spotify" || sid === "ytmusic" || (sid === "soundcloud" && bars.length > 0) || sid === "vk",
    repeat: repeat !== null || sid === "yandex" || sid === "spotify" || sid === "ytmusic" || (sid === "soundcloud" && bars.length > 0) || sid === "vk",
    volume: volume !== null || primaryMedia !== null,
    seek: duration !== null || primaryMedia !== null,
    lyrics: Boolean(current),
    quickVibe: sid !== "generic" || Boolean(primaryMedia) || Boolean(title),
    quickCollection: sid !== "generic" || Boolean(serviceMeta?.customConfig?.collectionUrl),
    quickSearch: sid !== "generic" || Boolean(serviceMeta?.customConfig?.searchTemplate) || hasSearchInput
  };

  return {
    serviceId: sid,
    serviceName: serviceMeta?.serviceName || location.hostname,
    siteOrigin: location.origin,
    browserName: browserName || "Браузер",
    capabilities,
    hasActiveMedia: Boolean(title || isPrimaryMediaActive || isPlaying === true),
    current,
    next,
    shuffle,
    repeat,
    liked,
    disliked,
    volume,
    muted,
    title,
    artist,
    coverUrl,
    isPlaying,
    position,
    duration
  };
}

function executeInPageCommand(cmd, serviceMeta) {
  const sid = serviceMeta?.serviceId || "generic";

  function realClick(el) {
    if (!el) return false;
    if (el.tagName === "BUTTON") {
      el.click();
      return true;
    }
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2
    };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
    return true;
  }

  function isVisible(el) {
    if (!el || el.disabled || el.getAttribute?.("aria-disabled") === "true") return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.pointerEvents === "none") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function getDesc(btn) {
    const parts = [
      btn.getAttribute?.("data-test-id") || "",
      btn.getAttribute?.("data-testid") || "",
      btn.getAttribute?.("aria-label") || "",
      btn.getAttribute?.("title") || "",
      typeof btn.className === "string" ? btn.className : ""
    ];
    if (btn.querySelectorAll) {
      for (const el of btn.querySelectorAll("use, svg")) {
        parts.push(el.getAttribute("href") || "", el.getAttribute("xlink:href") || "");
      }
    }
    return parts.join(" ").toLowerCase();
  }

  const barSelectors = [
    '[class*="PlayerBarDesktop"]',
    '[class*="VibePlayerBar"]',
    '[class*="PlayerBar"]',
    '[data-testid="now-playing-bar"]',
    "ytmusic-player-bar",
    ".playControls",
    ".audio_page_player",
    ".top_audio_player",
    '[class*="player" i]',
    "footer"
  ];

  function getCandidateButtons() {
    let list = [];
    for (const sel of barSelectors) {
      for (const bar of document.querySelectorAll(sel)) {
        list.push(...Array.from(bar.querySelectorAll('button, [role="button"]')).filter(isVisible));
      }
    }
    if (list.length === 0) {
      const vh = window.innerHeight || 800;
      const all = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);
      list = all.filter((b) => b.getBoundingClientRect().top >= vh - 200);
      if (list.length === 0) list = all;
    }
    return list;
  }

  if (cmd.startsWith("volume:")) {
    const clamped = Math.max(0, Math.min(100, Number(cmd.slice(7)) || 0));

    if (sid === "spotify") {
      const spBar =
        document.querySelector('[data-testid="volume-bar"] [data-testid="progress-bar"]') ||
        document.querySelector('[data-testid="volume-bar"] [data-testid="progress-bar-background"]');
      if (spBar) {
        const rect = spBar.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const ratio = clamped / 100;
          const cx = rect.left + Math.max(1, Math.min(rect.width - 1, rect.width * ratio));
          const cy = rect.top + rect.height / 2;
          const pOpts = {
            bubbles: true,
            cancelable: true,
            view: window,
            button: 0,
            buttons: 1,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
            clientX: cx,
            clientY: cy
          };
          const mOpts = {
            bubbles: true,
            cancelable: true,
            view: window,
            button: 0,
            buttons: 1,
            which: 1,
            clientX: cx,
            clientY: cy
          };
          spBar.dispatchEvent(new PointerEvent("pointerdown", pOpts));
          spBar.dispatchEvent(new MouseEvent("mousedown", mOpts));
          spBar.dispatchEvent(new PointerEvent("pointermove", pOpts));
          spBar.dispatchEvent(new MouseEvent("mousemove", mOpts));
          spBar.dispatchEvent(new PointerEvent("pointerup", { ...pOpts, buttons: 0 }));
          spBar.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
          spBar.dispatchEvent(new MouseEvent("click", { ...mOpts, buttons: 0 }));
          return true;
        }
      }

      const spInp = document.querySelector('[data-testid="volume-bar"] input[type="range"]');
      if (spInp) {
        const min = Number(spInp.min === "" ? 0 : spInp.min);
        const max = Number(spInp.max === "" ? 1 : spInp.max);
        const val = min + ((max - min) * clamped) / 100;
        const formatted = max <= 1.05 ? String(Number(val.toFixed(3))) : String(Math.round(val));
        const prev = spInp.value;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(spInp, formatted);
        else spInp.value = formatted;
        if (spInp._valueTracker) spInp._valueTracker.setValue(prev === formatted ? "" : prev);
        spInp.dispatchEvent(new Event("input", { bubbles: true }));
        spInp.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }

    if (sid === "soundcloud") {
      const volWrap = document.querySelector(".playControls .volume");
      const sliderWrap = document.querySelector(".playControls .volume__sliderWrapper");
      const sliderBg = document.querySelector(".playControls .volume__sliderBackground") || sliderWrap;
      if (volWrap && sliderWrap && sliderBg) {
        const wasExpanded = volWrap.classList.contains("expanded");
        const prevDisplay = sliderWrap.style.display;
        const prevVis = sliderWrap.style.visibility;
        if (!wasExpanded) volWrap.classList.add("expanded");
        sliderWrap.style.display = "block";
        sliderWrap.style.visibility = "visible";

        const rect = sliderBg.getBoundingClientRect();
        let ok = false;
        if (rect.width > 0 && rect.height >= 20) {
          const isVertical = rect.height > rect.width * 1.5;
          const ratio = clamped / 100;
          const cx = isVertical ? rect.left + rect.width / 2 : rect.left + Math.max(1, Math.min(rect.width - 1, rect.width * ratio));
          const cy = isVertical ? rect.bottom - Math.max(1, Math.min(rect.height - 1, rect.height * ratio)) : rect.top + rect.height / 2;
          const mOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, which: 1, clientX: cx, clientY: cy };
          // Dispatch only mousedown/mousemove/mouseup on sliderWrap (never click, which bubbles to .volume and toggles mute)
          sliderWrap.dispatchEvent(new MouseEvent("mousedown", mOpts));
          sliderWrap.dispatchEvent(new MouseEvent("mousemove", mOpts));
          sliderWrap.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
          ok = true;
        }

        sliderWrap.style.display = prevDisplay;
        sliderWrap.style.visibility = prevVis;
        if (!wasExpanded) volWrap.classList.remove("expanded");
        if (ok) return true;
      }
    }

    if (sid === "ytmusic") {
      const ytmVol = document.querySelector("ytmusic-player-bar #volume-slider");
      if (ytmVol) {
        ytmVol.value = clamped;
        ytmVol.dispatchEvent(new Event("input", { bubbles: true }));
        ytmVol.dispatchEvent(new Event("change", { bubbles: true }));
        const ytmVideo = document.querySelector("video");
        if (ytmVideo) {
          ytmVideo.volume = clamped / 100;
          if (clamped > 0) ytmVideo.muted = false;
        }
        return true;
      }
    }

    // Wake up hover volume sliders & update range/role sliders
    const containers = [
      ...document.querySelectorAll(barSelectors.join(",")),
      ...document.querySelectorAll('[class*="ChangeVolume"], [class*="Volume" i], [data-test-id*="volume" i], [data-testid*="volume" i]')
    ];
    for (const c of containers) {
      for (const b of c.querySelectorAll('button, [role="button"]')) {
        const d = getDesc(b);
        if (d.includes("volume") || d.includes("mute") || d.includes("громк") || d.includes("звук")) {
          b.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
          b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        }
      }
    }

    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    for (const c of containers) {
      for (const inp of c.querySelectorAll('input[type="range"]')) {
        const d = getDesc(inp) + " " + getDesc(inp.parentElement);
        if (d.includes("time") || d.includes("seek") || d.includes("progress") || d.includes("время") || d.includes("перемот")) continue;
        const min = Number(inp.min || 0);
        const max = Number(inp.max === "" ? 1 : inp.max);
        if (!Number.isFinite(max) || max <= min) continue;
        if (!(d.includes("vol") || d.includes("громк") || d.includes("звук") || max <= 1.05)) continue;
        const targetVal = min + ((max - min) * clamped) / 100;
        const formatted = max <= 1.05 ? String(Number(targetVal.toFixed(3))) : String(Math.round(targetVal));
        const prev = inp.value;
        if (nativeSetter) nativeSetter.call(inp, formatted);
        else inp.value = formatted;
        if (inp._valueTracker) inp._valueTracker.setValue(prev === formatted ? "" : prev);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
      for (const sl of c.querySelectorAll('[role="slider"]')) {
        const d = getDesc(sl) + " " + getDesc(sl.parentElement);
        if (d.includes("time") || d.includes("seek") || d.includes("progress") || d.includes("время")) continue;
        const rect = sl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const isVertical = rect.height > rect.width * 1.5;
        const ratio = clamped / 100;
        const clientX = isVertical ? rect.left + rect.width / 2 : rect.left + rect.width * ratio;
        const clientY = isVertical ? rect.bottom - rect.height * ratio : rect.top + rect.height / 2;
        const opts = { bubbles: true, cancelable: true, view: window, clientX, clientY };
        sl.dispatchEvent(new PointerEvent("pointerdown", opts));
        sl.dispatchEvent(new MouseEvent("mousedown", opts));
        sl.dispatchEvent(new PointerEvent("pointerup", opts));
        sl.dispatchEvent(new MouseEvent("mouseup", opts));
        sl.dispatchEvent(new MouseEvent("click", opts));
        return true;
      }
    }

    const media = Array.from(document.querySelectorAll("audio, video")).find((m) => Number.isFinite(m.duration) && m.duration > 0);
    if (media) {
      media.volume = clamped / 100;
      if (clamped > 0) media.muted = false;
      return true;
    }
    return false;
  }

  if (cmd.startsWith("mute:")) {
    const targetMuted = cmd.slice(5) === "true";
    if (sid === "spotify") {
      const spMute = document.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
      if (spMute) {
        const md = getDesc(spMute);
        const isMuted = md.includes("включить звук") || md.includes("unmute");
        if (isMuted !== targetMuted) spMute.click();
        return true;
      }
    }
    for (const btn of getCandidateButtons()) {
      const desc = getDesc(btn);
      if (!(desc.includes("mute") || desc.includes("звук") || desc.includes("громк") || desc.includes("volume"))) continue;
      const isMuted =
        btn.getAttribute("aria-pressed") === "true" ||
        btn.getAttribute("data-active") === "true" ||
        desc.includes("unmute") ||
        desc.includes("включить звук") ||
        desc.includes("без звука");
      if (isMuted !== targetMuted) btn.click();
      return true;
    }
    const media = Array.from(document.querySelectorAll("audio, video")).find((m) => Number.isFinite(m.duration) && m.duration > 0);
    if (media) {
      media.muted = targetMuted;
      return true;
    }
    return false;
  }

  if (cmd.startsWith("seek:") || cmd.startsWith("seek_delta:")) {
    const isDelta = cmd.startsWith("seek_delta:");
    const rawSec = Number(cmd.slice(isDelta ? 11 : 5));
    if (!Number.isFinite(rawSec) || (!isDelta && rawSec < 0)) return false;

    if (sid === "spotify") {
      const parseTime = (txt) => {
        const m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(txt || "");
        if (!m) return null;
        return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
      };
      const durSec = parseTime(document.querySelector('[data-testid="playback-duration"]')?.textContent);
      const posSec = parseTime(document.querySelector('[data-testid="playback-position"]')?.textContent) ?? 0;
      const targetSec = durSec && durSec > 0
        ? (isDelta ? Math.max(0, Math.min(durSec, posSec + rawSec)) : Math.max(0, Math.min(durSec, rawSec)))
        : null;

      if (targetSec !== null) {
        const ratio = Math.max(0, Math.min(1, targetSec / durSec));
        const bar =
          document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar-background"]') ||
          document.querySelector('[data-testid="playback-progressbar"] [data-testid="progress-bar"]') ||
          document.querySelector('[data-testid="playback-progressbar"]');
        if (bar) {
          const rect = bar.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const cx = rect.left + Math.max(1, Math.min(rect.width - 1, rect.width * ratio));
            const cy = rect.top + rect.height / 2;
            const pOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: cx, clientY: cy };
            const mOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, which: 1, clientX: cx, clientY: cy };
            bar.dispatchEvent(new PointerEvent("pointerdown", pOpts));
            bar.dispatchEvent(new MouseEvent("mousedown", mOpts));
            bar.dispatchEvent(new PointerEvent("pointermove", pOpts));
            bar.dispatchEvent(new MouseEvent("mousemove", mOpts));
            bar.dispatchEvent(new PointerEvent("pointerup", { ...pOpts, buttons: 0 }));
            bar.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
            bar.dispatchEvent(new MouseEvent("click", { ...mOpts, buttons: 0 }));
            console.debug("[Ember Bridge] Spotify seek click", { targetSec, durSec, ratio });
            return true;
          }
        }

        const spRange = document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
        if (spRange) {
          const rMax = Number(spRange.max) || durSec;
          const scaled = Math.round(ratio * rMax);
          const prev = spRange.value;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (setter) setter.call(spRange, String(scaled));
          else spRange.value = String(scaled);
          if (spRange._valueTracker) spRange._valueTracker.setValue(prev === String(scaled) ? "" : prev);
          spRange.dispatchEvent(new Event("input", { bubbles: true }));
          spRange.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }
      }
    }

    if (sid === "soundcloud") {
      const scBar = document.querySelector(".playbackTimeline__progressWrapper[aria-valuemax]");
      if (scBar) {
        const max = Number(scBar.getAttribute("aria-valuemax")) || 0;
        const cur = Number(scBar.getAttribute("aria-valuenow")) || 0;
        if (max > 0) {
          const targetSec = isDelta ? Math.max(0, Math.min(max, cur + rawSec)) : Math.max(0, Math.min(max, rawSec));
          const ratio = Math.max(0, Math.min(1, targetSec / max));
          const rectEl = scBar.querySelector(".playbackTimeline__progressBackground") || scBar;
          const rect = rectEl.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const cx = rect.left + Math.max(1, Math.min(rect.width - 1, rect.width * ratio));
            const cy = rect.top + rect.height / 2;
            const mOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, which: 1, clientX: cx, clientY: cy };
            scBar.dispatchEvent(new MouseEvent("mousedown", mOpts));
            scBar.dispatchEvent(new MouseEvent("mousemove", mOpts));
            scBar.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
            return true;
          }
        }
      }
    }

    const media = Array.from(document.querySelectorAll("audio, video")).find((m) => Number.isFinite(m.duration) && m.duration > 0);
    if (media && sid !== "spotify") {
      const nextTime = isDelta ? media.currentTime + rawSec : rawSec;
      media.currentTime = Math.max(0, Math.min(media.duration, nextTime));
      return true;
    }

    const seekInp = document.querySelector('input[type="range"][aria-label*="время" i], input[type="range"][aria-label*="time" i], input[type="range"][class*="Timecode" i], input[type="range"][class*="Seek" i], input[type="range"][class*="Progress" i]');
    if (seekInp) {
      const max = Number(seekInp.max) || 0;
      const cur = Number(seekInp.value) || 0;
      const targetVal = isDelta ? Math.max(0, max > 0 ? Math.min(max, cur + rawSec) : cur + rawSec) : rawSec;
      const prev = seekInp.value;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(seekInp, String(targetVal));
      else seekInp.value = String(targetVal);
      if (seekInp._valueTracker) seekInp._valueTracker.setValue(prev === String(targetVal) ? "" : prev);
      seekInp.dispatchEvent(new Event("input", { bubbles: true }));
      seekInp.dispatchEvent(new Event("change", { bubbles: true }));
      const rect = seekInp.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && max > 0) {
        const ratio = Math.max(0, Math.min(1, targetVal / max));
        const cx = rect.left + rect.width * ratio;
        const cy = rect.top + rect.height / 2;
        const pOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: cx, clientY: cy };
        const mOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, which: 1, clientX: cx, clientY: cy };
        seekInp.dispatchEvent(new PointerEvent("pointerdown", pOpts));
        seekInp.dispatchEvent(new MouseEvent("mousedown", mOpts));
        seekInp.dispatchEvent(new PointerEvent("pointerup", { ...pOpts, buttons: 0 }));
        seekInp.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
        seekInp.dispatchEvent(new MouseEvent("click", { ...mOpts, buttons: 0 }));
      }
      return true;
    }

    const roleSliders = document.querySelectorAll('[data-testid="playback-progressbar"] [role="slider"], [class*="PlayerBar"] [role="slider"][aria-valuemax], [class*="PlayerBar"] [role="progressbar"][aria-valuemax], [role="slider"][aria-valuemax], [role="progressbar"][aria-valuemax]');
    let roleSeek = null;
    for (const sl of roleSliders) {
      const sd = getDesc(sl) + " " + getDesc(sl.parentElement);
      if (sl.closest('[data-testid="playback-progressbar"]') || sd.includes("time") || sd.includes("seek") || sd.includes("progress") || sd.includes("время") || sd.includes("перемот") || sd.includes("позиц")) {
        roleSeek = sl;
        break;
      }
    }
    if (roleSeek) {
      const max = Number(roleSeek.getAttribute("aria-valuemax")) || 0;
      const cur = Number(roleSeek.getAttribute("aria-valuenow")) || 0;
      if (max > 0) {
        const targetSec = isDelta ? Math.max(0, Math.min(max, cur + rawSec)) : Math.max(0, Math.min(max, rawSec));
        const rect = roleSeek.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const ratio = Math.max(0, Math.min(1, targetSec / max));
          const cx = rect.left + rect.width * ratio;
          const cy = rect.top + rect.height / 2;
          const pOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: cx, clientY: cy };
          const mOpts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, which: 1, clientX: cx, clientY: cy };
          roleSeek.dispatchEvent(new PointerEvent("pointerdown", pOpts));
          roleSeek.dispatchEvent(new MouseEvent("mousedown", mOpts));
          roleSeek.dispatchEvent(new PointerEvent("pointermove", pOpts));
          roleSeek.dispatchEvent(new MouseEvent("mousemove", mOpts));
          roleSeek.dispatchEvent(new PointerEvent("pointerup", { ...pOpts, buttons: 0 }));
          roleSeek.dispatchEvent(new MouseEvent("mouseup", { ...mOpts, buttons: 0 }));
          roleSeek.dispatchEvent(new MouseEvent("click", { ...mOpts, buttons: 0 }));
          return true;
        }
      }
    }
    return false;
  }

  // Service-specific fast selectors for standard controls
  if (sid === "spotify") {
    const spMap = {
      playpause: '[data-testid="control-button-playpause"]',
      next: '[data-testid="control-button-skip-forward"]',
      prev: '[data-testid="control-button-skip-back"]',
      shuffle: '[data-testid="control-button-shuffle"]',
      repeat: '[data-testid="control-button-repeat"]',
      like: '[data-testid="now-playing-widget"] [data-testid="add-button"], [data-testid="now-playing-widget"] button[aria-label*="медиатек" i], [data-testid="now-playing-widget"] button[aria-label*="Любим" i], [data-testid="now-playing-widget"] button[aria-label*="Save to" i]'
    };
    if (spMap[cmd]) {
      const el = document.querySelector(spMap[cmd]);
      if (el && isVisible(el)) return realClick(el);
    }
  } else if (sid === "ytmusic") {
    const ytmMap = {
      playpause: "ytmusic-player-bar #play-pause-button",
      next: "ytmusic-player-bar .next-button",
      prev: "ytmusic-player-bar .previous-button",
      shuffle: "ytmusic-player-bar .shuffle",
      repeat: "ytmusic-player-bar .repeat",
      like: "ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like button",
      dislike: "ytmusic-player-bar ytmusic-like-button-renderer #button-shape-dislike button"
    };
    if (ytmMap[cmd]) {
      const el = document.querySelector(ytmMap[cmd]);
      if (el && isVisible(el)) return realClick(el);
    }
  } else if (sid === "soundcloud") {
    const scMap = {
      playpause: ".playControls .playControl",
      next: ".playControls .skipControl__next",
      prev: ".playControls .skipControl__previous",
      shuffle: ".playControls .shuffleControl",
      repeat: ".playControls .repeatControl",
      like: ".playControls .sc-button-like, .playbackSoundBadge .sc-button-like"
    };
    if (scMap[cmd]) {
      const el = document.querySelector(scMap[cmd]);
      if (el && isVisible(el)) return realClick(el);
    }
  }

  // Generic / Yandex button matching
  const candidates = getCandidateButtons();
  const target = candidates.find((btn) => {
    const desc = getDesc(btn);
    if (!desc) return false;
    const isDislikeText = desc.includes("dislike") || desc.includes("не нравится") || desc.includes("не рекомендовать") || desc.includes("дизлайк");
    if (cmd === "dislike") return isDislikeText;
    if (cmd === "shuffle") return desc.includes("shuffle") || desc.includes("перемеш") || desc.includes("вразброс") || desc.includes("случайн");
    if (cmd === "repeat") return desc.includes("repeat") || desc.includes("повтор") || desc.includes("зацикл");
    if (cmd === "prev") return desc.includes("prev") || desc.includes("previous") || desc.includes("предыдущ") || desc.includes("назад");
    if (cmd === "next") return desc.includes("next") || desc.includes("следующ") || desc.includes("вперёд") || desc.includes("вперед");
    if (cmd === "playpause") {
      if (desc.includes("volume") || desc.includes("звук") || desc.includes("mute")) return false;
      const label = (btn.getAttribute("aria-label") || btn.getAttribute("title") || "").toLowerCase();
      const tid = (btn.getAttribute("data-test-id") || btn.getAttribute("data-testid") || "").toLowerCase();
      return (
        tid.includes("play") ||
        tid.includes("pause") ||
        label.includes("воспроизвед") ||
        label.includes("играть") ||
        label.includes("приостанов") ||
        label.includes("возобнов") ||
        label.includes("пауза") ||
        label === "play" ||
        label === "pause"
      );
    }
    if (cmd === "like") {
      if (isDislikeText) return false;
      return desc.includes("нравится") || desc.includes("like") || desc.includes("heart") || desc.includes("лайк") || desc.includes("коллекц") || desc.includes("favorite") || desc.includes("избран");
    }
    return false;
  });

  if (target) return realClick(target);

  if (cmd === "playpause") {
    const media = Array.from(document.querySelectorAll("audio, video")).find((m) => Number.isFinite(m.duration) && m.duration > 0);
    if (media) {
      if (media.paused) void media.play().catch(() => {});
      else media.pause();
      return true;
    }
  }

  return false;
}

function tryLaunchPageAction(action, serviceMeta) {
  const sid = serviceMeta?.serviceId || "generic";

  function realClick(el) {
    if (!el) return false;
    if (el.tagName === "BUTTON") {
      el.click();
      return true;
    }
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
    return true;
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  if (sid === "spotify") {
    if (action === "play_collection") {
      const greenPlay = document.querySelector('[data-testid="action-bar-row"] [data-testid="play-button"], main [data-testid="play-button"]');
      if (isVisible(greenPlay)) return realClick(greenPlay);
    } else {
      const playCardBtn = document.querySelector('main [data-testid="play-button"]');
      if (isVisible(playCardBtn)) return realClick(playCardBtn);
    }
    return false;
  }

  if (sid === "ytmusic") {
    const playBtn = document.querySelector('ytmusic-play-button-renderer, ytmusic-shelf-renderer button[aria-label*="Воспроизвести" i], ytmusic-shelf-renderer button[aria-label*="Play" i], ytmusic-responsive-header-renderer button[aria-label*="Перемешать" i], ytmusic-responsive-header-renderer button[aria-label*="Воспроизвести" i]');
    if (isVisible(playBtn)) return realClick(playBtn);
    return false;
  }

  if (sid === "soundcloud") {
    const playBtn = document.querySelector(".collection__likesSection .sc-button-play, main .sc-button-play, .playControls .playControl");
    if (isVisible(playBtn)) return realClick(playBtn);
    return false;
  }

  if (sid === "vk") {
    const playBtn = document.querySelector('.audio_page_player_play, .top_audio_player_play, button[aria-label*="Воспроизвести" i], button[aria-label*="Слушать" i], button[aria-label*="Play" i]');
    if (isVisible(playBtn)) return realClick(playBtn);
    return false;
  }

  // Yandex Music full Vibe / Collection launch heuristics
  if (sid === "yandex") {
    const isInChromeOrBar = (el) =>
      !!el.closest('nav, aside, footer, [class*="Sidebar" i], [class*="Navbar" i], [class*="PlayerBar" i]');
    const getBtnDesc = (btn) => {
      const parts = [
        btn.getAttribute("data-test-id") || "",
        btn.getAttribute("data-testid") || "",
        btn.getAttribute("aria-label") || "",
        btn.getAttribute("title") || "",
        btn.innerText || "",
        typeof btn.className === "string" ? btn.className : ""
      ];
      for (const el of btn.querySelectorAll("use, svg")) {
        parts.push(el.getAttribute("href") || "", el.getAttribute("xlink:href") || "");
      }
      return parts.join(" ").toLowerCase();
    };
    const isIgnored = (desc) =>
      desc.includes("playbuttonwithcover") ||
      desc.includes("настро") ||
      desc.includes("setting") ||
      desc.includes("tune") ||
      desc.includes("filter") ||
      desc.includes("close") ||
      desc.includes("закры") ||
      desc.includes("share") ||
      desc.includes("подел") ||
      desc.includes("chevron") ||
      desc.includes("arrow") ||
      desc.includes("prev") ||
      desc.includes("next") ||
      desc.includes("назад") ||
      desc.includes("впер");

    if (action === "play_collection") {
      const colPlay = document.querySelector(
        'button[data-test-id*="PLAY" i], [data-test-id*="PLAY_BUTTON" i] button, button[aria-label*="Слушать" i], button[aria-label*="Воспроизвести" i], button[class*="PlayButton" i]'
      );
      if (isVisible(colPlay) && !isInChromeOrBar(colPlay)) return realClick(colPlay);
    } else {
      const isYellowColor = (val) => {
        if (!val) return false;
        const lower = val.toLowerCase();
        if (lower.includes("#fc0") || lower.includes("#ffcc00") || lower.includes("#ffdb4d") || lower.includes("#fed42b")) return true;
        const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(lower);
        if (!m) return false;
        return Number(m[1]) >= 200 && Number(m[2]) >= 160 && Number(m[3]) <= 120;
      };
      const yellowCands = Array.from(document.body.querySelectorAll("*")).filter((el) => {
        if (!isVisible(el) || isInChromeOrBar(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top < 20 || r.top > 800 || r.width < 28 || r.height < 28 || r.width > 360 || r.height > 360) return false;
        const cs = getComputedStyle(el);
        return isYellowColor(cs.backgroundColor) || isYellowColor(cs.backgroundImage) || isYellowColor(cs.fill) || isYellowColor(el.getAttribute("fill"));
      });
      for (const el of yellowCands) {
        const target = el.closest('button, [role="button"]') || el;
        if (isIgnored(getBtnDesc(target))) continue;
        const cs = getComputedStyle(target);
        if (target.matches('button, [role="button"]') || cs.cursor === "pointer") {
          return realClick(target);
        }
      }

      const vibeBoxes = Array.from(
        document.body.querySelectorAll('[data-test-id*="VIBE" i], [class*="VibeBlock" i], [class*="MyVibe" i], [class*="VibeAnimation" i], [class*="Vibe_" i], [class*="Vibe" i]')
      ).filter((box) => isVisible(box) && !isInChromeOrBar(box));
      const vibeBtns = [];
      for (const box of vibeBoxes) {
        for (const b of box.querySelectorAll('button, [role="button"]')) {
          if (isVisible(b) && !isInChromeOrBar(b) && b.tagName !== "A" && !isIgnored(getBtnDesc(b))) {
            vibeBtns.push(b);
          }
        }
      }
      if (vibeBtns.length > 0) {
        vibeBtns.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height);
        return realClick(vibeBtns[0]);
      }
    }
    return false;
  }

  const heroBtn = Array.from(document.querySelectorAll('main button, [role="main"] button, button')).find((b) => {
    if (!isVisible(b)) return false;
    const text = (b.innerText || b.getAttribute("aria-label") || b.getAttribute("title") || "").toLowerCase();
    return text.includes("слушать") || text.includes("play") || text.includes("воспроизвест") || text.includes("запуст");
  });
  if (heroBtn) return realClick(heroBtn);

  const media = Array.from(document.querySelectorAll("audio, video")).find((m) => Number.isFinite(m.duration) && m.duration > 0);
  if (media && media.paused) {
    void media.play().catch(() => {});
    return true;
  }
  return false;
}

function tryGenericPageSearch(query) {
  const inputs = Array.from(
    document.querySelectorAll('input[type="search"], input[placeholder*="поиск" i], input[placeholder*="search" i], input[aria-label*="поиск" i], input[aria-label*="search" i]')
  );
  const target = inputs.find((inp) => {
    const r = inp.getBoundingClientRect();
    return r.width > 40 && r.height > 15;
  });
  if (!target) return false;

  target.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(target, query);
  else target.value = query;
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.dispatchEvent(new Event("change", { bubbles: true }));

  const form = target.closest("form");
  if (form) {
    form.requestSubmit ? form.requestSubmit() : form.submit();
    return true;
  }

  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  return true;
}

async function waitForTabComplete(tabId, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.status === "complete") return;
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function navigateAndRetryAction(tabId, targetUrl, action, serviceMeta) {
  await chrome.tabs.update(tabId, { url: targetUrl, active: true });
  await waitForTabComplete(tabId, 8000);
  for (let i = 0; i < 16; i++) {
    await new Promise((r) => setTimeout(r, 450));
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        func: tryLaunchPageAction,
        args: [action, serviceMeta]
      });
      if (res?.[0]?.result) return true;
    } catch {
      // Hydrating
    }
  }
  return false;
}

function getNavigationUrls(serviceMeta, origin) {
  const sid = serviceMeta?.serviceId || "generic";
  if (sid === "yandex") {
    return { vibe: `${origin}/`, collection: `${origin}/collection`, search: (q) => `${origin}/search?text=${encodeURIComponent(q)}` };
  }
  if (sid === "spotify") {
    return { vibe: `${origin}/`, collection: `${origin}/collection/tracks`, search: (q) => `${origin}/search/${encodeURIComponent(q)}` };
  }
  if (sid === "ytmusic") {
    return { vibe: `${origin}/`, collection: `${origin}/playlist?list=LM`, search: (q) => `${origin}/search?q=${encodeURIComponent(q)}` };
  }
  if (sid === "soundcloud") {
    return { vibe: `${origin}/discover`, collection: `${origin}/you/likes`, search: (q) => `${origin}/search?q=${encodeURIComponent(q)}` };
  }
  if (sid === "vk") {
    return { vibe: `${origin}/`, collection: "https://vk.com/audios0", search: (q) => `https://vk.com/audio?q=${encodeURIComponent(q)}` };
  }
  const custom = serviceMeta?.customConfig;
  return {
    vibe: custom?.baseUrl || `${origin}/`,
    collection: custom?.collectionUrl || custom?.baseUrl || `${origin}/`,
    search: (q) => {
      if (custom?.searchTemplate) {
        if (custom.searchTemplate.toLowerCase().includes("{query}")) {
          return custom.searchTemplate.replace(/\{query\}/gi, encodeURIComponent(q));
        }
        const sep = custom.searchTemplate.includes("?") ? "&" : "?";
        return `${custom.searchTemplate}${sep}q=${encodeURIComponent(q)}`;
      }
      return null;
    }
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function syncCustomSitesPassively(force = false) {
  const now = Date.now();
  if (!force && now - lastPassiveSyncAt < 4000) return;
  lastPassiveSyncAt = now;
  try {
    const res = await fetchWithTimeout(PASSIVE_POLL_URL, { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.customSites)) {
      cachedCustomSites = data.customSites;
    }
  } catch {
    // Ember offline
  }
}

async function pollEmber() {
  try {
    await syncCustomSitesPassively(false);

    const tabs = await chrome.tabs.query({});
    const targetTab = EmberBridgeCore.selectTargetTab(tabs, cachedCustomSites);
    if (!targetTab || !targetTab.id) {
      return;
    }

    const rawMeta = EmberBridgeCore.detectServiceByUrl(targetTab.url, cachedCustomSites);
    const serviceMeta = EmberBridgeCore.resolveEffectiveTabServiceMeta(targetTab, rawMeta);
    const browserName = EmberBridgeCore.inferBrowserName(navigator.userAgent);

    // Probe state BEFORE calling active /poll if this is an unknown non-audible tab
    const stateRes = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: readUniversalMediaState,
      args: [serviceMeta, browserName]
    });

    let state = stateRes?.[0]?.result;
    const tabJustOpenedOrKnown = serviceMeta.isKnownMusic || Boolean(targetTab.audible) || Boolean(state?.hasActiveMedia);
    if (!tabJustOpenedOrKnown) {
      return;
    }

    const pollUrl = `${POLL_URL}?serviceId=${encodeURIComponent(serviceMeta.serviceId)}`;
    const pollRes = await fetchWithTimeout(pollUrl, { cache: "no-store" });
    if (!pollRes.ok) return;

    const pollData = await pollRes.json();
    if (Array.isArray(pollData?.customSites)) {
      cachedCustomSites = pollData.customSites;
    }

    let executedCommand = false;
    if (pollData && pollData.command) {
      executedCommand = true;
      const cmd = String(pollData.command);
      const origin = serviceMeta.origin || new URL(targetTab.url).origin;
      const nav = getNavigationUrls(serviceMeta, origin);

      if (cmd === "play_vibe") {
        let clicked = false;
        for (let attempt = 0; attempt < 12 && !clicked; attempt++) {
          const direct = await chrome.scripting.executeScript({
            target: { tabId: targetTab.id },
            func: tryLaunchPageAction,
            args: ["play_vibe", serviceMeta]
          });
          clicked = Boolean(direct?.[0]?.result);
          if (!clicked) await new Promise((r) => setTimeout(r, 450));
        }
        if (!clicked && EmberBridgeCore.shouldNavigateForVibe(targetTab.url, nav.vibe)) {
          await navigateAndRetryAction(targetTab.id, nav.vibe, "play_vibe", serviceMeta);
        }
      } else if (cmd === "play_collection") {
        const currentUrl = targetTab.url || "";
        const targetCol = nav.collection;
        const alreadyThere = currentUrl.startsWith(targetCol) || currentUrl.includes("/collection") || currentUrl.includes("/likes") || currentUrl.includes("/audios");
        if (alreadyThere) {
          let clicked = false;
          for (let attempt = 0; attempt < 12 && !clicked; attempt++) {
            const direct = await chrome.scripting.executeScript({
              target: { tabId: targetTab.id },
              func: tryLaunchPageAction,
              args: ["play_collection", serviceMeta]
            });
            clicked = Boolean(direct?.[0]?.result);
            if (!clicked) await new Promise((r) => setTimeout(r, 450));
          }
          if (!clicked && EmberBridgeCore.shouldNavigateForVibe(currentUrl, targetCol)) {
            await navigateAndRetryAction(targetTab.id, targetCol, "play_collection", serviceMeta);
          }
        } else {
          await navigateAndRetryAction(targetTab.id, targetCol, "play_collection", serviceMeta);
        }
      } else if (cmd.startsWith("search:")) {
        const query = cmd.slice(7).trim();
        if (query) {
          const searchUrl = nav.search(query);
          if (searchUrl) {
            await chrome.tabs.update(targetTab.id, { url: searchUrl, active: true });
          } else {
            await chrome.scripting.executeScript({
              target: { tabId: targetTab.id },
              func: tryGenericPageSearch,
              args: [query]
            });
          }
        }
      } else if (cmd === "playpause") {
        let ok = false;
        for (let attempt = 0; attempt < 12 && !ok; attempt++) {
          const direct = await chrome.scripting.executeScript({
            target: { tabId: targetTab.id },
            func: executeInPageCommand,
            args: ["playpause", serviceMeta]
          });
          ok = Boolean(direct?.[0]?.result);
          if (!ok) {
            const fallback = await chrome.scripting.executeScript({
              target: { tabId: targetTab.id },
              func: tryLaunchPageAction,
              args: ["play_vibe", serviceMeta]
            });
            ok = Boolean(fallback?.[0]?.result);
          }
          if (!ok) await new Promise((r) => setTimeout(r, 450));
        }
      } else {
        await chrome.scripting.executeScript({
          target: { tabId: targetTab.id },
          func: executeInPageCommand,
          args: [cmd, serviceMeta]
        });
      }
    }

    if (executedCommand) {
      await new Promise((r) => setTimeout(r, 90));
      try {
        const freshRes = await chrome.scripting.executeScript({
          target: { tabId: targetTab.id },
          func: readUniversalMediaState,
          args: [serviceMeta, browserName]
        });
        if (freshRes?.[0]?.result) {
          state = freshRes[0].result;
        }
      } catch {
        // Ignore if tab navigated away
      }
    }

    if (
      state &&
      (state.current ||
        state.title ||
        state.shuffle !== null ||
        state.repeat !== null ||
        state.liked !== null ||
        state.disliked !== null ||
        state.volume !== null ||
        state.muted !== null ||
        serviceMeta.isKnownMusic)
    ) {
      const endpoint = state.current ? LYRIC_URL : STATE_URL;
      await fetchWithTimeout(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state)
      });
    }
  } catch {
    // Ember not running or restricted tab
  }
}

let _pollInFlight = false;
let _lastPollAt = 0;

async function triggerPoll(minGapMs = 250) {
  const now = Date.now();
  if (_pollInFlight || now - _lastPollAt < minGapMs) return;
  _pollInFlight = true;
  _lastPollAt = now;
  try {
    await pollEmber();
  } finally {
    _pollInFlight = false;
  }
}

setInterval(() => {
  void triggerPoll(400);
}, 700);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "ember-keepalive") {
    void triggerPoll(450);
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab?.url && !EmberBridgeCore.isRestrictedUrl(tab.url)) {
    const meta = EmberBridgeCore.detectServiceByUrl(tab.url, cachedCustomSites);
    if (meta.serviceId === "generic") {
      void syncCustomSitesPassively(true).then(() => triggerPoll(150));
    } else {
      void triggerPoll(200);
    }
  }
});

chrome.tabs.onActivated.addListener(() => {
  void triggerPoll(300);
});

chrome.runtime.onStartup.addListener(() => {
  void triggerPoll(0);
});

if (chrome.alarms) {
  chrome.alarms.create("ember-keepalive", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "ember-keepalive") {
      void triggerPoll(200);
    }
  });
}

void triggerPoll(0);

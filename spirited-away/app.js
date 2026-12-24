(function () {
  "use strict";

  var DATA = null;
  var LINE_MAP = {};
  var SCENE_MAP = {};
  var IDB_NAME = "sa_local_media_v1";
  var IDB_STORE = "media";
  var MAX_CACHE_BYTES = 250 * 1024 * 1024; // 250 MB

  var state = {
    tab: "script",
    scene: parseInt(localStorage.getItem("sa_last_scene_v1") || "1", 10) || 1,
    search: "",
    starOnly: false,
    unmasteredOnly: false,
    favOnly: false,
    speaker: "",
    maskMode: "all",
    expandAll: false,
    moreOpen: false,
    rate: parseFloat(localStorage.getItem("sa_rate") || "0.85"),
    mediaRate: (function () { var v = parseFloat(localStorage.getItem("sa_media_rate")); return (isFinite(v) && v > 0) ? v : 1.0; })(),
    audioFx: (function () { var v = localStorage.getItem("sa_audio_fx"); return (v === "vocal" || v === "clean") ? v : "raw"; })(),
    repeat: localStorage.getItem("sa_read_repeat") === "1",
    readZh: localStorage.getItem("sa_read_zh") === "1",
    offset: parseFloat(localStorage.getItem("sa_time_offset") || "0") || 0,
    shadowGap: localStorage.getItem("sa_shadow_gap_v1") || "1x",
    loopCount: parseInt(localStorage.getItem("sa_loop_count_v1") || "0", 10) || 0,
    fontSize: localStorage.getItem("sa_font_v1") || "md",
    mastered: loadMastered(),
    fav: loadFav(),
    revealed: {},
    clozeRevealed: {},
    expanded: {},
    bankExpanded: {},
    playingId: null,
    loopId: null,
    loopLeft: 0,
    seqPlaying: false,
    lastLineId: parseInt(localStorage.getItem("sa_last_line_v1") || "0", 10) || 0,
    mediaUrl: null,
    mediaName: "",
    mediaIsVideo: false,
    mediaCached: false,
    mediaHint: "",
    playSource: "tts",
    videoCollapsed: false,
    videoLarge: false,
  };

  var mediaEl = null;
  var segmentTimer = null;
  var playToken = 0;
  var gapTimer = null;

  function loadMastered() {
    try {
      var arr = JSON.parse(localStorage.getItem("sa_mastered_v1") || "[]");
      var m = {};
      for (var i = 0; i < arr.length; i++) m[arr[i]] = true;
      return m;
    } catch (e) { return {}; }
  }
  function loadFav() {
    try {
      var arr = JSON.parse(localStorage.getItem("sa_fav_v1") || "[]");
      var m = {};
      for (var i = 0; i < arr.length; i++) m[arr[i]] = true;
      return m;
    } catch (e) { return {}; }
  }
  function saveMastered() {
    try {
      localStorage.setItem("sa_mastered_v1", JSON.stringify(Object.keys(state.mastered).map(Number)));
    } catch (e) {}
  }
  function saveFav() {
    try {
      localStorage.setItem("sa_fav_v1", JSON.stringify(Object.keys(state.fav).map(Number)));
    } catch (e) {}
  }
  function saveLastPos(lid, scene) {
    try {
      if (lid) {
        state.lastLineId = lid;
        localStorage.setItem("sa_last_line_v1", String(lid));
      }
      if (scene != null) localStorage.setItem("sa_last_scene_v1", String(scene));
    } catch (e) {}
  }
  function applyFont() {
    document.documentElement.setAttribute("data-font", state.fontSize || "md");
  }
  function gapMsForLine(line) {
    var mode = state.shadowGap;
    if (!mode || mode === "off") return 240;
    var dur = 0;
    if (line && line.t0 != null && line.t1 != null) dur = Math.max(0.4, line.t1 - line.t0);
    else if (line && line.jp) dur = Math.max(0.8, line.jp.length * 0.12);
    if (mode === "1x") return Math.round(dur * 1000);
    if (mode === "1.5x") return Math.round(dur * 1500);
    if (mode === "2s") return 2000;
    if (mode === "3s") return 3000;
    return 240;
  }
  function uniqueSpeakers() {
    var seen = {}, out = [];
    for (var i = 0; i < DATA.lines.length; i++) {
      var sp = DATA.lines[i].speaker;
      if (!seen[sp]) { seen[sp] = true; out.push(sp); }
    }
    out.sort(function (a, b) {
      var ca = 0, cb = 0, j;
      for (j = 0; j < DATA.lines.length; j++) {
        if (DATA.lines[j].speaker === a) ca++;
        if (DATA.lines[j].speaker === b) cb++;
      }
      return cb - ca;
    });
    return out;
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function fmtTime(sec) {
    if (sec == null || isNaN(sec)) return "00:00";
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = (m < 10 ? "0" : "") + m;
    var ss = (s < 10 ? "0" : "") + s;
    return h > 0 ? (h + ":" + mm + ":" + ss) : (mm + ":" + ss);
  }

  function spkClass(sp) {
    if (sp === "千" || sp === "千尋") return "chihiro";
    if (sp === "ハク様" || sp === "ハク" || sp === "白竜") return "haku";
    if (sp === "湯婆婆" || sp === "銭婆") return "yubaba";
    if (sp === "リン") return "lin";
    return "";
  }

  // ---- IndexedDB persistence for local audio / <=250MB files ----
  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("no idb"));
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function saveMediaToIdb(rec) {
    return openIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(rec, "current");
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error); };
      });
    }).catch(function () { return false; });
  }
  function loadMediaFromIdb() {
    return openIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get("current");
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    }).catch(function () { return null; });
  }
  function clearMediaIdb() {
    return openIdb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete("current");
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    }).catch(function () {});
  }

  function isVideoFile(name, mime) {
    if (mime && mime.indexOf("video/") === 0) return true;
    return /.(mp4|mkv|webm|mov|m4v|avi)$/i.test(name || "");
  }

  // ---- Rates: local original audio/video vs TTS are independent ----
  function mediaModeActive() {
    return !!(state.mediaUrl && state.playSource === "media");
  }
  function activeRateValue() {
    return mediaModeActive() ? state.mediaRate : state.rate;
  }
  function applyMediaRate() {
    if (!mediaEl) return;
    try { mediaEl.preservesPitch = true; mediaEl.webkitPreservesPitch = true; } catch (e) {}
    try { mediaEl.defaultPlaybackRate = state.mediaRate; } catch (e) {}
    mediaEl.playbackRate = state.mediaRate;
  }

  // ---- Web Audio effects (lazy: raw never touches the graph) ----
  var fxCtx = null;
  var fxSource = null;
  var fxBoundEl = null;
  var fxGains = null;

  function fxRowHtml() {
    var modes = [["raw", "原声直出"], ["vocal", "人声清晰"], ["clean", "降环境音"]];
    return '<div class="fx-grp" role="group" aria-label="语速"><span class="off-lbl">语速</span>' +
      [0.7, 0.85, 1.0].map(function (r) {
        return '<button type="button" class="mbtn' + (Math.abs(state.mediaRate - r) < 0.01 ? " on" : "") + '" data-mrate="' + r + '">' + r + 'x</button>';
      }).join("") + '</div>' +
      '<div class="fx-grp" role="group" aria-label="音效"><span class="off-lbl">音效</span>' +
      modes.map(function (m) {
        return '<button type="button" class="mbtn fxbtn' + (state.audioFx === m[0] ? " on" : "") + '" data-fx="' + m[0] + '">' + m[1] + '</button>';
      }).join("") + '</div>';
  }
  function refreshFxRow() {
    var row = document.getElementById("m-fxrow");
    if (row) row.innerHTML = fxRowHtml();
  }

  function fxFilter(type, freq, q, gain) {
    var f = fxCtx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    if (gain != null) f.gain.value = gain;
    return f;
  }
  function fxCompressor(threshold, ratio, knee) {
    var c = fxCtx.createDynamicsCompressor();
    c.threshold.value = threshold;
    c.ratio.value = ratio;
    c.knee.value = knee;
    c.attack.value = 0.005;
    c.release.value = 0.15;
    return c;
  }

  function ensureFxGraph() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !mediaEl) return false;
    try {
      if (!fxCtx) fxCtx = new AC();
      if (fxBoundEl !== mediaEl) {
        if (fxSource) { try { fxSource.disconnect(); } catch (e) {} }
        fxSource = fxCtx.createMediaElementSource(mediaEl);
        fxBoundEl = mediaEl;
        if (!fxGains) {
          var rawG = fxCtx.createGain(); rawG.gain.value = 1;
          rawG.connect(fxCtx.destination);
          // vocal
          var vHp = fxFilter("highpass", 140, 0.7);
          var vPk1 = fxFilter("peaking", 2600, 1.0, 4.5);
          var vPk2 = fxFilter("peaking", 300, 1.0, -2.5);
          var vLp = fxFilter("lowpass", 7500, 0.7);
          var vComp = fxCompressor(-20, 3, 18);
          var vMake = fxCtx.createGain(); vMake.gain.value = 1.15;
          var vocalG = fxCtx.createGain(); vocalG.gain.value = 0;
          vHp.connect(vPk1); vPk1.connect(vPk2); vPk2.connect(vLp); vLp.connect(vComp); vComp.connect(vMake); vMake.connect(vocalG); vocalG.connect(fxCtx.destination);
          // clean: centre (mid) extraction. Mono downmix with explicit channelCount=1 gives (L+R)/2,
          // and a mono input passes through unchanged.
          var mid = fxCtx.createGain();
          mid.channelCount = 1;
          mid.channelCountMode = "explicit";
          mid.channelInterpretation = "speakers";
          var cHp = fxFilter("highpass", 180, 0.8);
          var cPk = fxFilter("peaking", 2500, 1.1, 5);
          var cLp = fxFilter("lowpass", 6000, 0.8);
          var cComp = fxCompressor(-22, 4, 12);
          var cMake = fxCtx.createGain(); cMake.gain.value = 1.3;
          var cleanG = fxCtx.createGain(); cleanG.gain.value = 0;
          mid.connect(cHp); cHp.connect(cPk); cPk.connect(cLp); cLp.connect(cComp); cComp.connect(cMake); cMake.connect(cleanG); cleanG.connect(fxCtx.destination);
          fxGains = { raw: rawG, vocal: vocalG, clean: cleanG, vocalIn: vHp, cleanIn: mid };
          applyFxRouting();
        }
        fxSource.connect(fxGains.raw);
        fxSource.connect(fxGains.vocalIn);
        fxSource.connect(fxGains.cleanIn);
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  function applyFxRouting() {
    if (!fxGains || !fxCtx) return;
    var t = fxCtx.currentTime;
    ["raw", "vocal", "clean"].forEach(function (k) {
      var g = fxGains[k].gain;
      var target = state.audioFx === k ? 1 : 0;
      try {
        g.cancelScheduledValues(t);
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(target, t + 0.04);
      } catch (e) { g.value = target; }
    });
  }

  function resumeFxIfNeeded() {
    if (fxCtx && fxCtx.state === "suspended") {
      try { var p = fxCtx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    }
  }

  function setAudioFx(mode) {
    if (mode !== "vocal" && mode !== "clean") mode = "raw";
    if (mode !== "raw" || fxCtx) {
      if (!ensureFxGraph()) {
        if (mode !== "raw") { refreshFxRow(); return; }
      } else {
        resumeFxIfNeeded();
      }
    }
    state.audioFx = mode;
    try { localStorage.setItem("sa_audio_fx", mode); } catch (e) {}
    applyFxRouting();
    refreshFxRow();
  }

  // If a saved effect is vocal/clean, build the graph on the first user gesture (autoplay policies).
  function restoreSavedFxOnGesture() {
    if (state.audioFx === "raw" || !mediaEl) return;
    if (fxBoundEl === mediaEl) { resumeFxIfNeeded(); return; }
    if (ensureFxGraph()) { resumeFxIfNeeded(); applyFxRouting(); }
  }

  function mountLocalMedia(blob, name, mime, fromCache) {
    stopAll();
    if (state.mediaUrl) {
      try { URL.revokeObjectURL(state.mediaUrl); } catch (e) {}
    }
    state.mediaUrl = URL.createObjectURL(blob);
    state.mediaName = name || "本地媒体";
    state.mediaIsVideo = isVideoFile(name, mime || blob.type);
    state.playSource = "media";
    state.videoCollapsed = false;
    if (fromCache) {
      state.mediaCached = true;
      state.mediaHint = "已从浏览器本地缓存自动恢复";
    } else if (!state.mediaIsVideo || blob.size <= MAX_CACHE_BYTES) {
      state.mediaCached = true;
      state.mediaHint = "已缓存到本地，下次打开自动恢复";
      saveMediaToIdb({ blob: blob, name: state.mediaName, type: mime || blob.type });
    } else {
      state.mediaCached = false;
      state.mediaHint = "视频已直接加载（大文件不占缓存，刷新后重选即可）";
      clearMediaIdb();
    }
    renderMediaDock();
    renderControls();
  }

  function removeLocalMedia() {
    stopAll();
    if (state.mediaUrl) {
      try { URL.revokeObjectURL(state.mediaUrl); } catch (e) {}
    }
    state.mediaUrl = null;
    state.mediaName = "";
    state.mediaIsVideo = false;
    state.mediaCached = false;
    state.mediaHint = "";
    state.playSource = "tts";
    mediaEl = null;
    clearMediaIdb();
    renderMediaDock();
    renderControls();
    renderBottomBar();
  }

  function renderMediaDock() {
    var dock = document.getElementById("media-dock");
    if (!state.mediaUrl) {
      dock.hidden = true;
      dock.innerHTML = "";
      mediaEl = null;
      return;
    }
    dock.hidden = false;
    var offStr = "当前 " + (state.offset >= 0 ? "+" : "") + state.offset.toFixed(1);
    var nowLine = state.playingId && LINE_MAP[state.playingId] ? ("#" + state.playingId + " " + LINE_MAP[state.playingId].jp) : state.mediaHint;

    var html =
      '<div class="media-inner">' +
        '<div class="media-bar">' +
          '<div class="media-title">' + (state.mediaIsVideo ? "🎬 " : "🎵 ") + esc(state.mediaName) + '</div>' +
          '<div class="media-btns">' +
            '<button type="button" class="mbtn' + (state.playSource === "media" ? " on" : "") + '" id="m-src-media">原声</button>' +
            '<button type="button" class="mbtn' + (state.playSource === "tts" ? " on" : "") + '" id="m-src-tts">机器朗读</button>' +
            (state.mediaIsVideo
              ? '<button type="button" class="mbtn" id="m-toggle-vis">' + (state.videoCollapsed ? "展开画面" : "收起画面") + '</button>' +
                '<button type="button" class="mbtn" id="m-toggle-size">' + (state.videoLarge ? "小画面" : "大画面") + '</button>'
              : '') +
            '<button type="button" class="mbtn warn" id="m-remove">移除</button>' +
          '</div>' +
        '</div>' +
        (state.mediaIsVideo
          ? '<div class="video-stage' + (state.videoCollapsed ? " collapsed" : "") + (state.videoLarge ? " large" : "") + '">' +
              '<video id="media-el" playsinline controls preload="metadata" src="' + state.mediaUrl + '"></video>' +
            '</div>'
          : '<div class="audio-row">' +
              '<button type="button" class="mbtn on" id="m-play-toggle">▶ 播放</button>' +
              '<input type="range" class="seek" id="m-seek" min="0" max="7472" step="0.1" value="0">' +
              '<span class="audio-time" id="m-time">00:00 / 2:04:32</span>' +
              '<audio id="media-el" preload="metadata" src="' + state.mediaUrl + '"></audio>' +
            '</div>') +
        '<div class="media-nav">' +
          '<button type="button" class="mbtn" id="m-prev" title="上一句">⏮</button>' +
          '<button type="button" class="mbtn primary" id="m-replay" title="重播">↺ 重播</button>' +
          '<button type="button" class="mbtn" id="m-next" title="下一句">⏭</button>' +
          '<button type="button" class="mbtn' + (state.loopId ? " on" : "") + '" id="m-loop" title="循环">🔁</button>' +
        '</div>' +
        '<div class="media-fxrow" id="m-fxrow">' + fxRowHtml() + '</div>' +
        '<div class="media-subrow">' +
          '<span class="media-now" id="m-now">' + esc(nowLine) + '</span>' +
          '<div class="offset-grp" role="group" aria-label="时间轴微调">' +
            '<span class="off-lbl">微调</span>' +
            '<button type="button" class="mbtn" data-off="-0.5">-0.5s</button>' +
            '<button type="button" class="mbtn" data-off="-0.1">-0.1s</button>' +
            '<span class="off-val" id="m-off-val">' + offStr + '</span>' +
            '<button type="button" class="mbtn" data-off="0.1">+0.1s</button>' +
            '<button type="button" class="mbtn" data-off="0.5">+0.5s</button>' +
            '<button type="button" class="mbtn" data-off="reset" title="偏移归零">归零</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Preserve existing media element time if only toggling UI? Full rebuild only on mount/remove!
    dock.innerHTML = html;
    mediaEl = document.getElementById("media-el");
    if (mediaEl) {
      applyMediaRate();
      mediaEl.addEventListener("timeupdate", onMediaTimeUpdate);
      mediaEl.addEventListener("play", function () { restoreSavedFxOnGesture(); resumeFxIfNeeded(); });
      mediaEl.addEventListener("loadedmetadata", applyMediaRate);
      mediaEl.addEventListener("play", syncAudioBarBtn);
      mediaEl.addEventListener("pause", syncAudioBarBtn);
      mediaEl.addEventListener("loadedmetadata", function () {
        var sk = document.getElementById("m-seek");
        if (sk && isFinite(mediaEl.duration)) sk.max = String(mediaEl.duration);
        syncAudioTime();
      });
    }
    var sk = document.getElementById("m-seek");
    if (sk) {
      sk.addEventListener("input", function () {
        if (mediaEl) mediaEl.currentTime = parseFloat(sk.value) || 0;
        syncAudioTime();
      });
    }
  }

  function syncAudioBarBtn() {
    var b = document.getElementById("m-play-toggle");
    if (b && mediaEl) b.textContent = mediaEl.paused ? "▶ 播放" : "⏸ 暂停";
    syncBottomPlayBtn();
  }
  function syncAudioTime() {
    if (!mediaEl) return;
    var sk = document.getElementById("m-seek");
    var tm = document.getElementById("m-time");
    if (sk && !sk.matches(":active")) sk.value = String(mediaEl.currentTime || 0);
    if (tm) tm.textContent = fmtTime(mediaEl.currentTime || 0) + " / " + fmtTime(isFinite(mediaEl.duration) ? mediaEl.duration : 7472);
  }
  function setNowText(txt) {
    var n = document.getElementById("m-now");
    if (n) n.textContent = txt;
  }

  // ---- Stop / Speech / Media playback ----
  function clearSegmentWatch() {
    if (segmentTimer) { clearInterval(segmentTimer); segmentTimer = null; }
    if (gapTimer) { clearTimeout(gapTimer); gapTimer = null; }
  }
  function stopAll() {
    playToken++;
    clearSegmentWatch();
    state.playingId = null;
    state.loopId = null;
    state.loopLeft = 0;
    state.seqPlaying = false;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {}
    try { if (mediaEl && !mediaEl.paused) mediaEl.pause(); } catch (e) {}
    updatePlayUI();
    syncBottomPlayBtn();
  }
  function afterPlayGap(line, token, thenFn) {
    var ms = gapMsForLine(line);
    if (ms <= 0) { thenFn(); return; }
    gapTimer = setTimeout(function () {
      gapTimer = null;
      if (token === playToken) thenFn();
    }, ms);
  }
  function scrollToLine(lid) {
    var el = document.getElementById("line-" + lid);
    if (!el) return;
    try { el.scrollIntoView({ behavior: "smooth", block: "center" }); }
    catch (e) { el.scrollIntoView(true); }
  }
  function currentNavIndex() {
    var list = getVisibleLines();
    var cur = state.playingId || state.lastLineId;
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === cur) { idx = i; break; }
    }
    return { list: list, idx: idx };
  }
  function navPrev() {
    var n = currentNavIndex();
    if (!n.list.length) return;
    var i = n.idx <= 0 ? 0 : n.idx - 1;
    playLine(n.list[i].id, false);
  }
  function navNext() {
    var n = currentNavIndex();
    if (!n.list.length) return;
    var i = 0;
    if (n.idx >= 0 && n.idx < n.list.length - 1) i = n.idx + 1;
    else if (n.idx < 0) i = 0;
    else i = n.list.length - 1;
    playLine(n.list[i].id, false);
  }
  function navReplay() {
    var id = state.playingId || state.lastLineId;
    if (id) playLine(id, false);
  }
  function navTogglePlay() {
    if (state.seqPlaying || state.playingId) stopAll();
    else if (state.lastLineId) playLine(state.lastLineId, false);
    else playSceneSequential();
  }
  function syncBottomPlayBtn() {
    var b = document.getElementById("bb-play");
    if (!b) return;
    var playing = !!(state.seqPlaying || state.playingId || (mediaEl && !mediaEl.paused));
    b.textContent = playing ? "⏸" : "▶";
  }

  function pickVoice(langPrefix) {
    try {
      var vs = window.speechSynthesis.getVoices() || [];
      for (var i = 0; i < vs.length; i++) {
        if ((vs[i].lang || "").toLowerCase().indexOf(langPrefix) === 0) return vs[i];
      }
    } catch (e) {}
    return null;
  }

  function speakOnce(text, lang, rate, token, onDone) {
    if (token !== playToken) return;
    if (!("speechSynthesis" in window) || !text) {
      if (onDone) setTimeout(onDone, 100);
      return;
    }
    var u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate;
    var v = pickVoice(lang.slice(0, 2).toLowerCase());
    if (v) u.voice = v;
    u.onend = function () { if (token === playToken && onDone) onDone(); };
    u.onerror = function () { if (token === playToken && onDone) onDone(); };
    window.speechSynthesis.speak(u);
  }

  function useLocalMedia() {
    return !!(state.mediaUrl && mediaEl && state.playSource === "media");
  }

  function playMediaClip(line, token, onDone) {
    if (token !== playToken || !mediaEl) return;
    var start = Math.max(0, (line.t0 || 0) + state.offset);
    var end = Math.max(start + 0.4, (line.t1 || start + 2) + state.offset);
    if (isFinite(mediaEl.duration) && mediaEl.duration > 0) {
      start = Math.min(start, Math.max(0, mediaEl.duration - 0.3));
      end = Math.min(end, mediaEl.duration);
    }
    applyMediaRate();
    resumeFxIfNeeded();
    mediaEl.currentTime = start;
    setNowText("#" + line.id + " " + line.speaker + "：" + line.jp);
    var p = mediaEl.play();
    if (p && p.catch) p.catch(function () {});
    clearSegmentWatch();
    segmentTimer = setInterval(function () {
      if (token !== playToken || !mediaEl) { clearSegmentWatch(); return; }
      syncAudioTime();
      if (mediaEl.ended || mediaEl.currentTime >= end) {
        clearSegmentWatch();
        if (!mediaEl.paused) mediaEl.pause();
        if (onDone) onDone();
      }
    }, 60);
  }

  function onMediaTimeUpdate() {
    syncAudioTime();
    // If user manually scrubs/plays the video freely (not in clip watch), highlight matching line!
    if (!segmentTimer && mediaEl && !mediaEl.paused && DATA && state.tab === "script") {
      var t = mediaEl.currentTime - state.offset;
      var lines = DATA.lines;
      // Binary search for active line
      var lo = 0, hi = lines.length - 1, hit = null;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (t < lines[mid].t0) hi = mid - 1;
        else if (t > lines[mid].t1) lo = mid + 1;
        else { hit = lines[mid]; break; }
      }
      if (hit && hit.id !== state.playingId) {
        state.playingId = hit.id;
        setNowText("#" + hit.id + " " + hit.speaker + "：" + hit.jp);
        updatePlayUI();
      }
    }
  }

  function playLineOncePair(line, token, onDone) {
    var rounds = state.repeat ? 2 : 1;
    var r = 0;
    function step() {
      if (token !== playToken) return;
      if (r >= rounds) { if (onDone) onDone(); return; }
      r++;
      var afterJp = function () {
        if (token !== playToken) return;
        if (state.readZh && line.zh) {
          setTimeout(function () {
            speakOnce(line.zh, "zh-CN", Math.min(1.05, state.rate + 0.1), token, function () {
              setTimeout(step, 220);
            });
          }, 140);
        } else {
          setTimeout(step, 220);
        }
      };
      if (useLocalMedia()) {
        playMediaClip(line, token, afterJp);
      } else {
        speakOnce(line.jp, "ja-JP", state.rate, token, afterJp);
      }
    }
    step();
  }

  function playLine(lid, loop) {
    var line = LINE_MAP[lid];
    if (!line) return;
    if (loop && state.loopId === lid) {
      stopAll();
      return;
    }
    stopAll();
    var token = playToken;
    state.playingId = lid;
    state.loopId = loop ? lid : null;
    state.loopLeft = loop ? (state.loopCount > 0 ? state.loopCount : -1) : 0;
    saveLastPos(lid, line.scene);
    updatePlayUI();
    scrollToLine(lid);
    function run() {
      if (token !== playToken) return;
      playLineOncePair(line, token, function () {
        if (token !== playToken) return;
        if (state.loopId === lid) {
          if (state.loopLeft > 0) state.loopLeft--;
          if (state.loopLeft === 0) {
            state.playingId = null;
            state.loopId = null;
            updatePlayUI();
            return;
          }
          afterPlayGap(line, token, run);
        } else {
          state.playingId = null;
          updatePlayUI();
        }
      });
    }
    run();
  }

  function playTextRaw(jpText, zhText) {
    stopAll();
    var token = playToken;
    var rounds = state.repeat ? 2 : 1;
    var r = 0;
    function step() {
      if (token !== playToken || r >= rounds) return;
      r++;
      speakOnce(jpText, "ja-JP", state.rate, token, function () {
        if (token !== playToken) return;
        if (state.readZh && zhText) {
          setTimeout(function () {
            speakOnce(zhText, "zh-CN", Math.min(1.05, state.rate + 0.1), token, function () {
              setTimeout(step, 220);
            });
          }, 140);
        } else {
          setTimeout(step, 220);
        }
      });
    }
    step();
  }

  function playSceneSequential(fromId) {
    if (state.seqPlaying) {
      stopAll();
      return;
    }
    var list = getVisibleLines();
    if (!list.length) return;
    stopAll();
    var token = playToken;
    state.seqPlaying = true;
    var idx = 0;
    if (fromId) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === fromId) { idx = i; break; }
      }
    }
    function next() {
      if (token !== playToken) return;
      if (idx >= list.length) {
        stopAll();
        return;
      }
      var line = list[idx++];
      state.playingId = line.id;
      saveLastPos(line.id, line.scene);
      updatePlayUI();
      scrollToLine(line.id);
      playLineOncePair(line, token, function () {
        afterPlayGap(line, token, next);
      });
    }
    next();
  }

  function updatePlayUI() {
    var seqBtn = document.getElementById("btn-seq");
    if (seqBtn) {
      seqBtn.textContent = state.seqPlaying ? "⏹ 停止" : (useLocalMedia() ? "▶ 连播原声" : "▶ 连播本幕");
      seqBtn.className = "btn " + (state.seqPlaying ? "danger" : "primary");
    }
    var cards = document.querySelectorAll(".line-card");
    for (var i = 0; i < cards.length; i++) {
      var id = parseInt(cards[i].getAttribute("data-id"), 10);
      cards[i].classList.toggle("playing", id === state.playingId);
      var lbtn = cards[i].querySelector(".loop-btn");
      if (lbtn) lbtn.classList.toggle("on", id === state.loopId);
      var fbtn = cards[i].querySelector(".fav-btn");
      if (fbtn) fbtn.classList.toggle("on", !!state.fav[id]);
    }
    var mloop = document.getElementById("m-loop");
    if (mloop) mloop.classList.toggle("on", !!state.loopId);
    var bloop = document.getElementById("bb-loop");
    if (bloop) bloop.classList.toggle("on", !!state.loopId);
    syncBottomPlayBtn();
    if (state.playingId && LINE_MAP[state.playingId]) {
      setNowText("#" + state.playingId + " " + LINE_MAP[state.playingId].jp);
    }
  }

  // ---- Filtering ----
  function getVisibleLines() {
    var q = state.search.trim().toLowerCase();
    var out = [];
    for (var i = 0; i < DATA.lines.length; i++) {
      var l = DATA.lines[i];
      if (!q && state.scene !== 0 && l.scene !== state.scene) continue;
      if (state.starOnly && !l.star) continue;
      if (state.unmasteredOnly && state.mastered[l.id]) continue;
      if (state.favOnly && !state.fav[l.id]) continue;
      if (state.speaker && l.speaker !== state.speaker) continue;
      if (q) {
        var hay = (l.jp + " " + l.yomi + " " + l.zh + " " + l.speaker).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }
      out.push(l);
    }
    return out;
  }

  function renderTabs() {
    var tabs = [
      { id: "script", label: "🎬 台词跟读 (" + DATA.meta.line_count + ")" },
      { id: "verbs", label: "📘 动词 (" + DATA.meta.verb_count + ")" },
      { id: "words", label: "📗 单词 (" + DATA.meta.word_count + ")" },
      { id: "grammar", label: "📙 语法口语 (" + DATA.meta.grammar_count + ")" },
    ];
    var html = "";
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      html += '<button type="button" class="tab' + (state.tab === t.id ? " active" : "") + '" data-tab="' + t.id + '">' + t.label + "</button>";
    }
    document.getElementById("tabs").innerHTML = html;
  }

  function renderControls() {
    var el = document.getElementById("controls");
    if (state.tab === "script") {
      var opts = '<option value="0">全片全部 18 幕（' + DATA.meta.line_count + ' 句）</option>';
      for (var i = 0; i < DATA.scenes.length; i++) {
        var s = DATA.scenes[i];
        opts += '<option value="' + s.id + '"' + (state.scene === s.id ? " selected" : "") + '>第' + s.id + '幕：' + esc(s.title) + '（' + s.count + '句）</option>';
      }
      var totalM = Object.keys(state.mastered).length;
      var totalF = Object.keys(state.fav).length;
      var scLines = state.scene === 0 ? DATA.lines : DATA.lines.filter(function (x) { return x.scene === state.scene; });
      var scM = scLines.filter(function (x) { return state.mastered[x.id]; }).length;
      var pct = scLines.length ? Math.round((scM / scLines.length) * 100) : 0;
      var spkOpts = '<option value="">全部角色</option>';
      var speakers = uniqueSpeakers();
      for (var si = 0; si < speakers.length; si++) {
        var sp = speakers[si];
        var cnt = 0;
        for (var ci = 0; ci < DATA.lines.length; ci++) if (DATA.lines[ci].speaker === sp) cnt++;
        spkOpts += '<option value="' + esc(sp) + '"' + (state.speaker === sp ? " selected" : "") + '>' + esc(sp) + '（' + cnt + '）</option>';
      }
      var resumeBanner = "";
      if (state.lastLineId && LINE_MAP[state.lastLineId]) {
        var ll = LINE_MAP[state.lastLineId];
        resumeBanner =
          '<div class="resume-bar">' +
            '<span>上次学到 <strong>#' + ll.id + '</strong> 第' + ll.scene + '幕 · ' + esc(ll.speaker) + '</span>' +
            '<button type="button" class="btn primary" id="btn-resume">▶ 继续</button>' +
          '</div>';
      }
      el.innerHTML =
        resumeBanner +
        '<div class="row primary-row">' +
          '<button type="button" class="btn" id="btn-prev"' + (state.scene <= 1 ? " disabled" : "") + '>◀ 上幕</button>' +
          '<select class="scene-select" id="scene-select" aria-label="选择幕次">' + opts + '</select>' +
          '<button type="button" class="btn" id="btn-next"' + (state.scene === 0 || state.scene >= DATA.scenes.length ? " disabled" : "") + '>下幕 ▶</button>' +
        '</div>' +
        '<div class="row primary-row">' +
          '<button type="button" class="btn ' + (state.seqPlaying ? "danger" : "primary") + '" id="btn-seq">' + (state.seqPlaying ? "⏹ 停止" : (useLocalMedia() ? "▶ 连播原声" : "▶ 连播本幕")) + '</button>' +
          '<div class="chip-group"><span class="chip-lbl">遮挡</span>' +
            [["all","全显"],["hide-jp","藏日文"],["hide-zh","藏中文"],["hide-yomi","藏假名"],["dictation","听写"],["cloze","填空"]].map(function (m) {
              return '<button type="button" class="btn' + (state.maskMode === m[0] ? " active" : "") + '" data-mask="' + m[0] + '">' + m[1] + '</button>';
            }).join("") +
          '</div>' +
        '</div>' +
        '<div class="row primary-row">' +
          '<input type="search" class="search-input" id="search-input" placeholder="搜日文 / 假名 / 中文 / 角色…" value="' + esc(state.search) + '">' +
          '<button type="button" class="btn' + (state.starOnly ? " star-on" : "") + '" id="btn-star">⭐</button>' +
          '<button type="button" class="btn' + (state.favOnly ? " active" : "") + '" id="btn-favonly">★收藏</button>' +
          '<button type="button" class="btn more-toggle' + (state.moreOpen ? " active" : "") + '" id="btn-more">' + (state.moreOpen ? "收起▲" : "更多▼") + '</button>' +
        '</div>' +
        (state.moreOpen
          ? '<div class="more-panel">' +
              '<div class="row">' +
                '<div class="chip-group"><span class="chip-lbl">' + (mediaModeActive() ? "原声语速" : "朗读语速") + '</span>' +
                  [0.7, 0.85, 1.0].map(function (r) {
                    return '<button type="button" class="btn' + (Math.abs(activeRateValue() - r) < 0.01 ? " active" : "") + '" data-rate="' + r + '">' + r + 'x</button>';
                  }).join("") +
                '</div>' +
                '<button type="button" class="btn' + (state.repeat ? " active" : "") + '" id="btn-repeat">🔁 读两遍</button>' +
                '<button type="button" class="btn' + (state.readZh ? " active" : "") + '" id="btn-readzh">🇨🇳 读中文</button>' +
              '</div>' +
              '<div class="row">' +
                '<div class="chip-group"><span class="chip-lbl">跟读停顿</span>' +
                  [["off","无"],["1x","1×句长"],["1.5x","1.5×"],["2s","2秒"],["3s","3秒"]].map(function (g) {
                    return '<button type="button" class="btn' + (state.shadowGap === g[0] ? " active" : "") + '" data-gap="' + g[0] + '">' + g[1] + '</button>';
                  }).join("") +
                '</div>' +
              '</div>' +
              '<div class="row">' +
                '<div class="chip-group"><span class="chip-lbl">循环</span>' +
                  [[0,"无限"],[1,"1次"],[3,"3次"],[5,"5次"]].map(function (g) {
                    return '<button type="button" class="btn' + (state.loopCount === g[0] ? " active" : "") + '" data-loops="' + g[0] + '">' + g[1] + '</button>';
                  }).join("") +
                '</div>' +
                '<div class="chip-group"><span class="chip-lbl">字号</span>' +
                  [["sm","小"],["md","中"],["lg","大"]].map(function (g) {
                    return '<button type="button" class="btn' + (state.fontSize === g[0] ? " active" : "") + '" data-font="' + g[0] + '">' + g[1] + '</button>';
                  }).join("") +
                '</div>' +
              '</div>' +
              '<div class="row">' +
                '<select class="scene-select" id="speaker-select" aria-label="角色筛选">' + spkOpts + '</select>' +
                '<button type="button" class="btn' + (state.unmasteredOnly ? " active" : "") + '" id="btn-unmastered">只看未背</button>' +
                '<button type="button" class="btn" id="btn-expand-all">' + (state.expandAll ? "收起解析" : "展开解析") + '</button>' +
              '</div>' +
              '<div class="row">' +
                '<button type="button" class="btn" id="btn-export">导出进度</button>' +
                '<label class="btn import-prog" for="progress-file-input">导入进度</label>' +
                '<input type="file" id="progress-file-input" accept="application/json,.json,.txt" hidden>' +
              '</div>' +
            '</div>'
          : '') +
        '<div class="prog-wrap">' +
          '<span>已背 <strong>' + scM + '/' + scLines.length + '</strong>（' + pct + '%）· 收藏 <strong>' + totalF + '</strong> · 全片 <strong>' + totalM + '/' + DATA.meta.line_count + '</strong></span>' +
          '<div class="prog-bar"><div class="prog-fill" style="width:' + pct + '%"></div></div>' +
        '</div>';
    } else {
      el.innerHTML =
        '<div class="row">' +
          '<input type="search" class="search-input" id="search-input" placeholder="搜索日文 / 假名 / 中文释义…" value="' + esc(state.search) + '">' +
          '<button type="button" class="btn' + (state.starOnly ? " star-on" : "") + '" id="btn-star">⭐ 重点</button>' +
          '<button type="button" class="btn' + (state.readZh ? " active" : "") + '" id="btn-readzh">🇨🇳 读中文</button>' +
          '<button type="button" class="btn" id="btn-expand-all">' + (state.expandAll ? "全部收起" : "全部展开") + '</button>' +
        '</div>';
    }
  }

  function buildClozeHtml(line) {
    var jp = line.jp;
    var candidates = [];
    var i, j, v, w, surf;
    for (i = 0; i < line.v.length; i++) {
      v = DATA.verbs[line.v[i]];
      if (v && v.w && jp.indexOf(v.w) !== -1) candidates.push({ surface: v.w, tip: v.zh });
    }
    for (j = 0; j < line.w.length; j++) {
      w = DATA.words[line.w[j]];
      if (!w) continue;
      surf = String(w.w).replace(/（[^）]*）/g, "").split("・")[0].trim();
      if (surf && jp.indexOf(surf) !== -1) candidates.push({ surface: surf, tip: w.zh });
    }
    candidates.sort(function (a, b) { return b.surface.length - a.surface.length; });
    var pick = null;
    for (i = 0; i < candidates.length; i++) {
      if (jp.indexOf(candidates[i].surface) !== -1) { pick = candidates[i]; break; }
    }
    var revealed = !!state.clozeRevealed[line.id];
    if (!pick) {
      return revealed
        ? esc(jp)
        : '<button type="button" class="masked" data-reveal="' + line.id + '">🙈 点击核对原句</button>';
    }
    var idx = jp.indexOf(pick.surface);
    var before = esc(jp.slice(0, idx));
    var after = esc(jp.slice(idx + pick.surface.length));
    var mid = revealed
      ? '<mark class="cloze-ans">' + esc(pick.surface) + '</mark>'
      : '<button type="button" class="cloze-blank" data-cloze="' + line.id + '" title="提示：' + esc(pick.tip) + '">（　）</button>';
    return before + mid + after;
  }

  function renderInlineNotes(line) {
    var parts = [];
    for (var i = 0; i < line.v.length; i++) {
      var v = DATA.verbs[line.v[i]];
      parts.push(
        '<div class="mini-item">' +
          '<div class="mini-head"><button type="button" class="link-bank" data-goto-bank="verbs" data-goto-id="' + esc(v.id) + '"><span class="mini-w">' + esc(v.w) + '</span></button><span class="mini-yomi">' + esc(v.yomi) + '</span><span class="mini-pos">' + esc(v.pos) + '</span></div>' +
          '<div class="mini-zh">' + esc(v.zh) + '</div>' +
          '<div class="mini-detail">变形：' + esc(v.forms) + '</div>' +
          (v.jita ? '<div class="mini-detail">自他：' + esc(v.jita) + '</div>' : '') +
          (v.confuse ? '<div class="mini-warn">💡 ' + esc(v.confuse) + '</div>' : '') +
        '</div>'
      );
    }
    for (var j = 0; j < line.w.length; j++) {
      var w = DATA.words[line.w[j]];
      parts.push(
        '<div class="mini-item word">' +
          '<div class="mini-head"><button type="button" class="link-bank" data-goto-bank="words" data-goto-id="' + esc(w.id) + '"><span class="mini-w">' + esc(w.w) + (w.en ? ' (' + esc(w.en) + ')' : '') + '</span></button><span class="mini-yomi">' + esc(w.yomi) + '</span><span class="mini-pos">' + esc(w.pos) + '</span></div>' +
          '<div class="mini-zh">' + esc(w.zh) + '</div>' +
          (w.confuse ? '<div class="mini-warn">💡 ' + esc(w.confuse) + '</div>' : '') +
        '</div>'
      );
    }
    for (var k = 0; k < line.g.length; k++) {
      var g = DATA.grammar[line.g[k]];
      parts.push(
        '<div class="mini-item gram">' +
          '<div class="mini-head"><button type="button" class="link-bank" data-goto-bank="grammar" data-goto-id="' + esc(g.id) + '"><span class="mini-w">' + esc(g.p) + '</span></button><span class="mini-pos">' + esc(g.level) + '</span></div>' +
          '<div class="mini-zh">' + esc(g.zh) + '</div>' +
          '<div class="mini-detail">接续：' + esc(g.conn) + '</div>' +
          '<div class="mini-detail">口语：' + esc(g.spoken) + '</div>' +
          (g.confuse ? '<div class="mini-warn">⚖️ ' + esc(g.confuse) + '</div>' : '') +
        '</div>'
      );
    }
    return '<div class="note-box">' + parts.join("") + '</div>';
  }

  function renderScriptTab() {
    var content = document.getElementById("content");
    var list = getVisibleLines();
    var html = "";

    if (!state.search.trim() && !state.speaker && state.scene > 0 && SCENE_MAP[state.scene]) {
      var sc = SCENE_MAP[state.scene];
      html += '<div class="scene-banner"><h2>第' + sc.id + '幕：' + esc(sc.title) + '</h2><p class="scene-desc">' + esc(sc.desc) + '</p><p class="scene-meta">显示 ' + list.length + ' / ' + sc.count + ' 句' + (useLocalMedia() ? ' · 点台词跳播原声' : '') + (state.shadowGap !== "off" ? ' · 跟读停顿 ' + state.shadowGap : '') + '</p></div>';
    } else {
      html += '<div class="scene-banner"><h2>' + (state.search.trim() ? '搜索结果' : (state.speaker ? '角色：' + esc(state.speaker) : '全片台词')) + '</h2><p>共匹配 ' + list.length + ' 句</p></div>';
    }

    if (!list.length) {
      content.innerHTML = html + '<div class="empty">没有符合当前筛选条件的台词，可以清空搜索框或切换幕次。</div>';
      return;
    }

    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      var isM = !!state.mastered[l.id];
      var isF = !!state.fav[l.id];
      var isRev = !!state.revealed[l.id];
      var isExp = state.expandAll || !!state.expanded[l.id];
      var hasNotes = l.v.length + l.w.length + l.g.length > 0;
      var dictation = state.maskMode === "dictation" && !isRev;
      var hideJp = (state.maskMode === "hide-jp" || dictation) && !isRev;
      var hideZh = (state.maskMode === "hide-zh" || dictation) && !isRev;
      var hideYomi = (state.maskMode === "hide-yomi" || state.maskMode === "hide-jp" || dictation) && !isRev;

      var noteCounts = [];
      if (l.v.length) noteCounts.push("动词 " + l.v.length);
      if (l.w.length) noteCounts.push("单词 " + l.w.length);
      if (l.g.length) noteCounts.push("语法 " + l.g.length);

      var bodyHtml = "";
      if (dictation) {
        bodyHtml = '<div class="masked" data-reveal="' + l.id + '">🎧 听写：先听原声，再点此核对</div>';
      } else if (state.maskMode === "cloze") {
        bodyHtml =
          '<div class="jp-txt cloze-line">' + buildClozeHtml(l) + '</div>' +
          (state.clozeRevealed[l.id] || isRev
            ? '<div class="yomi-txt">' + esc(l.yomi) + '</div><div class="zh-txt">' + esc(l.zh) + '</div>'
            : '<div class="zh-txt muted-hint">答案来自原句；点（　）或听写区核对</div>');
      } else {
        bodyHtml =
          (hideJp
            ? '<div class="masked" data-reveal="' + l.id + '">🙈 点击揭晓日文台词与假名</div>'
            : '<div class="jp-txt speak-btn" data-id="' + l.id + '">' + esc(l.jp) + '</div>' +
              (hideYomi
                ? '<div class="masked" data-reveal="' + l.id + '">👀 点击显示假名读音</div>'
                : '<div class="yomi-txt">' + esc(l.yomi) + '</div>')) +
          (hideZh
            ? '<div class="masked" data-reveal="' + l.id + '">🙈 点击揭晓中文翻译</div>'
            : '<div class="zh-txt">' + esc(l.zh) + '</div>');
      }

      html +=
        '<article class="line-card' + (isM ? " mastered" : "") + (isF ? " faved" : "") + (l.id === state.playingId ? " playing" : "") + '" id="line-' + l.id + '" data-id="' + l.id + '">' +
          '<div class="line-head">' +
            '<div class="line-meta">' +
              '<span class="lid">#' + l.id + (state.search.trim() || state.scene === 0 || state.speaker ? ' · 第' + l.scene + '幕' : '') + '</span>' +
              (l.t0 != null ? '<button type="button" class="ts-pill' + (l.tc === "i" ? " interp" : "") + ' speak-btn" data-id="' + l.id + '" title="跳到此句播放">⏱ ' + fmtTime(l.t0) + '</button>' : '') +
              '<span class="spk ' + spkClass(l.speaker) + '">' + esc(l.speaker) + '</span>' +
              (l.star ? '<span class="star-tag">⭐</span>' : '') +
            '</div>' +
            '<div class="line-actions">' +
              '<button type="button" class="icon-btn speak-btn" data-id="' + l.id + '" title="播放">🔊</button>' +
              '<button type="button" class="icon-btn loop-btn' + (l.id === state.loopId ? " on" : "") + '" data-id="' + l.id + '" title="循环">🔁</button>' +
              '<button type="button" class="icon-btn fav-btn' + (isF ? " on" : "") + '" data-id="' + l.id + '" title="收藏难点">' + (isF ? "★" : "☆") + '</button>' +
              '<button type="button" class="icon-btn check-btn' + (isM ? " on" : "") + '" data-id="' + l.id + '" title="已背">' + (isM ? "✓" : "○") + '</button>' +
            '</div>' +
          '</div>' +
          bodyHtml +
          (hasNotes
            ? '<button type="button" class="note-toggle" data-exp="' + l.id + '"><span>📚 ' + (isExp ? "收起" : "展开") + '解析（' + noteCounts.join(" · ") + '）</span><span>' + (isExp ? "▲" : "▼") + '</span></button>' +
              (isExp ? renderInlineNotes(l) : "")
            : "") +
        '</article>';
    }
    content.innerHTML = html;
  }

  function renderExLines(lids) {
    var html = "";
    for (var i = 0; i < lids.length; i++) {
      var l = LINE_MAP[lids[i]];
      if (!l) continue;
      var sc = SCENE_MAP[l.scene];
      html +=
        '<div class="ex-card">' +
          '<div class="ex-top">' +
            '<button type="button" class="link-line" data-goto-line="' + l.id + '">第' + l.scene + '幕「' + esc(sc ? sc.title : "") + '」· ' + esc(l.speaker) + (l.t0 != null ? ' · ' + fmtTime(l.t0) : '') + '</button>' +
            '<button type="button" class="icon-btn speak-btn" data-id="' + l.id + '">🔊</button>' +
          '</div>' +
          '<div class="ex-jp">' + esc(l.jp) + '</div>' +
          '<div class="ex-yomi">' + esc(l.yomi) + '</div>' +
          '<div class="ex-zh">' + esc(l.zh) + '</div>' +
        '</div>';
    }
    return html;
  }

  function renderBankTab(kind) {
    var content = document.getElementById("content");
    var q = state.search.trim().toLowerCase();
    var arr = kind === "verbs" ? DATA.verbs : (kind === "words" ? DATA.words : DATA.grammar);
    var list = arr.filter(function (item) {
      if (state.starOnly && !item.star) return false;
      if (!q) return true;
      var hay = ((item.w || item.p) + " " + item.yomi + " " + item.zh + " " + (item.en || "") + " " + (item.conn || "") + " " + (item.spoken || "")).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    if (!list.length) {
      content.innerHTML = '<div class="empty">没有匹配的词条。</div>';
      return;
    }

    var html = '<div class="scene-banner"><h2>' +
      (kind === "verbs" ? "📘 动词总表（按あいうえお排序）" : kind === "words" ? "📗 单词与外来语总表（按あいうえお排序）" : "📙 语法与口语缩略总表（按あいうえお排序）") +
      '</h2><p>共显示 ' + list.length + ' 条 · 点击卡片展开变形、易混辨析与电影原台词例句</p></div>';

    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      var key = kind + ":" + x.id;
      var isOpen = state.expandAll || !!state.bankExpanded[key];
      var title = kind === "grammar" ? x.p : (x.w + (x.en ? " (" + x.en + ")" : ""));
      var badge = kind === "grammar" ? x.level : x.pos;

      html +=
        '<div class="bank-card" id="bank-' + esc(x.id) + '">' +
          '<div class="bank-summary" data-bank="' + key + '">' +
            '<div class="bank-left">' +
              '<div class="bank-title">' + (x.star ? "⭐ " : "") + esc(title) + ' <span class="mini-yomi">' + esc(x.yomi) + '</span> <span class="mini-pos">' + esc(badge) + '</span></div>' +
              '<div class="bank-sub">' + esc(x.zh) + '</div>' +
            '</div>' +
            '<div class="line-actions">' +
              (kind !== "grammar" ? '<button type="button" class="icon-btn speak-raw" data-jp="' + esc(x.w.replace(/[（(][^）)]*[）)]/g, "").split("／")[0]) + '" data-zh="' + esc(x.zh) + '">🔊</button>' : '') +
              '<span>' + (isOpen ? "▲" : "▼") + '</span>' +
            '</div>' +
          '</div>';
      if (isOpen) {
        html += '<div class="bank-body">';
        if (kind === "verbs") {
          html += '<div class="mini-detail"><strong>五种变形：</strong>' + esc(x.forms) + '</div>';
          if (x.jita) html += '<div class="mini-detail"><strong>自他对应：</strong>' + esc(x.jita) + '</div>';
          if (x.confuse) html += '<div class="mini-warn">💡 ' + esc(x.confuse) + '</div>';
        } else if (kind === "words") {
          if (x.en) html += '<div class="mini-detail"><strong>外来语原词：</strong>' + esc(x.w) + ' → ' + esc(x.en) + '</div>';
          if (x.confuse) html += '<div class="mini-warn">💡 ' + esc(x.confuse) + '</div>';
        } else {
          html += '<div class="mini-detail"><strong>接续：</strong>' + esc(x.conn) + '</div>';
          html += '<div class="mini-detail"><strong>电影口语与语气：</strong>' + esc(x.spoken) + '</div>';
          if (x.confuse) html += '<div class="mini-warn">⚖️ ' + esc(x.confuse) + '</div>';
        }
        html += renderExLines(x.lines.slice(0, 3));
        html += '</div>';
      }
      html += '</div>';
    }
    content.innerHTML = html;
  }

  function renderBottomBar() {
    var bar = document.getElementById("bottom-bar");
    if (!bar) return;
    if (state.tab !== "script") {
      bar.hidden = true;
      document.body.classList.remove("has-bottom-bar");
      return;
    }
    bar.hidden = false;
    document.body.classList.add("has-bottom-bar");
    var lid = state.playingId || state.lastLineId;
    bar.innerHTML =
      '<button type="button" class="bb-btn" id="bb-prev" aria-label="上一句">⏮</button>' +
      '<button type="button" class="bb-btn main" id="bb-play" aria-label="播放暂停">▶</button>' +
      '<button type="button" class="bb-btn" id="bb-next" aria-label="下一句">⏭</button>' +
      '<button type="button" class="bb-btn' + (state.loopId ? " on" : "") + '" id="bb-loop" aria-label="循环">🔁</button>' +
      '<span class="bb-now">' + (lid ? "#" + lid : "—") + '</span>';
    syncBottomPlayBtn();
  }

  function exportProgress() {
    var payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      mastered: Object.keys(state.mastered).map(Number).sort(function (a, b) { return a - b; }),
      fav: Object.keys(state.fav).map(Number).sort(function (a, b) { return a - b; }),
      lastLineId: state.lastLineId,
      lastScene: state.scene,
      settings: {
        rate: state.rate, mediaRate: state.mediaRate, audioFx: state.audioFx, repeat: state.repeat, readZh: state.readZh, offset: state.offset,
        shadowGap: state.shadowGap, loopCount: state.loopCount, fontSize: state.fontSize
      }
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "spirited_away_progress.json";
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  function importProgress(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result));
        if (data.mastered && Array.isArray(data.mastered)) {
          state.mastered = {};
          for (var i = 0; i < data.mastered.length; i++) state.mastered[data.mastered[i]] = true;
          saveMastered();
        }
        if (data.fav && Array.isArray(data.fav)) {
          state.fav = {};
          for (var j = 0; j < data.fav.length; j++) state.fav[data.fav[j]] = true;
          saveFav();
        }
        if (data.lastLineId) saveLastPos(data.lastLineId, data.lastScene);
        if (data.settings) {
          var s = data.settings;
          if (s.rate != null) { state.rate = s.rate; localStorage.setItem("sa_rate", String(state.rate)); }
          if (s.mediaRate != null && isFinite(s.mediaRate)) { state.mediaRate = s.mediaRate; localStorage.setItem("sa_media_rate", String(state.mediaRate)); applyMediaRate(); }
          if (s.audioFx === "raw" || s.audioFx === "vocal" || s.audioFx === "clean") { state.audioFx = s.audioFx; try { localStorage.setItem("sa_audio_fx", state.audioFx); } catch (e) {} }
          if (s.repeat != null) { state.repeat = !!s.repeat; localStorage.setItem("sa_read_repeat", state.repeat ? "1" : "0"); }
          if (s.readZh != null) { state.readZh = !!s.readZh; localStorage.setItem("sa_read_zh", state.readZh ? "1" : "0"); }
          if (s.offset != null) { state.offset = s.offset; localStorage.setItem("sa_time_offset", String(state.offset)); }
          if (s.shadowGap) { state.shadowGap = s.shadowGap; localStorage.setItem("sa_shadow_gap_v1", state.shadowGap); }
          if (s.loopCount != null) { state.loopCount = s.loopCount; localStorage.setItem("sa_loop_count_v1", String(state.loopCount)); }
          if (s.fontSize) { state.fontSize = s.fontSize; localStorage.setItem("sa_font_v1", state.fontSize); }
        }
        renderAll();
        alert("进度已导入：已背 " + Object.keys(state.mastered).length + " · 收藏 " + Object.keys(state.fav).length);
      } catch (err) {
        alert("导入失败：不是有效的进度 JSON");
      }
    };
    reader.readAsText(file);
  }

  function gotoBank(kind, id) {
    state.tab = kind;
    state.search = "";
    state.bankExpanded[kind + ":" + id] = true;
    renderAll();
    setTimeout(function () {
      var el = document.getElementById("bank-" + id);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  }

  function gotoLine(lid) {
    var line = LINE_MAP[lid];
    if (!line) return;
    state.tab = "script";
    state.scene = line.scene;
    state.search = "";
    state.speaker = "";
    state.favOnly = false;
    state.starOnly = false;
    state.unmasteredOnly = false;
    saveLastPos(lid, line.scene);
    renderAll();
    setTimeout(function () { scrollToLine(lid); }, 60);
  }

  function renderAll() {
    applyFont();
    renderTabs();
    renderControls();
    if (state.tab === "script") renderScriptTab();
    else renderBankTab(state.tab);
    renderBottomBar();
    updatePlayUI();
  }

  function bindEvents() {
    // Local media file input
    var fin = document.getElementById("media-file-input");
    if (fin) {
      fin.addEventListener("change", function () {
        var f = fin.files && fin.files[0];
        if (!f) return;
        mountLocalMedia(f, f.name, f.type, false);
        fin.value = "";
      });
    }

    // Media dock controls (event delegation without destroying <video> on collapse/size!)
    document.getElementById("media-dock").addEventListener("click", function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      if (btn.id === "m-remove") {
        removeLocalMedia();
      } else if (btn.id === "m-src-media") {
        state.playSource = "media";
        document.getElementById("m-src-media").classList.add("on");
        document.getElementById("m-src-tts").classList.remove("on");
        resumeFxIfNeeded();
        updatePlayUI();
        renderControls();
      } else if (btn.id === "m-src-tts") {
        stopAll();
        state.playSource = "tts";
        document.getElementById("m-src-tts").classList.add("on");
        document.getElementById("m-src-media").classList.remove("on");
        updatePlayUI();
        renderControls();
      } else if (btn.id === "m-toggle-vis") {
        state.videoCollapsed = !state.videoCollapsed;
        var st = document.querySelector(".video-stage");
        if (st) st.classList.toggle("collapsed", state.videoCollapsed);
        btn.textContent = state.videoCollapsed ? "展开画面" : "收起画面";
      } else if (btn.id === "m-toggle-size") {
        state.videoLarge = !state.videoLarge;
        var st2 = document.querySelector(".video-stage");
        if (st2) st2.classList.toggle("large", state.videoLarge);
        btn.textContent = state.videoLarge ? "小画面" : "大画面";
      } else if (btn.id === "m-play-toggle" && mediaEl) {
        if (mediaEl.paused) {
          clearSegmentWatch();
          applyMediaRate();
          resumeFxIfNeeded();
          var pr = mediaEl.play();
          if (pr && pr.catch) pr.catch(function () {});
        } else {
          mediaEl.pause();
        }
      } else if (btn.hasAttribute("data-mrate")) {
        state.mediaRate = parseFloat(btn.getAttribute("data-mrate")) || 1.0;
        localStorage.setItem("sa_media_rate", String(state.mediaRate));
        applyMediaRate();
        refreshFxRow();
        renderControls();
      } else if (btn.hasAttribute("data-fx")) {
        setAudioFx(btn.getAttribute("data-fx"));
      } else if (btn.id === "m-prev") {
        navPrev();
      } else if (btn.id === "m-next") {
        navNext();
      } else if (btn.id === "m-replay") {
        navReplay();
      } else if (btn.id === "m-loop") {
        var mid = state.playingId || state.lastLineId;
        if (mid) playLine(mid, true);
      } else if (btn.hasAttribute("data-off")) {
        var v = btn.getAttribute("data-off");
        if (v === "reset") state.offset = 0;
        else state.offset = Math.round((state.offset + parseFloat(v)) * 10) / 10;
        localStorage.setItem("sa_time_offset", String(state.offset));
        var ov = document.getElementById("m-off-val");
        if (ov) ov.textContent = "当前 " + (state.offset >= 0 ? "+" : "") + state.offset.toFixed(1);
      }
    });

    document.getElementById("tabs").addEventListener("click", function (e) {
      var btn = e.target.closest(".tab");
      if (!btn) return;
      stopAll();
      state.tab = btn.getAttribute("data-tab");
      state.search = "";
      renderAll();
    });

    document.getElementById("controls").addEventListener("click", function (e) {
      var t = e.target.closest("button");
      if (!t) return;
      if (t.id === "btn-prev" && state.scene > 1) {
        stopAll(); state.scene--; saveLastPos(null, state.scene); renderAll();
      } else if (t.id === "btn-next" && state.scene > 0 && state.scene < DATA.scenes.length) {
        stopAll(); state.scene++; saveLastPos(null, state.scene); renderAll();
      } else if (t.id === "btn-seq") {
        playSceneSequential();
      } else if (t.id === "btn-resume") {
        var ll = LINE_MAP[state.lastLineId];
        if (ll) {
          state.scene = ll.scene;
          state.search = "";
          renderAll();
          setTimeout(function () {
            scrollToLine(ll.id);
            playSceneSequential(ll.id);
          }, 80);
        }
      } else if (t.id === "btn-repeat") {
        state.repeat = !state.repeat;
        localStorage.setItem("sa_read_repeat", state.repeat ? "1" : "0");
        renderControls();
      } else if (t.id === "btn-readzh") {
        state.readZh = !state.readZh;
        localStorage.setItem("sa_read_zh", state.readZh ? "1" : "0");
        renderControls();
      } else if (t.id === "btn-star") {
        state.starOnly = !state.starOnly;
        renderAll();
      } else if (t.id === "btn-unmastered") {
        state.unmasteredOnly = !state.unmasteredOnly;
        renderAll();
      } else if (t.id === "btn-favonly") {
        state.favOnly = !state.favOnly;
        renderAll();
      } else if (t.id === "btn-more") {
        state.moreOpen = !state.moreOpen;
        renderControls();
      } else if (t.id === "btn-expand-all") {
        state.expandAll = !state.expandAll;
        renderAll();
      } else if (t.id === "btn-export") {
        exportProgress();
      } else if (t.hasAttribute("data-rate")) {
        var rv = parseFloat(t.getAttribute("data-rate"));
        if (mediaModeActive()) {
          state.mediaRate = rv;
          localStorage.setItem("sa_media_rate", String(rv));
          applyMediaRate();
        } else {
          state.rate = rv;
          localStorage.setItem("sa_rate", String(state.rate));
        }
        renderControls();
      } else if (t.hasAttribute("data-mask")) {
        state.maskMode = t.getAttribute("data-mask");
        state.revealed = {};
        state.clozeRevealed = {};
        renderAll();
      } else if (t.hasAttribute("data-gap")) {
        state.shadowGap = t.getAttribute("data-gap");
        localStorage.setItem("sa_shadow_gap_v1", state.shadowGap);
        renderControls();
      } else if (t.hasAttribute("data-loops")) {
        state.loopCount = parseInt(t.getAttribute("data-loops"), 10) || 0;
        localStorage.setItem("sa_loop_count_v1", String(state.loopCount));
        renderControls();
      } else if (t.hasAttribute("data-font")) {
        state.fontSize = t.getAttribute("data-font");
        localStorage.setItem("sa_font_v1", state.fontSize);
        applyFont();
        renderControls();
      }
    });

    document.getElementById("controls").addEventListener("change", function (e) {
      if (e.target && e.target.id === "scene-select") {
        stopAll();
        state.scene = parseInt(e.target.value, 10);
        saveLastPos(null, state.scene);
        renderAll();
      } else if (e.target && e.target.id === "speaker-select") {
        state.speaker = e.target.value;
        renderAll();
      } else if (e.target && e.target.id === "progress-file-input") {
        var pf = e.target.files && e.target.files[0];
        if (pf) importProgress(pf);
        e.target.value = "";
      }
    });

    var bb = document.getElementById("bottom-bar");
    if (bb) {
      bb.addEventListener("click", function (e) {
        var b = e.target.closest("button");
        if (!b) return;
        if (b.id === "bb-prev") navPrev();
        else if (b.id === "bb-next") navNext();
        else if (b.id === "bb-play") navTogglePlay();
        else if (b.id === "bb-loop") {
          var id = state.playingId || state.lastLineId;
          if (id) playLine(id, true);
        }
      });
    }

    document.getElementById("controls").addEventListener("input", function (e) {
      if (e.target && e.target.id === "search-input") {
        state.search = e.target.value;
        if (state.tab === "script") renderScriptTab();
        else renderBankTab(state.tab);
      }
    });

    document.getElementById("content").addEventListener("click", function (e) {
      var speakBtn = e.target.closest(".speak-btn");
      if (speakBtn) {
        e.stopPropagation();
        playLine(parseInt(speakBtn.getAttribute("data-id"), 10), false);
        return;
      }
      var speakRaw = e.target.closest(".speak-raw");
      if (speakRaw) {
        e.stopPropagation();
        playTextRaw(speakRaw.getAttribute("data-jp"), speakRaw.getAttribute("data-zh"));
        return;
      }
      var loopBtn = e.target.closest(".loop-btn");
      if (loopBtn) {
        e.stopPropagation();
        playLine(parseInt(loopBtn.getAttribute("data-id"), 10), true);
        return;
      }
      var favBtn = e.target.closest(".fav-btn");
      if (favBtn) {
        e.stopPropagation();
        var fid = parseInt(favBtn.getAttribute("data-id"), 10);
        if (state.fav[fid]) delete state.fav[fid];
        else state.fav[fid] = true;
        saveFav();
        renderAll();
        return;
      }
      var checkBtn = e.target.closest(".check-btn");
      if (checkBtn) {
        e.stopPropagation();
        var lid = parseInt(checkBtn.getAttribute("data-id"), 10);
        if (state.mastered[lid]) delete state.mastered[lid];
        else state.mastered[lid] = true;
        saveMastered();
        renderAll();
        return;
      }
      var clozeBtn = e.target.closest("[data-cloze]");
      if (clozeBtn) {
        var cid = parseInt(clozeBtn.getAttribute("data-cloze"), 10);
        state.clozeRevealed[cid] = true;
        renderScriptTab();
        return;
      }
      var rev = e.target.closest("[data-reveal]");
      if (rev) {
        var rlid = parseInt(rev.getAttribute("data-reveal"), 10);
        state.revealed[rlid] = true;
        state.clozeRevealed[rlid] = true;
        renderScriptTab();
        return;
      }
      var gb = e.target.closest("[data-goto-bank]");
      if (gb) {
        gotoBank(gb.getAttribute("data-goto-bank"), gb.getAttribute("data-goto-id"));
        return;
      }
      var gl = e.target.closest("[data-goto-line]");
      if (gl) {
        gotoLine(parseInt(gl.getAttribute("data-goto-line"), 10));
        return;
      }
      var exp = e.target.closest("[data-exp]");
      if (exp) {
        var elid = parseInt(exp.getAttribute("data-exp"), 10);
        if (state.expandAll) state.expandAll = false;
        state.expanded[elid] = !state.expanded[elid];
        renderScriptTab();
        return;
      }
      var bank = e.target.closest("[data-bank]");
      if (bank) {
        var bkey = bank.getAttribute("data-bank");
        if (state.expandAll) state.expandAll = false;
        state.bankExpanded[bkey] = !state.bankExpanded[bkey];
        renderBankTab(state.tab);
        return;
      }
    });
  }



  ["pointerdown", "touchend", "keydown"].forEach(function (ev) {
    document.addEventListener(ev, restoreSavedFxOnGesture, true);
  });

  applyFont();

  fetch("data.json?v=24")
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (d) {
      DATA = d;
      for (var i = 0; i < d.lines.length; i++) LINE_MAP[d.lines[i].id] = d.lines[i];
      for (var j = 0; j < d.scenes.length; j++) SCENE_MAP[d.scenes[j].id] = d.scenes[j];
      document.getElementById("star-note").textContent = d.meta.star_criterion;
      document.getElementById("source-note").textContent = d.meta.source_note;
      bindEvents();
      renderAll();
      // Auto-restore cached local audio/video if present in IndexedDB
      loadMediaFromIdb().then(function (rec) {
        if (rec && rec.blob) {
          mountLocalMedia(rec.blob, rec.name, rec.type, true);
        }
      });
    })
    .catch(function (err) {
      document.getElementById("content").innerHTML =
        '<div class="empty">加载台词数据失败：' + esc(err.message) + '</div>';
    });
})();

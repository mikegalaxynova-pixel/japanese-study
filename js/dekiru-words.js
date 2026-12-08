(function () {
  "use strict";

  var cfg = window.DEKIRU_CONFIG || {};
  var STORAGE_KEY = cfg.storageKey || "dekiru_words_v2";
  var DELETED_KEY = STORAGE_KEY + "_deleted";
  var GAP_MS = 1500;
  var REPEAT_GAP_MS = 400;
  var PAIR_GAP_MS = 300;
  var READ_ZH_KEY = "jp_study_read_zh";
  var RB = /\{([^{}|]+)\|([^{}|]+)\}/g;

  var data = null;
  var groupsById = {};
  var filteredGroups = [];
  var filterLevel = "all";
  var POS_ORDER = ["noun", "verb", "adj", "other"];
  var POS_LABELS = { noun: "名词", verb: "动词", adj: "形容词", other: "其他" };
  var posSel = [];
  var viewGroup = null;
  var playlist = [];
  var playSource = { type: "group", id: null };
  var index = 0;
  var playing = false;
  var paused = false;
  var pass = 1;
  var cmd = null;
  var rate = 0.7;
  var twice = false;
  var loopOn = false;
  var randomOn = false;
  var readZh = false;
  var speakPhase = "ja";
  var jaVoice = null;
  var zhVoice = null;
  var wakeLock = null;
  var resumeTimer = null;
  var gapTimer = null;
  var currentUtterance = null;
  var searchQuery = "";
  var sheetItem = null;
  var deletedSet = {};
  var deletedOrder = [];
  var toastTimer = null;
  var toastUndoKey = null;

  var el = {};

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function ruby(s) {
    return esc(s).replace(RB, "<ruby>$1<rt>$2</rt></ruby>");
  }

  function plain(s) {
    return String(s || "").replace(RB, "$1");
  }

  function yomi(s) {
    return String(s || "").replace(RB, "$2");
  }

  function speakable(s) {
    return String(s || "")
      .replace(/([0-9０-９])\{([^{}|]+)\|([^{}|]+)\}/g, "$1$2")
      .replace(RB, "$1")
      .replace(/[～〜（）()／]/g, "")
      .trim();
  }

  function speakText(word) {
    return String(word || "").replace(/^[~～〜]+/, "").replace(/[（）()／]/g, "").trim();
  }

  function speakZhText(zh) {
    var s = String(zh == null ? "" : zh);
    s = s.replace(/[★☆⭐]/g, "");
    s = s.replace(/[（(\[]\s*(自译|新例句|书里没有)\s*[）)\]]/g, "");
    s = s.replace(/(^|[·•\s,，；;／/])(自译|新例句|书里没有)(?=$|[·•\s,，；;／/）)\]])/g, "$1");
    s = s.replace(/[（(\[]\s*课本\s*[）)\]]/g, "");
    s = s.replace(/[·•]\s*课本\s*(?=$|[·•,，；;／/])/g, "");
    s = s.replace(/[（()）\[\]【】「」『』《》〈〉〔〕]/g, "");
    s = s.replace(/[／/|｜；;、·•]+/g, "，");
    s = s.replace(/[,，]{2,}/g, "，");
    s = s.replace(/(?:^\s*，\s*)+|(?:\s*，\s*)+$/g, "");
    s = s.replace(/\s+/g, "");
    if (s === "自译" || s === "新例句" || s === "书里没有") return "";
    return s;
  }

  function posClass(pos) {
    if (pos === "动词") return "verb";
    if (pos === "形容词") return "adj";
    if (pos === "名词" || pos === "课内短语") return "noun";
    return "oth";
  }

  function loadSettings() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; }
    catch (e) { return {}; }
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        group: playSource.type === "group" ? playSource.id : viewGroup,
        index: index,
        rate: rate,
        twice: twice,
        loop: loopOn,
        random: randomOn,
        readZh: readZh,
        filter: filterLevel,
        pos: posSel.slice()
      }));
      try { localStorage.setItem(READ_ZH_KEY, readZh ? "1" : "0"); } catch (e2) {}
    } catch (e) {}
  }

  function loadSharedReadZh() {
    try {
      var v = localStorage.getItem(READ_ZH_KEY);
      if (v === "1" || v === "true") return true;
      if (v === "0" || v === "false") return false;
    } catch (e) {}
    return null;
  }

  function pickVoice() {
    if (!window.speechSynthesis) return;
    var voices = speechSynthesis.getVoices() || [];
    jaVoice = voices.filter(function (v) { return v.lang === "ja-JP"; })[0]
      || voices.filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf("ja") === 0; })[0]
      || null;
    zhVoice = voices.filter(function (v) { return v.lang === "zh-CN"; })[0]
      || voices.filter(function (v) { return v.lang === "zh_CN"; })[0]
      || voices.filter(function (v) { return v.lang && /^zh-Hans/i.test(v.lang); })[0]
      || voices.filter(function (v) {
        var lang = (v.lang || "").toLowerCase();
        return lang.indexOf("zh") === 0 && lang.indexOf("hk") === -1 && lang.indexOf("tw") === -1 && lang.indexOf("hant") === -1;
      })[0]
      || voices.filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf("zh") === 0; })[0]
      || null;
  }

  function waitForVoices() {
    if (!window.speechSynthesis) return;
    pickVoice();
    speechSynthesis.addEventListener("voiceschanged", function () { pickVoice(); }, { once: true });
    if (!(speechSynthesis.getVoices() || []).length) setTimeout(pickVoice, 800);
  }

  async function requestWake() {
    if (!("wakeLock" in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request("screen"); }
    catch (e) { wakeLock = null; }
  }

  async function releaseWake() {
    if (!wakeLock) return;
    try { await wakeLock.release(); } catch (e) {}
    wakeLock = null;
  }

  function startResumeWatch() {
    stopResumeWatch();
    if (!window.speechSynthesis) return;
    resumeTimer = setInterval(function () {
      if (!playing || paused) return;
      try { if (speechSynthesis.speaking) speechSynthesis.resume(); } catch (e) {}
    }, 8000);
  }

  function stopResumeWatch() {
    if (resumeTimer) { clearInterval(resumeTimer); resumeTimer = null; }
  }

  function clearGap() {
    if (gapTimer) { clearTimeout(gapTimer); gapTimer = null; }
  }

  function allWords() {
    var out = [];
    if (!filteredGroups.length) return out;
    filteredGroups.forEach(function (g) {
      g.words.forEach(function (w, i) {
        out.push({ word: w, group: g.id, orig: i });
      });
    });
    return out;
  }

  function visibleWords() {
    var q = (searchQuery || "").trim();
    if (q) {
      var nq = q.toLowerCase();
      return allWords().filter(function (item) {
        var w = item.word;
        return (w.w && w.w.indexOf(q) !== -1)
          || (w.r && w.r.indexOf(q) !== -1)
          || (w.zh && w.zh.indexOf(q) !== -1)
          || (w.pos && w.pos.indexOf(q) !== -1)
          || (w.en && String(w.en).toLowerCase().indexOf(nq) !== -1)
          || (w.origin && String(w.origin).toLowerCase().indexOf(nq) !== -1);
      });
    }
    var gid = viewGroup || (filteredGroups[0] && filteredGroups[0].id);
    var g = groupsById[gid];
    if (!g) return [];
    return g.words.map(function (w, i) { return { word: w, group: g.id, orig: i }; });
  }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function buildPlaylist(gid, useRandom) {
    var g = groupsById[gid];
    if (!g) return [];
    var items = g.words.map(function (w, i) { return { word: w, group: g.id, orig: i }; });
    return useRandom ? shuffle(items.slice()) : items;
  }

  function currentItem() { return playlist[index] || null; }

  function showNow(item) {
    if (!item) {
      el.nowWord.textContent = "—";
      el.nowReading.textContent = searchQuery ? "没有匹配的词" : "请选择一个类别";
      el.nowZh.textContent = "";
      el.nowProgress.textContent = "0 / 0";
      return;
    }
    var w = item.word;
    el.nowWord.textContent = w.w;
    el.nowReading.textContent = w.r;
    el.nowZh.textContent = w.zh || "";
    var bits = [(index + 1) + " / " + playlist.length, item.group + " 行"];
    if (w.pos) bits.push(w.posd ? w.pos + " · " + w.posd : w.pos);
    el.nowProgress.textContent = bits.join(" · ");
  }

  function highlightList() {
    var item = currentItem();
    var nodes = el.list.querySelectorAll(".word");
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var on = item && n.getAttribute("data-group") === item.group && Number(n.getAttribute("data-orig")) === item.orig;
      n.classList.toggle("current", !!on);
      if (on) {
        try { n.scrollIntoView({ block: "center", behavior: "smooth", inline: "nearest" }); }
        catch (e) { n.scrollIntoView(true); }
      }
    }
  }

  function renderCats() {
    el.cats.innerHTML = "";
    filteredGroups.forEach(function (g) {
      var wrap = document.createElement("div");
      wrap.className = "cat" + (viewGroup === g.id && !searchQuery ? " on" : "");
      wrap.setAttribute("role", "listitem");
      wrap.setAttribute("data-group", g.id);
      var sel = document.createElement("button");
      sel.type = "button";
      sel.className = "cat-sel";
      sel.innerHTML = '<span class="kana"></span><span class="n"></span>';
      sel.querySelector(".kana").textContent = g.id;
      sel.querySelector(".n").textContent = String(g.count);
      sel.setAttribute("aria-label", g.id + "行，" + g.count + " 个词");
      sel.addEventListener("click", function () {
        el.search.value = "";
        searchQuery = "";
        selectGroup(g.id, 0, false);
      });
      var play = document.createElement("button");
      play.type = "button";
      play.className = "cat-play";
      play.setAttribute("data-group", g.id);
      play.setAttribute("aria-label", "播放" + g.id + "行");
      play.textContent = "▶ 播放";
      play.addEventListener("click", function () { startGroup(g.id, 0); });
      wrap.appendChild(sel);
      wrap.appendChild(play);
      el.cats.appendChild(wrap);
    });
  }

  function renderList() {
    var items = visibleWords();
    el.list.innerHTML = "";
    if (searchQuery.trim()) {
      el.listTitle.textContent = "搜索「" + searchQuery.trim() + "」";
      el.listCount.textContent = items.length + " 词";
    } else {
      var gid = viewGroup || (filteredGroups[0] && filteredGroups[0].id);
      el.listTitle.textContent = gid + " 行";
      el.listCount.textContent = items.length + " 词";
    }
    if (!items.length) {
      el.status.hidden = false;
      el.status.textContent = "没有找到匹配的词。";
      return;
    }
    el.status.hidden = true;
    var frag = document.createDocumentFragment();
    items.forEach(function (item) {
      var w = item.word;
      var row = document.createElement("div");
      row.className = "word";
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.setAttribute("data-group", item.group);
      row.setAttribute("data-orig", String(item.orig));
      row.setAttribute("data-id", w.id);
      var pos = w.posd ? w.pos + " · " + w.posd : w.pos;
      row.innerHTML = '<div class="main"><span class="w"></span><span class="r"></span><span class="zh"></span></div>'
        + '<div class="meta"><span class="lv"></span><span class="badge ' + posClass(w.pos) + '"></span></div>'
        + '<button type="button" class="say" aria-label="朗读">🔊</button>';
      row.querySelector(".w").textContent = w.w;
      row.querySelector(".r").textContent = w.r;
      row.querySelector(".zh").textContent = w.zh || "";
      row.querySelector(".badge").textContent = pos;
      row.querySelector(".lv").innerHTML = levelBadgeHtml(w) + (w.star ? badgeHtml("⭐", "star") : "");
      row.querySelector(".say").addEventListener("click", function (ev) {
        ev.stopPropagation();
        speakWordAndMaybeZh(w);
      });
      row.addEventListener("click", function () { openDetails(item); });
      row.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openDetails(item);
        }
      });
      frag.appendChild(row);
    });
    el.list.appendChild(frag);
    highlightList();
  }

  function selectGroup(gid, startIndex, keepPlaylist) {
    viewGroup = gid;
    if (!keepPlaylist) {
      playSource = { type: "group", id: gid };
      playlist = buildPlaylist(gid, randomOn);
      index = Math.max(0, Math.min(startIndex || 0, Math.max(0, playlist.length - 1)));
    }
    renderCats();
    renderList();
    showNow(currentItem());
    highlightList();
    saveSettings();
    updateButtons();
  }

  function updateButtons() {
    var has = playlist.length > 0;
    el.btnPrev.disabled = !has;
    el.btnNext.disabled = !has;
    el.btnStop.disabled = !playing && !paused;
    if (playing && !paused) {
      el.btnPlay.textContent = "暂停";
      el.btnPlay.setAttribute("aria-label", "暂停");
    } else if (playing && paused) {
      el.btnPlay.textContent = "继续";
      el.btnPlay.setAttribute("aria-label", "继续");
    } else {
      el.btnPlay.textContent = "▶ 播放";
      el.btnPlay.setAttribute("aria-label", "播放");
    }
    el.optSlow.classList.toggle("on", rate < 0.95);
    el.optSlow.setAttribute("aria-pressed", rate < 0.95 ? "true" : "false");
    el.optNormal.classList.toggle("on", rate >= 0.95);
    el.optNormal.setAttribute("aria-pressed", rate >= 0.95 ? "true" : "false");
    el.optTwice.classList.toggle("on", twice);
    el.optTwice.setAttribute("aria-pressed", twice ? "true" : "false");
    if (el.optZh) {
      el.optZh.classList.toggle("on", readZh);
      el.optZh.setAttribute("aria-pressed", readZh ? "true" : "false");
    }
    el.optLoop.classList.toggle("on", loopOn);
    el.optLoop.setAttribute("aria-pressed", loopOn ? "true" : "false");
    el.optRandom.classList.toggle("on", randomOn);
    el.optRandom.setAttribute("aria-pressed", randomOn ? "true" : "false");
  }

  function cancelSpeech() {
    clearGap();
    currentUtterance = null;
    if (window.speechSynthesis) {
      try { speechSynthesis.cancel(); } catch (e) {}
    }
  }

  function startGroup(gid, startIndex) {
    el.search.value = "";
    searchQuery = "";
    viewGroup = gid;
    playSource = { type: "group", id: gid };
    playlist = buildPlaylist(gid, randomOn);
    index = Math.max(0, Math.min(startIndex || 0, Math.max(0, playlist.length - 1)));
    pass = 1;
    renderCats();
    renderList();
    beginPlay();
  }

  function startVisible(startIndex) {
    var items = visibleWords();
    if (searchQuery.trim()) {
      playSource = { type: "search", q: searchQuery.trim() };
      playlist = randomOn ? shuffle(items.slice()) : items.slice();
    } else {
      var gid = viewGroup || (filteredGroups[0] && filteredGroups[0].id);
      playSource = { type: "group", id: gid };
      playlist = buildPlaylist(gid, randomOn);
    }
    index = Math.max(0, Math.min(startIndex || 0, Math.max(0, playlist.length - 1)));
    pass = 1;
    beginPlay();
  }

  function beginPlay() {
    if (!playlist.length) return;
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      el.status.hidden = false;
      el.status.textContent = "这个浏览器不支持朗读。请改用 Safari 或 Chrome。";
      return;
    }
    cmd = null;
    cancelSpeech();
    playing = true;
    paused = false;
    pickVoice();
    requestWake();
    startResumeWatch();
    showNow(currentItem());
    highlightList();
    saveSettings();
    updateButtons();
    speakCurrent();
  }

  function speakCurrent() {
    var item = currentItem();
    if (!item) { stopPlay(false); return; }
    showNow(item);
    highlightList();
    saveSettings();
    speakPhase = "ja";
    speakUtterance(speakText(item.word.w), "ja", function (kind) { onEnded(kind); });
  }

  function applyVoice(u, lang) {
    var isZh = lang === "zh" || lang === "zh-CN";
    u.lang = isZh ? "zh-CN" : "ja-JP";
    if (isZh) {
      if (zhVoice) u.voice = zhVoice;
    } else if (jaVoice) {
      u.voice = jaVoice;
    }
  }

  function speakUtterance(text, lang, done) {
    if (!text) { if (done) done("end"); return; }
    var u = new SpeechSynthesisUtterance(text);
    u.rate = rate;
    applyVoice(u, lang || "ja");
    currentUtterance = u;
    u.onend = function () {
      if (currentUtterance !== u) return;
      currentUtterance = null;
      if (done) done("end");
    };
    u.onerror = function (ev) {
      if (currentUtterance !== u) return;
      currentUtterance = null;
      var err = ev && ev.error;
      if (done) done(err === "canceled" || err === "interrupted" ? "cancel" : "error");
    };
    try { speechSynthesis.speak(u); }
    catch (e) { if (done) done("error"); }
  }

  function onEnded(kind) {
    if (cmd === "stop" || !playing) return;
    if (cmd === "pause") return;
    if (cmd === "skip") {
      cmd = null;
      pass = 1;
      if (playing && !paused) speakCurrent();
      return;
    }
    if (kind === "cancel") return;
    if (kind !== "end") {
      paused = true;
      cmd = "pause";
      clearGap();
      updateButtons();
      return;
    }
    if (speakPhase === "ja" && readZh) {
      var item = currentItem();
      var zh = item ? speakZhText(item.word.zh) : "";
      if (zh) {
        speakPhase = "zh";
        scheduleGap(PAIR_GAP_MS, function () {
          if (playing && !paused && cmd == null) {
            speakUtterance(zh, "zh", function (k) { onEnded(k); });
          }
        });
        return;
      }
    }
    if (twice && pass === 1) {
      pass = 2;
      speakPhase = "ja";
      scheduleGap(REPEAT_GAP_MS, function () {
        if (playing && !paused && cmd == null) speakCurrent();
      });
      return;
    }
    scheduleGap(GAP_MS, advanceAndSpeak);
  }

  function scheduleGap(ms, fn) {
    clearGap();
    if (ms <= 0) { fn(); return; }
    gapTimer = setTimeout(function () { gapTimer = null; fn(); }, ms);
  }

  function advanceAndSpeak() {
    if (!playing || paused || cmd === "stop") return;
    if (cmd === "skip") {
      cmd = null;
      pass = 1;
      speakCurrent();
      return;
    }
    if (cmd === "pause") return;
    index += 1;
    if (index >= playlist.length) {
      if (loopOn) {
        index = 0;
      } else {
        index = Math.max(0, playlist.length - 1);
        stopPlay(false);
        showNow(currentItem());
        highlightList();
        return;
      }
    }
    pass = 1;
    speakCurrent();
  }

  function stopPlay(resetIndex) {
    cmd = "stop";
    playing = false;
    paused = false;
    pass = 1;
    cancelSpeech();
    stopResumeWatch();
    releaseWake();
    if (resetIndex) {
      index = 0;
      showNow(currentItem());
      highlightList();
    }
    saveSettings();
    updateButtons();
  }

  function pausePlay() {
    if (!playing || paused) return;
    paused = true;
    cmd = "pause";
    clearGap();
    if (window.speechSynthesis) {
      try { speechSynthesis.pause(); } catch (e) {}
      setTimeout(function () {
        if (playing && paused && speechSynthesis.speaking && !speechSynthesis.paused) {
          try { speechSynthesis.cancel(); } catch (e) {}
        }
      }, 120);
    }
    updateButtons();
  }

  function resumePlay() {
    if (!playing || !paused) return;
    paused = false;
    cmd = null;
    pickVoice();
    requestWake();
    startResumeWatch();
    updateButtons();
    if (window.speechSynthesis && speechSynthesis.paused) {
      try { speechSynthesis.resume(); return; } catch (e) {}
    }
    pass = 1;
    speakCurrent();
  }

  function skipTo(nextIndex) {
    if (!playlist.length) return;
    index = Math.max(0, Math.min(nextIndex, playlist.length - 1));
    pass = 1;
    showNow(currentItem());
    highlightList();
    saveSettings();
    if (playing && !paused) {
      cmd = "skip";
      cancelSpeech();
      speakCurrent();
    }
    updateButtons();
  }

  function speakOnce(text, lang) {
    speakOnceQueue([{ text: text, lang: lang || "ja" }]);
  }

  function speakWordAndMaybeZh(word) {
    if (!word) return;
    var steps = [{ text: speakText(word.w), lang: "ja" }];
    if (readZh) {
      var zh = speakZhText(word.zh);
      if (zh) steps.push({ text: zh, lang: "zh" });
    }
    speakOnceQueue(steps);
  }

  function speakOnceQueue(steps) {
    steps = (steps || []).filter(function (s) { return s && s.text; });
    if (!steps.length || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") return;
    pickVoice();
    var keepPlaying = playing && !paused;
    if (keepPlaying) {
      cmd = "pause";
      paused = true;
      clearGap();
    }
    try { speechSynthesis.cancel(); } catch (e) {}
    currentUtterance = null;
    var i = 0;
    function next() {
      if (i >= steps.length) {
        if (keepPlaying) resumePlay();
        return;
      }
      var step = steps[i++];
      var u = new SpeechSynthesisUtterance(step.text);
      u.rate = rate;
      applyVoice(u, step.lang || "ja");
      currentUtterance = u;
      u.onend = function () {
        if (currentUtterance !== u) return;
        currentUtterance = null;
        next();
      };
      u.onerror = function () {
        if (currentUtterance !== u) return;
        currentUtterance = null;
        next();
      };
      try { speechSynthesis.speak(u); }
      catch (e) { next(); }
    }
    next();
    updateButtons();
  }

  function togglePlay() {
    if (playing && !paused) { pausePlay(); return; }
    if (playing && paused) { resumePlay(); return; }
    if (!playlist.length || (searchQuery.trim() && playSource.type !== "search")) {
      startVisible(index);
      return;
    }
    beginPlay();
  }

  function levelBadgeHtml(w) {
    var map = cfg.levelBadges || {
      shokyu: { label: "初級", cls: "lv-sk" },
      shochukyu: { label: "初中級", cls: "lv-sc" }
    };
    var html = "";
    (w.levels || []).forEach(function (lv) {
      var meta = map[lv];
      if (meta) html += badgeHtml(meta.label, meta.cls || "");
    });
    return html;
  }

  function posBucketsOf(w) {
    if (w && Array.isArray(w.posb) && w.posb.length) {
      return w.posb.filter(function (x) { return POS_ORDER.indexOf(x) !== -1; });
    }
    var pos = String((w && w.pos) || "");
    var out = [];
    pos.split("／").forEach(function (part) {
      part = part.replace(/（初級）|（初中級）/g, "");
      var b = part === "动词" ? "verb" : part === "形容词" ? "adj" : part === "名词" ? "noun" : "other";
      if (out.indexOf(b) === -1) out.push(b);
    });
    return out.length ? out : ["other"];
  }

  function posActive() {
    return posSel.length > 0 && posSel.length < POS_ORDER.length;
  }

  function wordInPos(w) {
    if (!posActive()) return true;
    var b = posBucketsOf(w);
    for (var i = 0; i < b.length; i++) {
      if (posSel.indexOf(b[i]) !== -1) return true;
    }
    return false;
  }

  function levelFilterEnabled() {
    return cfg.levelFilter !== false;
  }

  function wordInFilter(w) {
    if (!wordInPos(w)) return false;
    if (!levelFilterEnabled()) return true;
    if (filterLevel === "all") return true;
    return (w.levels || []).indexOf(filterLevel) !== -1;
  }

  function wordKey(w) {
    if (!w) return "";
    return String(w.id || w.w || "") + "\t" + String(w.r || "");
  }

  function isDeleted(w) {
    var k = wordKey(w);
    return !!(k && deletedSet[k]);
  }

  // v14: katakana readings were normalized to hiragana, so old deleted keys
  // (id + "\t" + katakana reading) are rewritten to the hiragana reading.
  function kataToHiraKey(k) {
    var tab = k.indexOf("\t");
    if (tab === -1) return k;
    var r = k.slice(tab + 1).replace(/[\u30a1-\u30f6]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0x60);
    });
    return k.slice(0, tab + 1) + r;
  }

  function loadDeleted() {
    deletedSet = {};
    deletedOrder = [];
    var changed = false;
    try {
      var raw = JSON.parse(localStorage.getItem(DELETED_KEY) || "[]");
      if (!Array.isArray(raw)) raw = [];
      raw.forEach(function (k) {
        k = String(k || "");
        var nk = kataToHiraKey(k);
        if (nk !== k) { k = nk; changed = true; }
        if (!k || deletedSet[k]) return;
        deletedSet[k] = true;
        deletedOrder.push(k);
      });
    } catch (e) {
      deletedSet = {};
      deletedOrder = [];
    }
    if (changed) saveDeleted();
  }

  function saveDeleted() {
    try { localStorage.setItem(DELETED_KEY, JSON.stringify(deletedOrder)); } catch (e) {}
  }

  function pruneDeleted() {
    if (!data) return;
    var valid = {};
    (data.groups || []).forEach(function (g) {
      (g.words || []).forEach(function (w) { valid[wordKey(w)] = true; });
    });
    var next = [];
    deletedOrder.forEach(function (k) {
      if (valid[k]) next.push(k);
      else delete deletedSet[k];
    });
    if (next.length !== deletedOrder.length) {
      deletedOrder = next;
      saveDeleted();
    }
  }

  function findSourceItem(key) {
    if (!data || !key) return null;
    for (var i = 0; i < (data.groups || []).length; i++) {
      var g = data.groups[i];
      for (var j = 0; j < (g.words || []).length; j++) {
        if (wordKey(g.words[j]) === key) return { word: g.words[j], group: g.id, orig: j };
      }
    }
    return null;
  }

  function deletedCount() { return deletedOrder.length; }

  function updateDeletedBtn() {
    var btn = el.btnDeleted || $("btn-deleted");
    if (!btn) return;
    var n = deletedCount();
    btn.textContent = "已删除 (" + n + ")";
    btn.classList.toggle("has-items", n > 0);
  }

  function hideToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    toastUndoKey = null;
    if (el.toast) {
      el.toast.hidden = true;
      el.toast.setAttribute("aria-hidden", "true");
    }
  }

  function showToast(msg, undoKey) {
    if (!el.toast) return;
    toastUndoKey = undoKey || null;
    if (el.toastMsg) el.toastMsg.textContent = msg;
    if (el.toastUndo) el.toastUndo.hidden = !toastUndoKey;
    el.toast.hidden = false;
    el.toast.setAttribute("aria-hidden", "false");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4500);
  }

  function dialogOpen() {
    return (el.sheet && !el.sheet.hidden) || (el.deletedSheet && !el.deletedSheet.hidden);
  }

  function syncBackdrop() {
    var open = dialogOpen();
    if (el.backdrop) {
      el.backdrop.hidden = !open;
      el.backdrop.setAttribute("aria-hidden", open ? "false" : "true");
    }
    document.body.style.overflow = open ? "hidden" : "";
  }

  function rebuildGroups() {
    groupsById = {};
    filteredGroups = [];
    if (!data) return;
    (data.groups || []).forEach(function (g) {
      var words = (g.words || []).filter(function (w) {
        return wordInFilter(w) && !isDeleted(w);
      });
      if (!words.length) return;
      var ng = { id: g.id, count: words.length, words: words };
      filteredGroups.push(ng);
      groupsById[g.id] = ng;
    });
  }

  function indexInGroup(gid, key) {
    var g = groupsById[gid];
    if (!g || !key) return 0;
    for (var i = 0; i < g.words.length; i++) {
      if (wordKey(g.words[i]) === key) return i;
    }
    return 0;
  }

  function refreshAfterMutation(changedKey, opts) {
    opts = opts || {};
    var wasPlaying = playing && !paused;
    var keepGroup = viewGroup;
    var focusKey = opts.focusKey || null;
    var nextKey = null;
    if (opts.advance) {
      var i;
      for (i = index + 1; i < playlist.length; i++) {
        var k = wordKey(playlist[i].word);
        if (k && k !== changedKey && !deletedSet[k]) { nextKey = k; break; }
      }
    }
    if (!focusKey && currentItem() && currentItem().word && !isDeleted(currentItem().word)) {
      var curKey = wordKey(currentItem().word);
      if (curKey !== changedKey) focusKey = curKey;
    }
    rebuildGroups();
    updateChrome();
    updateDeletedBtn();
    var targetKey = nextKey || focusKey;
    var gid = groupsById[keepGroup] ? keepGroup : null;
    var start = 0;
    if (targetKey) {
      var found = findSourceItem(targetKey);
      if (found && groupsById[found.group]) {
        gid = found.group;
        start = indexInGroup(gid, targetKey);
      }
    }
    if (!gid) gid = filteredGroups[0] && filteredGroups[0].id;
    if (!gid) {
      if (wasPlaying) stopPlay(false);
      playlist = [];
      index = 0;
      viewGroup = null;
      renderCats();
      renderList();
      showNow(null);
      updateButtons();
      saveSettings();
      return;
    }
    if (wasPlaying && opts.advance) {
      viewGroup = gid;
      playSource = { type: "group", id: gid };
      playlist = buildPlaylist(gid, randomOn);
      index = start;
      pass = 1;
      speakPhase = "ja";
      renderCats();
      renderList();
      showNow(currentItem());
      saveSettings();
      if (!playlist.length) { stopPlay(false); return; }
      cmd = "skip";
      cancelSpeech();
      speakCurrent();
      updateButtons();
    } else {
      if (wasPlaying) stopPlay(false);
      selectGroup(gid, start, false);
    }
  }

  function deleteItem(item) {
    if (!item || !item.word) return false;
    var key = wordKey(item.word);
    if (!key || deletedSet[key]) return false;
    deletedSet[key] = true;
    deletedOrder = deletedOrder.filter(function (k) { return k !== key; });
    deletedOrder.unshift(key);
    saveDeleted();
    closeDetails();
    refreshAfterMutation(key, { advance: true });
    showToast("已删除「" + (item.word.w || "") + "」", key);
    return true;
  }

  function restoreKey(key, silent) {
    if (!key || !deletedSet[key]) return false;
    delete deletedSet[key];
    deletedOrder = deletedOrder.filter(function (k) { return k !== key; });
    saveDeleted();
    refreshAfterMutation(key, { focusKey: key });
    if (el.deletedSheet && !el.deletedSheet.hidden) renderDeletedList();
    if (!silent) {
      var it = findSourceItem(key);
      showToast("已恢复「" + ((it && it.word && it.word.w) || "") + "」", null);
    }
    return true;
  }

  function restoreAll() {
    if (!deletedOrder.length) return;
    deletedSet = {};
    deletedOrder = [];
    saveDeleted();
    closeDetails();
    refreshAfterMutation(null, {});
    if (el.deletedSheet && !el.deletedSheet.hidden) renderDeletedList();
    showToast("已全部恢复", null);
  }

  function undoDelete() {
    var key = toastUndoKey;
    hideToast();
    if (key) restoreKey(key, true);
  }

  function renderDeletedList() {
    if (!el.deletedList) return;
    el.deletedList.innerHTML = "";
    if (el.deletedEmpty) el.deletedEmpty.hidden = deletedOrder.length > 0;
    if (el.deletedRestoreAll) el.deletedRestoreAll.hidden = !deletedOrder.length;
    if (el.deletedCount) el.deletedCount.textContent = String(deletedOrder.length);
    deletedOrder.forEach(function (key) {
      var item = findSourceItem(key);
      if (!item) return;
      var w = item.word;
      var row = document.createElement("div");
      row.className = "del-item";
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.innerHTML = '<div class="main"><span class="w"></span><span class="r"></span><span class="zh"></span></div>'
        + '<button type="button" class="restore">恢复</button>';
      row.querySelector(".w").textContent = w.w || "";
      row.querySelector(".r").textContent = w.r || "";
      row.querySelector(".zh").textContent = w.zh || "";
      row.querySelector(".restore").addEventListener("click", function (ev) {
        ev.stopPropagation();
        restoreKey(key, false);
      });
      row.addEventListener("click", function () { openDetails(item, true); });
      row.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openDetails(item, true);
        }
      });
      el.deletedList.appendChild(row);
    });
  }

  function openDeletedList() {
    hideToast();
    closeDetails();
    if (!el.deletedSheet) return;
    renderDeletedList();
    el.deletedSheet.hidden = false;
    el.deletedSheet.setAttribute("aria-hidden", "false");
    syncBackdrop();
    var closer = el.deletedSheet.querySelector(".sheet-close");
    if (closer) closer.focus();
  }

  function closeDeletedList() {
    if (!el.deletedSheet || el.deletedSheet.hidden) return;
    el.deletedSheet.hidden = true;
    el.deletedSheet.setAttribute("aria-hidden", "true");
    syncBackdrop();
  }

  function filteredTotal() {
    var n = 0;
    filteredGroups.forEach(function (g) { n += g.count; });
    return n;
  }

  function countFor(level, posList) {
    var n = 0;
    if (!data) return 0;
    var savedLevel = filterLevel;
    var savedPos = posSel;
    filterLevel = level;
    posSel = posList;
    (data.groups || []).forEach(function (g) {
      (g.words || []).forEach(function (w) {
        if (wordInFilter(w) && !isDeleted(w)) n++;
      });
    });
    filterLevel = savedLevel;
    posSel = savedPos;
    return n;
  }

  function ensurePosBar() {
    var bar = document.getElementById("pos-filters");
    if (bar && bar.querySelector("button[data-pos]")) return bar;
    var tools = document.querySelector(".header-tools");
    if (!bar && !tools) return null;
    if (!bar) bar = document.createElement("div");
    bar.id = "pos-filters";
    bar.className = "pos-filters";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "词性（可多选）");
    var lab = document.createElement("span");
    lab.className = "pos-label";
    lab.textContent = "词性";
    bar.appendChild(lab);
    var all = document.createElement("button");
    all.type = "button";
    all.setAttribute("data-pos", "all");
    all.textContent = "全部";
    bar.appendChild(all);
    POS_ORDER.forEach(function (id) {
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("data-pos", id);
      b.innerHTML = '<span class="pos-name"></span><span class="pos-n"></span>';
      b.querySelector(".pos-name").textContent = POS_LABELS[id];
      bar.appendChild(b);
    });
    if (tools && bar.parentNode !== tools) tools.appendChild(bar);
    bar.addEventListener("click", function (ev) {
      var btn = ev.target.closest ? ev.target.closest("button[data-pos]") : null;
      if (!btn) return;
      togglePos(btn.getAttribute("data-pos"));
    });
    return bar;
  }

  function updatePosBar() {
    var bar = ensurePosBar();
    if (!bar) return;
    var active = posActive();
    var buttons = bar.querySelectorAll("button[data-pos]");
    for (var i = 0; i < buttons.length; i++) {
      var id = buttons[i].getAttribute("data-pos");
      var on = id === "all" ? !active : (active && posSel.indexOf(id) !== -1);
      buttons[i].classList.toggle("on", on);
      buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
      if (id !== "all") {
        var n = countFor(filterLevel, [id]);
        var span = buttons[i].querySelector(".pos-n");
        if (span) span.textContent = String(n);
        buttons[i].setAttribute("aria-label", POS_LABELS[id] + "，" + n + " 个词");
      }
    }
  }

  function posSummaryText() {
    if (!posActive()) return "";
    return POS_ORDER.filter(function (x) { return posSel.indexOf(x) !== -1; })
      .map(function (x) { return POS_LABELS[x]; }).join("＋");
  }

  function updateChrome() {
    var theme = cfg.theme || "";
    if (theme) document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.setAttribute("data-level", filterLevel === "all" ? (theme || "all") : filterLevel);
    if (levelFilterEnabled()) {
      var buttons = document.querySelectorAll(".level-filters button[data-level]");
      for (var i = 0; i < buttons.length; i++) {
        var on = buttons[i].getAttribute("data-level") === filterLevel;
        buttons[i].classList.toggle("on", on);
        buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    }
    var titles = cfg.titles || {
      all: "できる日本語 初級＋初中級",
      shokyu: "できる日本語 初級",
      shochukyu: "できる日本語 初中級"
    };
    var h1 = document.getElementById("page-title");
    var lead = document.getElementById("lead");
    var titleKey = levelFilterEnabled() ? filterLevel : "all";
    if (h1) h1.textContent = titles[titleKey] || titles.all || "";
    var n = filteredTotal();
    if (lead) {
      var leads = cfg.leads || {
        all: "初級与初中級共 {n} 个单词（同一词、同一读音已合并），按五十音统一复习。也可以只看初級或初中級，或按词性多选（名词／动词／形容词／其他）。点一类的 ▶ 播放会慢慢读完；点单词可看详情。",
        shokyu: "初級 {n} 个单词按五十音分组。点一类的 ▶ 播放，会慢慢把这类词全部读出来；点单词可看详情。",
        shochukyu: "初中級 {n} 个单词（含第7–9课课内短语）按五十音分组。点一类的 ▶ 播放，会慢慢把这类词全部读出来；点单词可看详情。"
      };
      var tpl = leads[titleKey] || leads.all || "";
      var txt = tpl.replace(/\{n\}/g, String(n));
      var ps = posSummaryText();
      if (ps) {
        txt = "当前筛选：" + ps + "，共 " + n + " 个词。再点一次可取消；一个都不选或四个都选＝全部。";
      }
      lead.textContent = txt;
    }
    document.title = (titles[titleKey] || titles.all || "") + (cfg.titleSuffix || "单词朗读｜按五十音");
    updateDeletedBtn();
    updatePosBar();
  }

  function syncUrl() {
    try {
      var url = new URL(location.href);
      if (levelFilterEnabled()) url.searchParams.set("level", filterLevel);
      else url.searchParams.delete("level");
      if (posActive()) {
        url.searchParams.set("pos", POS_ORDER.filter(function (x) { return posSel.indexOf(x) !== -1; }).join(","));
      } else {
        url.searchParams.delete("pos");
      }
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch (e) {}
  }

  function knownFilters() {
    var list = (cfg.filters && cfg.filters.length) ? cfg.filters : [
      { id: "all", label: "全部" },
      { id: "shokyu", label: "初級" },
      { id: "shochukyu", label: "初中級" }
    ];
    return list.map(function (f) { return typeof f === "string" ? f : f.id; });
  }

  function isKnownFilter(lv) {
    if (!lv) return false;
    return knownFilters().indexOf(lv) !== -1;
  }

  function normalizePosList(list) {
    var out = [];
    (list || []).forEach(function (x) {
      x = String(x || "").trim().toLowerCase();
      if (x === "adjective") x = "adj";
      if (x === "others") x = "other";
      if (POS_ORDER.indexOf(x) !== -1 && out.indexOf(x) === -1) out.push(x);
    });
    if (out.length === POS_ORDER.length) return [];
    return POS_ORDER.filter(function (x) { return out.indexOf(x) !== -1; });
  }

  function refilter(keepView) {
    var cur = currentItem();
    if (playing) stopPlay(false);
    rebuildGroups();
    var gid = null;
    var start = 0;
    if (cur) {
      for (var i = 0; i < filteredGroups.length && !gid; i++) {
        var g = filteredGroups[i];
        for (var j = 0; j < g.words.length; j++) {
          var w = g.words[j];
          if (wordKey(w) === wordKey(cur.word)) {
            gid = g.id;
            start = j;
            break;
          }
        }
      }
    }
    if (!gid) {
      gid = groupsById[viewGroup] ? viewGroup : (filteredGroups[0] && filteredGroups[0].id);
      start = 0;
    }
    if (gid) selectGroup(gid, start, false);
    else {
      playlist = [];
      index = 0;
      viewGroup = null;
      renderCats();
      renderList();
      showNow(null);
      updateButtons();
    }
    updateChrome();
    syncUrl();
    saveSettings();
  }

  function setFilter(lv) {
    if (!levelFilterEnabled()) lv = "all";
    if (!isKnownFilter(lv)) lv = "all";
    filterLevel = lv;
    refilter();
  }

  function togglePos(id) {
    if (id === "all") {
      posSel = [];
    } else if (POS_ORDER.indexOf(id) !== -1) {
      var next = posSel.slice();
      var k = next.indexOf(id);
      if (k === -1) next.push(id);
      else next.splice(k, 1);
      posSel = normalizePosList(next);
    }
    refilter();
  }

  function bindLevelButtons() {
    var buttons = document.querySelectorAll(".level-filters button[data-level]");
    for (var i = 0; i < buttons.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          setFilter(btn.getAttribute("data-level"));
        });
      })(buttons[i]);
    }
  }

  function badgeHtml(text, cls) {
    if (!text) return "";
    return '<span class="badge ' + (cls || "") + '">' + esc(text) + "</span>";
  }

  function openDetails(item, fromDeleted) {
    sheetItem = item;
    var w = item.word;
    if (!fromDeleted) closeDeletedList();
    var html = "";
    html += '<div class="sheet-handle"></div>';
    html += '<div class="sheet-top">';
    html += '<div><div class="sheet-word"></div><div class="sheet-reading"></div></div>';
    html += '<button type="button" class="say say-word" data-say="' + esc(speakText(w.w)) + '" aria-label="朗读单词">🔊</button>';
    html += '<button type="button" class="sheet-close" aria-label="关闭">关闭</button>';
    html += "</div>";
    html += '<div class="sheet-zh-row">';
    html += '<div class="sheet-zh"></div>';
    if (speakZhText(w.zh)) {
      html += '<button type="button" class="say say-zh" data-say-zh="' + esc(speakZhText(w.zh)) + '" aria-label="朗读中文意思">🔊中</button>';
    }
    html += "</div>";
    html += '<div class="sheet-row">';
    html += levelBadgeHtml(w);
    html += badgeHtml(w.posd ? w.pos + " · " + w.posd : w.pos, posClass(w.pos));
    if (w.star) html += badgeHtml("⭐", "star");
    if (w.vt) html += badgeHtml(w.vt, "verb");
    if (w.learned) html += badgeHtml("已学：" + w.learned, "book");
    (w.lessons || []).forEach(function (ls) { html += badgeHtml(ls, "book"); });
    html += badgeHtml(w.book === false ? "书里没有" : (w.book ? "课本" : ""), w.book === false ? "extra" : "book");
    if (w.suru) html += badgeHtml("する动词", "verb");
    html += "</div>";
    if (w.origin) {
      html += "<h3>外来语来源</h3><div class=\"note note-origin\"></div>";
    }
    if (w.en) {
      html += "<h3>英语</h3><div class=\"note note-en\"></div>";
    }
    if (w.note) {
      html += "<h3>说明</h3><div class=\"note note-text\"></div>";
    }
    if (w.confuse && w.confuse.length) {
      html += "<h3>近义／易混</h3>";
      w.confuse.forEach(function (j, i) {
        html += '<div class="pair" data-confuse="' + i + '"></div>';
      });
    }
    if (w.jita && w.jita.length) {
      html += "<h3>自他对照</h3>";
      w.jita.forEach(function (j, i) {
        html += '<div class="pair" data-jita="' + i + '"></div>';
      });
    }
    if (w.pairs && w.pairs.length) {
      html += "<h3>对照・反义</h3>";
      w.pairs.forEach(function (j, i) {
        html += '<div class="pair" data-pair="' + i + '"></div>';
      });
    }
    if (w.forms && w.forms.length) {
      html += "<h3>活用</h3><div class=\"sheet-row forms\"></div>";
    }
    if (w.coll && w.coll.length) {
      html += "<h3>搭配</h3>";
      w.coll.forEach(function (c, i) {
        html += '<div class="coll" data-coll="' + i + '"></div>';
      });
    }
    if (w.ex && w.ex.length) {
      html += "<h3>例句</h3>";
      w.ex.forEach(function (c, i) {
        html += '<div class="ex" data-ex="' + i + '"></div>';
      });
    } else {
      html += '<p class="hint">这条在现有词表里没有例句。</p>';
    }
    if (w.also && w.also.length) {
      html += "<h3>另见</h3><div class=\"note also\"></div>";
    }
    html += '<div class="sheet-actions">';
    if (fromDeleted || isDeleted(w)) {
      html += '<button type="button" class="sheet-restore">恢复</button>';
    } else {
      html += '<button type="button" class="sheet-del">删除</button>';
    }
    html += "</div>";

    el.sheet.innerHTML = html;
    el.sheet.querySelector(".sheet-word").textContent = w.w;
    el.sheet.querySelector(".sheet-reading").textContent = w.r;
    var zhText = w.zh || "";
    if (zhText && w.zhtag) zhText += "  ·  " + w.zhtag;
    el.sheet.querySelector(".sheet-zh").textContent = zhText;
    if (w.origin) {
      var oBox = el.sheet.querySelector(".note-origin");
      if (oBox) oBox.textContent = w.origin;
    }
    if (w.en) {
      var enBox = el.sheet.querySelector(".note-en");
      if (enBox) enBox.textContent = w.en;
    }
    if (w.note) el.sheet.querySelector(".note-text").textContent = w.note;
    (w.confuse || []).forEach(function (j, i) {
      var box = el.sheet.querySelector('[data-confuse="' + i + '"]');
      if (!box) return;
      var line = (j.w || "") + (j.r ? "  " + j.r : "") + (j.zh ? "  " + j.zh : "") + (j.status ? "  · " + j.status : "");
      box.innerHTML = "<b></b>" + (j.tip || j.exp ? "<div></div>" : "");
      box.querySelector("b").textContent = line;
      if (j.tip || j.exp) box.querySelector("div:last-child").textContent = j.tip || j.exp;
    });
    (w.jita || []).forEach(function (j, i) {
      var box = el.sheet.querySelector('[data-jita="' + i + '"]');
      var role = j.role ? "（" + j.role + "）" : "";
      var orole = j.orole ? "（" + j.orole + "）" : "";
      var line = (w.w + role) + "  ↔  " + (j.w || "") + orole;
      var extra = [];
      if (j.r) extra.push(j.r);
      if (j.zh) extra.push(j.zh);
      if (j.status) extra.push(j.status);
      box.innerHTML = "<b></b>" + (extra.length ? '<div class="ex-yomi"></div>' : "") + (j.exp ? "<div></div>" : "");
      box.querySelector("b").textContent = line;
      if (extra.length) box.querySelector(".ex-yomi").textContent = extra.join(" · ");
      if (j.exp) box.querySelector("div:last-child").textContent = j.exp;
    });
    (w.pairs || []).forEach(function (j, i) {
      var box = el.sheet.querySelector('[data-pair="' + i + '"]');
      var line = (j.kind ? j.kind + "： " : "") + w.w + "  ↔  " + (j.w || "");
      box.innerHTML = "<b></b>" + ((j.r || j.zh) ? '<div class="ex-yomi"></div>' : "") + (j.exp ? "<div></div>" : "");
      box.querySelector("b").textContent = line;
      if (j.r || j.zh) box.querySelector(".ex-yomi").textContent = [j.r, j.zh].filter(Boolean).join(" · ");
      if (j.exp) box.querySelector("div:last-child").textContent = j.exp;
    });
    if (w.forms && w.forms.length) {
      var frow = el.sheet.querySelector(".forms");
      w.forms.forEach(function (f) {
        var span = document.createElement("span");
        span.className = "badge book";
        span.textContent = f.k + " " + f.w + (f.r && f.r !== f.w ? " " + f.r : "");
        frow.appendChild(span);
      });
    }
    function fillLine(sel, c) {
      var box = el.sheet.querySelector(sel);
      var say = speakable(c.ruby);
      box.innerHTML = '<div class="ex-head"><div class="txt"><div class="ex-jp"></div><div class="ex-yomi"></div>'
        + (c.zh ? '<div class="ex-zh"></div>' : "")
        + (c.tag || c.zhtag ? '<div class="sheet-row tags"></div>' : "")
        + '</div><button type="button" class="say" aria-label="朗读例句">🔊</button></div>';
      box.querySelector(".ex-jp").innerHTML = ruby(c.ruby);
      var ym = yomi(c.ruby);
      var surface = plain(c.ruby);
      box.querySelector(".ex-yomi").textContent = (ym && ym !== surface) ? ym : "";
      if (c.zh) {
        var zhEl = box.querySelector(".ex-zh");
        zhEl.textContent = c.zh + (c.zhtag ? "  ·  " + c.zhtag : "");
      }
      var tags = box.querySelector(".tags");
      if (tags && c.tag) tags.innerHTML = badgeHtml(c.tag, c.tag.indexOf("新") !== -1 ? "nw" : "tb");
      box.querySelector(".say").setAttribute("data-say", say);
    }
    (w.coll || []).forEach(function (c, i) { fillLine('[data-coll="' + i + '"]', c); });
    (w.ex || []).forEach(function (c, i) { fillLine('[data-ex="' + i + '"]', c); });
    if (w.also && w.also.length) {
      el.sheet.querySelector(".also").textContent = w.also.map(function (a) {
        return (a.lesson ? a.lesson + " " : "") + (a.text || "");
      }).join("；");
    }

    var wordBtn = el.sheet.querySelector(".say-word");
    if (wordBtn) {
      wordBtn.addEventListener("click", function (ev) {
        ev.preventDefault();
        speakWordAndMaybeZh(w);
      });
    }
    el.sheet.querySelectorAll(".say[data-say-zh]").forEach(function (btn) {
      btn.addEventListener("click", function () { speakOnce(btn.getAttribute("data-say-zh") || "", "zh"); });
    });
    el.sheet.querySelectorAll(".say[data-say]:not(.say-word)").forEach(function (btn) {
      btn.addEventListener("click", function () { speakOnce(btn.getAttribute("data-say") || "", "ja"); });
    });
    el.sheet.querySelector(".sheet-close").addEventListener("click", closeDetails);
    var delBtn = el.sheet.querySelector(".sheet-del");
    if (delBtn) delBtn.addEventListener("click", function () { deleteItem(item); });
    var restBtn = el.sheet.querySelector(".sheet-restore");
    if (restBtn) restBtn.addEventListener("click", function () {
      restoreKey(wordKey(w), false);
      closeDetails();
    });

    el.sheet.hidden = false;
    el.sheet.setAttribute("aria-hidden", "false");
    syncBackdrop();
    el.sheet.querySelector(".sheet-close").focus();
  }

  function closeDetails() {
    if (!el.sheet || el.sheet.hidden) { sheetItem = null; return; }
    el.sheet.hidden = true;
    el.sheet.setAttribute("aria-hidden", "true");
    sheetItem = null;
    syncBackdrop();
  }

  function bind() {
    el = {
      cats: $("cats"),
      list: $("list"),
      status: $("status"),
      listTitle: $("list-title"),
      listCount: $("list-count"),
      nowWord: $("now-word"),
      nowReading: $("now-reading"),
      nowZh: $("now-zh"),
      nowProgress: $("now-progress"),
      btnPlay: $("btn-play"),
      btnPrev: $("btn-prev"),
      btnNext: $("btn-next"),
      btnStop: $("btn-stop"),
      optSlow: $("opt-slow"),
      optNormal: $("opt-normal"),
      optTwice: $("opt-twice"),
      optZh: $("opt-zh"),
      optLoop: $("opt-loop"),
      optRandom: $("opt-random"),
      optRestart: $("opt-restart"),
      search: $("search"),
      sheet: $("sheet"),
      backdrop: $("backdrop"),
      btnDeleted: $("btn-deleted"),
      deletedSheet: $("deleted-sheet"),
      deletedList: $("deleted-list"),
      deletedEmpty: $("deleted-empty"),
      deletedRestoreAll: $("deleted-restore-all"),
      deletedCount: $("deleted-count"),
      toast: $("toast"),
      toastMsg: $("toast-msg"),
      toastUndo: $("toast-undo")
    };

    el.btnPlay.addEventListener("click", togglePlay);
    el.btnStop.addEventListener("click", function () { stopPlay(false); });
    el.btnPrev.addEventListener("click", function () { skipTo(index - 1); });
    el.btnNext.addEventListener("click", function () { skipTo(index + 1); });
    el.optSlow.addEventListener("click", function () { rate = 0.7; saveSettings(); updateButtons(); });
    el.optNormal.addEventListener("click", function () { rate = 1; saveSettings(); updateButtons(); });
    el.optTwice.addEventListener("click", function () { twice = !twice; saveSettings(); updateButtons(); });
    if (el.optZh) {
      el.optZh.addEventListener("click", function () { readZh = !readZh; saveSettings(); updateButtons(); });
    }
    el.optLoop.addEventListener("click", function () { loopOn = !loopOn; saveSettings(); updateButtons(); });
    el.optRandom.addEventListener("click", function () {
      randomOn = !randomOn;
      var cur = currentItem();
      if (playSource.type === "group" && playSource.id) {
        playlist = buildPlaylist(playSource.id, randomOn);
      } else if (playSource.type === "search") {
        playlist = randomOn ? shuffle(visibleWords().slice()) : visibleWords().slice();
      }
      if (cur) {
        var found = -1;
        for (var i = 0; i < playlist.length; i++) {
          if (playlist[i].group === cur.group && playlist[i].orig === cur.orig) { found = i; break; }
        }
        index = found >= 0 ? found : 0;
      } else index = 0;
      showNow(currentItem());
      highlightList();
      saveSettings();
      updateButtons();
    });
    el.optRestart.addEventListener("click", function () {
      index = 0;
      pass = 1;
      showNow(currentItem());
      highlightList();
      saveSettings();
      if (playing && !paused) {
        cmd = "skip";
        cancelSpeech();
        speakCurrent();
      }
      updateButtons();
    });

    var searchTimer = null;
    el.search.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        searchQuery = el.search.value || "";
        renderCats();
        renderList();
      }, 120);
    });

    el.backdrop.addEventListener("click", function () {
      closeDetails();
      closeDeletedList();
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      if (el.sheet && !el.sheet.hidden) closeDetails();
      else if (el.deletedSheet && !el.deletedSheet.hidden) closeDeletedList();
    });
    if (el.btnDeleted) el.btnDeleted.addEventListener("click", openDeletedList);
    if (el.deletedRestoreAll) el.deletedRestoreAll.addEventListener("click", restoreAll);
    if (el.deletedSheet) {
      var delClose = el.deletedSheet.querySelector(".sheet-close");
      if (delClose) delClose.addEventListener("click", closeDeletedList);
    }
    if (el.toastUndo) el.toastUndo.addEventListener("click", undoDelete);

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && playing && !paused) {
        requestWake();
        try { if (window.speechSynthesis) speechSynthesis.resume(); } catch (e) {}
      }
    });
    bindLevelButtons();
  }

  window.__dekiruPlayer = {
    getState: function () {
      var item = currentItem();
      return {
        playing: playing,
        paused: paused,
        index: index,
        group: playSource.id,
        source: playSource.type,
        rate: rate,
        twice: twice,
        readZh: readZh,
        loop: loopOn,
        random: randomOn,
        total: playlist.length,
        word: item ? item.word.w : null,
        reading: item ? item.word.r : null,
        speakText: item ? speakText(item.word.w) : null,
        speakZh: item ? speakZhText(item.word.zh) : "",
        gap: GAP_MS,
        sheetOpen: !!(el.sheet && !el.sheet.hidden),
        sheetWord: sheetItem ? sheetItem.word.w : null,
        filter: filterLevel,
        pos: posSel.slice(),
        posActive: posActive(),
        filteredTotal: filteredTotal(),
        deletedCount: deletedCount()
      };
    },
    wordKey: wordKey,
    deleteCurrent: function () {
      var item = sheetItem || currentItem();
      return deleteItem(item);
    },
    deleteKey: function (key) {
      var item = findSourceItem(key);
      return item ? deleteItem(item) : false;
    },
    restoreKey: function (key) { return restoreKey(key, true); },
    restoreAll: restoreAll,
    openDeletedList: openDeletedList,
    closeDeletedList: closeDeletedList,
    getDeleted: function () { return deletedOrder.slice(); },
    setFilter: setFilter,
    setGap: function (ms) {
      GAP_MS = Number(ms) || 0;
      REPEAT_GAP_MS = Math.min(REPEAT_GAP_MS, GAP_MS);
      PAIR_GAP_MS = Math.min(PAIR_GAP_MS, GAP_MS);
    },
    setReadZh: function (on) { readZh = !!on; saveSettings(); updateButtons(); },
    setTwice: function (on) { twice = !!on; saveSettings(); updateButtons(); },
    speakZhText: speakZhText,
    playGroup: function (id, start) { startGroup(id, start || 0); },
    next: function () { skipTo(index + 1); },
    prev: function () { skipTo(index - 1); },
    stop: function () { stopPlay(false); },
    pause: function () { pausePlay(); },
    resume: function () { resumePlay(); },
    openFirstDetails: function () {
      var items = visibleWords();
      if (items[0]) openDetails(items[0]);
    },
    closeDetails: closeDetails,
    speakText: speakText
  };

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(new URL(cfg.swUrl || "../sw.js", location.href)).catch(function () {});
  }

  document.addEventListener("DOMContentLoaded", function () {
    bind();
    fetch(cfg.dataUrl || "words.json")
      .then(function (res) {
        if (!res.ok) throw new Error("load failed");
        return res.json();
      })
      .then(function (json) {
        data = json;
        loadDeleted();
        pruneDeleted();
        var s = loadSettings();
        if (typeof s.rate === "number") rate = s.rate >= 0.95 ? 1 : 0.7;
        if (s.twice) twice = true;
        if (s.loop) loopOn = true;
        if (s.random) randomOn = true;
        if (s.readZh === true) readZh = true;
        if (s.readZh === false) readZh = false;
        var sharedZh = loadSharedReadZh();
        if (sharedZh !== null) readZh = sharedZh;
        var q = "";
        var qp = null;
        try {
          var sp = new URLSearchParams(location.search);
          q = sp.get("level") || "";
          if (sp.has("pos")) qp = sp.get("pos") || "";
        } catch (e) {}
        if (!levelFilterEnabled()) {
          // N2 page: the old ?level=verb/adj/noun was a single POS filter.
          filterLevel = "all";
          if (qp === null && ["verb", "adj", "noun", "other"].indexOf(q) !== -1) qp = q;
        } else if (isKnownFilter(q)) filterLevel = q;
        else if (isKnownFilter(s.filter)) filterLevel = s.filter;
        else filterLevel = "all";
        if (qp !== null) posSel = normalizePosList(qp.split(","));
        else if (Array.isArray(s.pos)) posSel = normalizePosList(s.pos);
        else posSel = [];
        rebuildGroups();
        updateChrome();
        var gid = s.group && groupsById[s.group] ? s.group : (filteredGroups[0] && filteredGroups[0].id);
        var start = typeof s.index === "number" ? s.index : 0;
        if (gid && start >= (groupsById[gid] && groupsById[gid].count || 0)) start = 0;
        el.status.hidden = true;
        if (gid) selectGroup(gid, start, false);
        syncUrl();
        waitForVoices();
      })
      .catch(function () {
        el.status.hidden = false;
        el.status.textContent = "词表载入失败。请检查网络后刷新。";
      });
  });
})();

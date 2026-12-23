(function () {
  "use strict";

  var DATA = null;
  var LINE_MAP = {};
  var SCENE_MAP = {};

  var state = {
    tab: "script", // script | verbs | words | grammar
    scene: 1,
    search: "",
    starOnly: false,
    unmasteredOnly: false,
    maskMode: "all", // all | hide-jp | hide-zh | hide-yomi
    expandAll: false,
    rate: parseFloat(localStorage.getItem("sa_rate") || "0.85"),
    repeat: localStorage.getItem("sa_read_repeat") === "1",
    readZh: localStorage.getItem("sa_read_zh") === "1",
    mastered: loadMastered(),
    revealed: {},
    expanded: {},
    bankExpanded: {},
    playingId: null,
    loopId: null,
    seqPlaying: false,
  };

  function loadMastered() {
    try {
      var arr = JSON.parse(localStorage.getItem("sa_mastered_v1") || "[]");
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

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function spkClass(sp) {
    if (sp === "千" || sp === "千尋") return "chihiro";
    if (sp === "ハク様" || sp === "ハク" || sp === "白竜") return "haku";
    if (sp === "湯婆婆" || sp === "銭婆") return "yubaba";
    if (sp === "リン") return "lin";
    return "";
  }

  // ---- Speech Synthesis (always feeds normal kanji-kana to ja-JP!) ----
  var speakToken = 0;
  function stopSpeech() {
    speakToken++;
    state.playingId = null;
    state.loopId = null;
    state.seqPlaying = false;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {}
    updatePlayUI();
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
    if (token !== speakToken) return;
    if (!("speechSynthesis" in window) || !text) {
      if (onDone) setTimeout(onDone, 120);
      return;
    }
    var u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate;
    var v = pickVoice(lang.slice(0, 2).toLowerCase());
    if (v) u.voice = v;
    u.onend = function () { if (token === speakToken && onDone) onDone(); };
    u.onerror = function () { if (token === speakToken && onDone) onDone(); };
    window.speechSynthesis.speak(u);
  }

  function playPair(jpText, zhText, token, onDone) {
    var rounds = state.repeat ? 2 : 1;
    var r = 0;
    function step() {
      if (token !== speakToken) return;
      if (r >= rounds) { if (onDone) onDone(); return; }
      r++;
      speakOnce(jpText, "ja-JP", state.rate, token, function () {
        if (token !== speakToken) return;
        if (state.readZh && zhText) {
          setTimeout(function () {
            speakOnce(zhText, "zh-CN", Math.min(1.05, state.rate + 0.1), token, function () {
              setTimeout(step, 260);
            });
          }, 180);
        } else {
          setTimeout(step, 260);
        }
      });
    }
    step();
  }

  function playLine(lid, loop) {
    var line = LINE_MAP[lid];
    if (!line) return;
    if (loop && state.loopId === lid) {
      stopSpeech();
      return;
    }
    stopSpeech();
    var token = speakToken;
    state.playingId = lid;
    state.loopId = loop ? lid : null;
    updatePlayUI();
    function run() {
      if (token !== speakToken) return;
      playPair(line.jp, line.zh, token, function () {
        if (token !== speakToken) return;
        if (state.loopId === lid) {
          setTimeout(run, 500);
        } else {
          state.playingId = null;
          updatePlayUI();
        }
      });
    }
    run();
  }

  function playTextRaw(jpText, zhText) {
    stopSpeech();
    var token = speakToken;
    playPair(jpText, zhText, token, function () {});
  }

  function playSceneSequential() {
    if (state.seqPlaying) {
      stopSpeech();
      return;
    }
    var list = getVisibleLines();
    if (!list.length) return;
    stopSpeech();
    var token = speakToken;
    state.seqPlaying = true;
    var idx = 0;
    function next() {
      if (token !== speakToken) return;
      if (idx >= list.length) {
        stopSpeech();
        return;
      }
      var line = list[idx++];
      state.playingId = line.id;
      updatePlayUI();
      var el = document.getElementById("line-" + line.id);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      playPair(line.jp, line.zh, token, function () {
        setTimeout(next, 420);
      });
    }
    next();
  }

  function updatePlayUI() {
    var seqBtn = document.getElementById("btn-seq");
    if (seqBtn) {
      seqBtn.textContent = state.seqPlaying ? "⏹ 停止连播" : "▶ 连播本幕";
      seqBtn.className = "btn " + (state.seqPlaying ? "danger" : "primary");
    }
    var cards = document.querySelectorAll(".line-card");
    for (var i = 0; i < cards.length; i++) {
      var id = parseInt(cards[i].getAttribute("data-id"), 10);
      cards[i].classList.toggle("playing", id === state.playingId);
      var lbtn = cards[i].querySelector(".loop-btn");
      if (lbtn) lbtn.classList.toggle("on", id === state.loopId);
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
      var scLines = state.scene === 0 ? DATA.lines : DATA.lines.filter(function (x) { return x.scene === state.scene; });
      var scM = scLines.filter(function (x) { return state.mastered[x.id]; }).length;
      var pct = scLines.length ? Math.round((scM / scLines.length) * 100) : 0;

      el.innerHTML =
        '<div class="row">' +
          '<button type="button" class="btn" id="btn-prev"' + (state.scene <= 1 ? " disabled" : "") + '>◀ 上一幕</button>' +
          '<select class="scene-select" id="scene-select" aria-label="选择幕次">' + opts + '</select>' +
          '<button type="button" class="btn" id="btn-next"' + (state.scene === 0 || state.scene >= DATA.scenes.length ? " disabled" : "") + '>下一幕 ▶</button>' +
        '</div>' +
        '<div class="row">' +
          '<button type="button" class="btn ' + (state.seqPlaying ? "danger" : "primary") + '" id="btn-seq">' + (state.seqPlaying ? "⏹ 停止连播" : "▶ 连播本幕") + '</button>' +
          '<div class="chip-group"><span class="chip-lbl">语速</span>' +
            [0.7, 0.85, 1.0].map(function (r) {
              return '<button type="button" class="btn' + (Math.abs(state.rate - r) < 0.01 ? " active" : "") + '" data-rate="' + r + '">' + r + 'x</button>';
            }).join("") +
          '</div>' +
          '<button type="button" class="btn' + (state.repeat ? " active" : "") + '" id="btn-repeat">🔁 读两遍</button>' +
          '<button type="button" class="btn' + (state.readZh ? " active" : "") + '" id="btn-readzh">🇨🇳 读中文</button>' +
        '</div>' +
        '<div class="row">' +
          '<div class="chip-group"><span class="chip-lbl">背诵遮挡</span>' +
            [
              ["all", "全部显示"],
              ["hide-jp", "隐藏日文"],
              ["hide-zh", "隐藏中文"],
              ["hide-yomi", "隐藏假名"],
            ].map(function (m) {
              return '<button type="button" class="btn' + (state.maskMode === m[0] ? " active" : "") + '" data-mask="' + m[0] + '">' + m[1] + '</button>';
            }).join("") +
          '</div>' +
        '</div>' +
        '<div class="row">' +
          '<input type="search" class="search-input" id="search-input" placeholder="搜全片台词（日文 / 假名 / 中文 / 角色）..." value="' + esc(state.search) + '">' +
          '<button type="button" class="btn' + (state.starOnly ? " star-on" : "") + '" id="btn-star">⭐ 重点句 (' + DATA.meta.star_count + ')</button>' +
          '<button type="button" class="btn' + (state.unmasteredOnly ? " active" : "") + '" id="btn-unmastered">只看未背</button>' +
          '<button type="button" class="btn" id="btn-expand-all">' + (state.expandAll ? "收起全部解析" : "展开全部解析") + '</button>' +
        '</div>' +
        '<div class="prog-wrap">' +
          '<span>当前进度：已背 <strong>' + scM + ' / ' + scLines.length + '</strong> 句（' + pct + '%）</span>' +
          '<span>全片总计：<strong>' + totalM + ' / ' + DATA.meta.line_count + '</strong> 句</span>' +
          '<div class="prog-bar"><div class="prog-fill" style="width:' + pct + '%"></div></div>' +
        '</div>';
    } else {
      el.innerHTML =
        '<div class="row">' +
          '<input type="search" class="search-input" id="search-input" placeholder="搜索日文 / 假名 / 中文释义..." value="' + esc(state.search) + '">' +
          '<button type="button" class="btn' + (state.starOnly ? " star-on" : "") + '" id="btn-star">⭐ 只看重点</button>' +
          '<button type="button" class="btn' + (state.readZh ? " active" : "") + '" id="btn-readzh">🇨🇳 读中文</button>' +
          '<button type="button" class="btn" id="btn-expand-all">' + (state.expandAll ? "全部收起" : "全部展开") + '</button>' +
        '</div>';
    }
  }

  function renderInlineNotes(line) {
    var parts = [];
    for (var i = 0; i < line.v.length; i++) {
      var v = DATA.verbs[line.v[i]];
      parts.push(
        '<div class="mini-item">' +
          '<div class="mini-head"><span class="mini-w">' + esc(v.w) + '</span><span class="mini-yomi">' + esc(v.yomi) + '</span><span class="mini-pos">' + esc(v.pos) + '</span></div>' +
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
          '<div class="mini-head"><span class="mini-w">' + esc(w.w) + (w.en ? ' (' + esc(w.en) + ')' : '') + '</span><span class="mini-yomi">' + esc(w.yomi) + '</span><span class="mini-pos">' + esc(w.pos) + '</span></div>' +
          '<div class="mini-zh">' + esc(w.zh) + '</div>' +
          (w.confuse ? '<div class="mini-warn">💡 ' + esc(w.confuse) + '</div>' : '') +
        '</div>'
      );
    }
    for (var k = 0; k < line.g.length; k++) {
      var g = DATA.grammar[line.g[k]];
      parts.push(
        '<div class="mini-item gram">' +
          '<div class="mini-head"><span class="mini-w">' + esc(g.p) + '</span><span class="mini-pos">' + esc(g.level) + '</span></div>' +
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

    if (!state.search.trim() && state.scene > 0 && SCENE_MAP[state.scene]) {
      var sc = SCENE_MAP[state.scene];
      html += '<div class="scene-banner"><h2>第' + sc.id + '幕：' + esc(sc.title) + '</h2><p>' + esc(sc.desc) + ' · 显示 ' + list.length + ' / ' + sc.count + ' 句</p></div>';
    } else {
      html += '<div class="scene-banner"><h2>' + (state.search.trim() ? '搜索结果' : '全片台词') + '</h2><p>共匹配 ' + list.length + ' 句</p></div>';
    }

    if (!list.length) {
      content.innerHTML = html + '<div class="empty">没有符合当前筛选条件的台词，可以清空搜索框或切换幕次。</div>';
      return;
    }

    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      var isM = !!state.mastered[l.id];
      var isRev = !!state.revealed[l.id];
      var isExp = state.expandAll || !!state.expanded[l.id];
      var hasNotes = l.v.length + l.w.length + l.g.length > 0;

      var hideJp = state.maskMode === "hide-jp" && !isRev;
      var hideZh = state.maskMode === "hide-zh" && !isRev;
      var hideYomi = (state.maskMode === "hide-yomi" || state.maskMode === "hide-jp") && !isRev;

      var noteCounts = [];
      if (l.v.length) noteCounts.push("动词 " + l.v.length);
      if (l.w.length) noteCounts.push("单词 " + l.w.length);
      if (l.g.length) noteCounts.push("语法 " + l.g.length);

      html +=
        '<article class="line-card' + (isM ? " mastered" : "") + (l.id === state.playingId ? " playing" : "") + '" id="line-' + l.id + '" data-id="' + l.id + '">' +
          '<div class="line-head">' +
            '<div class="line-meta">' +
              '<span class="lid">#' + l.id + (state.search.trim() || state.scene === 0 ? ' · 第' + l.scene + '幕' : '') + '</span>' +
              '<span class="spk ' + spkClass(l.speaker) + '">' + esc(l.speaker) + '</span>' +
              (l.star ? '<span class="star-tag">⭐</span>' : '') +
            '</div>' +
            '<div class="line-actions">' +
              '<button type="button" class="icon-btn speak-btn" data-id="' + l.id + '" title="朗读此句">🔊</button>' +
              '<button type="button" class="icon-btn loop-btn' + (l.id === state.loopId ? " on" : "") + '" data-id="' + l.id + '" title="单句循环跟读">🔁</button>' +
              '<button type="button" class="icon-btn check-btn' + (isM ? " on" : "") + '" data-id="' + l.id + '" title="标记已背诵">' + (isM ? "✓ 已背" : "○ 打卡") + '</button>' +
            '</div>' +
          '</div>' +
          (hideJp
            ? '<div class="masked" data-reveal="' + l.id + '">🙈 点击揭晓日文台词与假名</div>'
            : '<div class="jp-txt">' + esc(l.jp) + '</div>' +
              (hideYomi
                ? '<div class="masked" data-reveal="' + l.id + '">👀 点击显示假名读音</div>'
                : '<div class="yomi-txt">' + esc(l.yomi) + '</div>')) +
          (hideZh
            ? '<div class="masked" data-reveal="' + l.id + '">🙈 点击揭晓中文翻译</div>'
            : '<div class="zh-txt">' + esc(l.zh) + '</div>') +
          (hasNotes
            ? '<button type="button" class="note-toggle" data-exp="' + l.id + '"><span>📚 ' + (isExp ? "收起" : "展开") + '词汇与语法解析（' + noteCounts.join(" · ") + '）</span><span>' + (isExp ? "▲" : "▼") + '</span></button>' +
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
            '<span>第' + l.scene + '幕「' + esc(sc ? sc.title : "") + '」· ' + esc(l.speaker) + '（#' + l.id + '）</span>' +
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
      var hay = ((item.w || item.p) + " " + item.yomi + " " + item.zh + " " + (item.en || "") + " " + (item.conn || "")).toLowerCase();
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
        '<div class="bank-card">' +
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

  function renderAll() {
    renderTabs();
    renderControls();
    if (state.tab === "script") renderScriptTab();
    else renderBankTab(state.tab);
  }

  function bindEvents() {
    document.getElementById("tabs").addEventListener("click", function (e) {
      var btn = e.target.closest(".tab");
      if (!btn) return;
      stopSpeech();
      state.tab = btn.getAttribute("data-tab");
      state.search = "";
      renderAll();
    });

    document.getElementById("controls").addEventListener("click", function (e) {
      var t = e.target.closest("button");
      if (!t) return;
      if (t.id === "btn-prev" && state.scene > 1) {
        stopSpeech(); state.scene--; renderAll();
      } else if (t.id === "btn-next" && state.scene > 0 && state.scene < DATA.scenes.length) {
        stopSpeech(); state.scene++; renderAll();
      } else if (t.id === "btn-seq") {
        playSceneSequential();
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
      } else if (t.id === "btn-expand-all") {
        state.expandAll = !state.expandAll;
        renderAll();
      } else if (t.hasAttribute("data-rate")) {
        state.rate = parseFloat(t.getAttribute("data-rate"));
        localStorage.setItem("sa_rate", String(state.rate));
        renderControls();
      } else if (t.hasAttribute("data-mask")) {
        state.maskMode = t.getAttribute("data-mask");
        state.revealed = {};
        renderAll();
      }
    });

    document.getElementById("controls").addEventListener("change", function (e) {
      if (e.target && e.target.id === "scene-select") {
        stopSpeech();
        state.scene = parseInt(e.target.value, 10);
        renderAll();
      }
    });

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
      var rev = e.target.closest("[data-reveal]");
      if (rev) {
        var rlid = parseInt(rev.getAttribute("data-reveal"), 10);
        state.revealed[rlid] = true;
        renderScriptTab();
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

  fetch("data.json?v=19")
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
    })
    .catch(function (err) {
      document.getElementById("content").innerHTML =
        '<div class="empty">加载台词数据失败：' + esc(err.message) + '</div>';
    });
})();

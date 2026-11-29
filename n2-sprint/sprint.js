(function () {
  "use strict";
  var STORAGE = "n2_sprint_v1";
  var RB = /\{([^{}|]+)\|([^{}|]+)\}/g;
  var data = null;
  var state = { day: 1, checked: {}, starOnly: false };
  var jaVoice = null;
  var currentUtterance = null;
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
  function loadState() {
    try {
      var s = JSON.parse(localStorage.getItem(STORAGE) || "{}") || {};
      if (s.day >= 1 && s.day <= 7) state.day = s.day;
      if (s.checked && typeof s.checked === "object") state.checked = s.checked;
      if (s.starOnly) state.starOnly = true;
    } catch (e) {}
  }
  function saveState() {
    try { localStorage.setItem(STORAGE, JSON.stringify(state)); } catch (e) {}
  }
  function pickVoice() {
    if (!window.speechSynthesis) return;
    var voices = speechSynthesis.getVoices() || [];
    jaVoice = voices.filter(function (v) { return v.lang === "ja-JP"; })[0]
      || voices.filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf("ja") === 0; })[0]
      || null;
  }
  function speak(text) {
    if (!text || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") return;
    pickVoice();
    try { speechSynthesis.cancel(); } catch (e) {}
    var u = new SpeechSynthesisUtterance(text);
    u.lang = "ja-JP";
    u.rate = 0.85;
    if (jaVoice) u.voice = jaVoice;
    currentUtterance = u;
    try { speechSynthesis.speak(u); } catch (e) {}
  }
  function checkableItems(day) {
    var out = [];
    (day.groups || []).forEach(function (g) {
      (g.items || []).forEach(function (it) {
        if (it.kind === "tip") return;
        out.push(it);
      });
    });
    return out;
  }
  function visibleItems(day) {
    var items = checkableItems(day);
    if (!state.starOnly) return items;
    return items.filter(function (it) { return it.star; });
  }
  function dayById(id) {
    return (data.days || []).filter(function (d) { return d.id === id; })[0];
  }
  function renderNav() {
    el.nav.innerHTML = "";
    (data.days || []).forEach(function (d) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = "第" + d.id + "天";
      b.setAttribute("aria-pressed", d.id === state.day ? "true" : "false");
      if (d.id === state.day) b.className = "on";
      var vis = visibleItems(d);
      var done = vis.filter(function (it) { return state.checked[it.id]; }).length;
      if (vis.length) b.textContent += " " + done + "/" + vis.length;
      b.addEventListener("click", function () { showDay(d.id); });
      el.nav.appendChild(b);
    });
  }
  function updateProgress(day) {
    var vis = visibleItems(day);
    var done = vis.filter(function (it) { return state.checked[it.id]; }).length;
    var total = vis.length;
    var pct = total ? Math.round(done * 100 / total) : 0;
    el.progText.textContent = total ? ("本日进度 " + done + " / " + total + "（" + pct + "%）") : "本日以自测和考试说明为主";
    el.bar.style.width = pct + "%";
  }
  function exampleHtml(ex) {
    if (!ex) return "";
    var say = ex.say || "";
    var html = '<div class="ex"><div class="ex-top"><div class="txt">';
    html += '<div class="ex-jp">' + ruby(ex.jp || "") + "</div>";
    if (ex.yomi) html += '<div class="ex-yomi"></div>';
    if (ex.zh) html += '<div class="ex-zh"></div>';
    if (ex.tag) html += '<div class="ex-tag"></div>';
    if (ex.kata && ex.kata.length) html += '<div class="kata"></div>';
    html += "</div>";
    if (say) html += '<button type="button" class="say" data-say="' + esc(say) + '" aria-label="朗读例句">🔊</button>';
    html += "</div></div>";
    return html;
  }
  function fillExample(box, ex) {
    var y = box.querySelector(".ex-yomi");
    if (y) y.textContent = ex.yomi || "";
    var z = box.querySelector(".ex-zh");
    if (z) z.textContent = ex.zh || "";
    var t = box.querySelector(".ex-tag");
    if (t) t.textContent = ex.tag || "";
    var k = box.querySelector(".kata");
    if (k && ex.kata) {
      k.textContent = "外来语：" + ex.kata.map(function (p) { return p[0] + " ← " + p[1]; }).join(" · ");
    }
  }
  function itemHtml(it) {
    var cls = "item" + (state.checked[it.id] ? " done" : "") + (it.kind === "tip" || it.kind === "word" && false ? "" : "");
    if (it.kind === "tip") cls += " wide";
    if (it.feature || it.id === "low-teshimaeba") cls += " feature";
    var html = '<article class="' + cls + '" data-id="' + esc(it.id) + '">';
    html += '<div class="item-top">';
    if (it.kind !== "tip") {
      html += '<input type="checkbox" id="' + esc(it.id) + '"' + (state.checked[it.id] ? " checked" : "") + ' aria-label="已复习">';
    }
    html += '<div class="body"><div class="pattern">' + ruby(it.pattern || "") + "</div>";
    html += '<div class="badges">';
    if (it.star) html += '<span class="badge star">⭐ 多份列表</span>';
    if (it.badge) html += '<span class="badge sub"></span>';
    if (it.kind && it.kind !== "grammar") html += '<span class="badge kind"></span>';
    html += "</div>";
    if (it.conn) html += '<div class="conn"></div>';
    if (it.zh) html += '<div class="zh"></div>';
    if (it.note) html += '<div class="note"></div>';
    if (it.mnemo) html += '<div class="mnemo"></div>';
    if (it.confuse) html += '<div class="confuse"></div>';
    (it.ex || []).forEach(function (_, i) { html += '<div data-ex="' + i + '"></div>'; });
    if (it.href) {
      var label = it.href.indexOf("http") === 0 ? "查看出处" : "查看本站原页";
      html += '<a class="more" href="' + esc(it.href) + '"' + (it.href.indexOf("http") === 0 ? ' target="_blank" rel="noopener"' : "") + ">" + label + " →</a>";
    }
    html += "</div></div></article>";
    return html;
  }
  function fillItem(node, it) {
    var badgeSub = node.querySelector(".badge.sub");
    if (badgeSub) badgeSub.textContent = it.badge;
    var badgeKind = node.querySelector(".badge.kind");
    if (badgeKind) {
      var map = { connective: "接续词", adverb: "副词", word: "词语", tip: "说明", grammar: "语法" };
      badgeKind.textContent = map[it.kind] || it.kind;
    }
    function set(sel, val) {
      var n = node.querySelector(sel);
      if (n) n.textContent = val || "";
    }
    set(".conn", it.conn ? ((it.kind === "tip") ? it.conn : "接続：" + it.conn) : "");
    set(".zh", it.zh);
    set(".note", it.note);
    set(".mnemo", it.mnemo ? "记忆：" + it.mnemo : "");
    set(".confuse", it.confuse ? "辨析：" + it.confuse : "");
    (it.ex || []).forEach(function (ex, i) {
      var slot = node.querySelector('[data-ex="' + i + '"]');
      if (!slot) return;
      slot.innerHTML = exampleHtml(ex);
      fillExample(slot, ex);
    });
    var box = node.querySelector("input[type=checkbox]");
    if (box) {
      box.addEventListener("change", function () {
        if (box.checked) state.checked[it.id] = true;
        else delete state.checked[it.id];
        node.classList.toggle("done", box.checked);
        saveState();
        renderNav();
        updateProgress(dayById(state.day));
      });
    }
  }
  function renderQuiz(day) {
    var quiz = day.quiz || [];
    if (!quiz.length) { el.quiz.hidden = true; return; }
    el.quiz.hidden = false;
    el.quiz.innerHTML = "<h3>本日小测（先想再翻）</h3>";
    quiz.forEach(function (q, i) {
      var div = document.createElement("div");
      div.className = "quiz-item";
      div.innerHTML = '<p class="q"></p><button type="button" class="reveal">显示答案</button><p class="a" hidden></p>';
      div.querySelector(".q").textContent = (i + 1) + ". " + q.q;
      div.querySelector(".a").textContent = q.a;
      var btn = div.querySelector(".reveal");
      var ans = div.querySelector(".a");
      btn.addEventListener("click", function () {
        var show = ans.hidden;
        ans.hidden = !show;
        btn.textContent = show ? "隐藏答案" : "显示答案";
      });
      el.quiz.appendChild(div);
    });
  }
  function showDay(id) {
    var day = dayById(id) || data.days[0];
    state.day = day.id;
    saveState();
    try { history.replaceState(null, "", "#day-" + day.id); } catch (e) {}
    renderNav();
    updateProgress(day);
    el.star.checked = state.starOnly;
    var visCount = visibleItems(day).length;
    var allCheck = checkableItems(day).length;
    var starNote = "";
    if (state.starOnly && allCheck && !visCount) {
      starNote = "今天没有带 ⭐ 的条目（例如第6天是基础补漏，第7天是考试说明）。关闭「只看⭐」即可看到全部。";
    }
    el.head.innerHTML = "";
    var h2 = document.createElement("h2");
    h2.textContent = "第" + day.id + "天  " + day.theme;
    el.head.appendChild(h2);
    if (day.goal) {
      var g = document.createElement("p");
      g.className = "goal";
      g.textContent = day.goal;
      el.head.appendChild(g);
    }
    if (day.palace) {
      var p = document.createElement("p");
      p.className = "palace";
      p.textContent = "记忆宫殿：" + day.palace;
      el.head.appendChild(p);
    }
    if (starNote) {
      var n = document.createElement("p");
      n.className = "goal";
      n.textContent = starNote;
      el.head.appendChild(n);
    }
    el.groups.innerHTML = "";
    (day.groups || []).forEach(function (g) {
      var items = (g.items || []).filter(function (it) {
        if (it.kind === "tip") return true;
        if (state.starOnly) return !!it.star;
        return true;
      });
      if (!items.length) return;
      var sec = document.createElement("section");
      sec.className = "group" + (items[0] && items[0].kind === "tip" ? " tips" : "");
      var h3 = document.createElement("h3");
      h3.textContent = g.title || "";
      sec.appendChild(h3);
      if (g.intro) {
        var intro = document.createElement("p");
        intro.className = "group-intro";
        intro.textContent = g.intro;
        sec.appendChild(intro);
      }
      var grid = document.createElement("div");
      grid.className = "cards";
      items.forEach(function (it) {
        var wrap = document.createElement("div");
        wrap.innerHTML = itemHtml(it);
        var node = wrap.firstChild;
        if (it.kind === "tip") node.classList.add("wide");
        fillItem(node, it);
        grid.appendChild(node);
      });
      sec.appendChild(grid);
      el.groups.appendChild(sec);
    });
    renderQuiz(day);
    el.groups.querySelectorAll(".say").forEach(function (btn) {
      btn.addEventListener("click", function () { speak(btn.getAttribute("data-say") || ""); });
    });
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  window.__n2Sprint = {
    showDay: showDay,
    getState: function () { return { day: state.day, checked: Object.keys(state.checked).length, starOnly: state.starOnly }; },
    check: function (id, on) { state.checked[id] = !!on; if (!on) delete state.checked[id]; saveState(); showDay(state.day); },
    setStarOnly: function (on) { state.starOnly = !!on; saveState(); showDay(state.day); },
    speak: speak
  };

  document.addEventListener("DOMContentLoaded", function () {
    el = {
      nav: $("day-nav"),
      progText: $("progress-label"),
      bar: $("progress-bar"),
      star: $("star-only"),
      head: $("day-head"),
      groups: $("groups"),
      quiz: $("quiz"),
      status: $("status")
    };
    loadState();
    if (el.star) {
      el.star.checked = state.starOnly;
      el.star.addEventListener("change", function () {
        state.starOnly = !!el.star.checked;
        saveState();
        showDay(state.day);
      });
    }
    pickVoice();
    if (window.speechSynthesis) {
      speechSynthesis.addEventListener("voiceschanged", pickVoice, { once: true });
    }
    fetch("data.json?v=13")
      .then(function (r) { if (!r.ok) throw new Error("load"); return r.json(); })
      .then(function (json) {
        data = json;
        try {
          var m = (location.hash || "").match(/day-(\d)/);
          if (m) state.day = Number(m[1]);
        } catch (e) {}
        if (el.status) el.status.hidden = true;
        showDay(state.day);
        window.addEventListener("hashchange", function () {
          var m = (location.hash || "").match(/day-(\d)/);
          if (m) showDay(Number(m[1]));
        });
      })
      .catch(function () {
        if (el.status) el.status.textContent = "计划载入失败。请检查网络后刷新。";
      });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register(new URL("../sw.js", location.href)).catch(function () {});
    }
  });
})();

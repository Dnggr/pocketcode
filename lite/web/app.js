/* PocketCode Lite: phone-first editor. Plain JavaScript, no build step. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var STORE = "pocketcode-lite";

  // The editor's key, kept in this page's own storage: only http://127.0.0.1:8081 can read it
  // (browsers keep storage apart by port, unlike cookies). Opening the address that
  // "pocketcode url" prints puts it here. No key: the sign-in page says how to get one.
  var KEY_STORE = "pocketcode-key";
  var key = "";
  try { key = localStorage.getItem(KEY_STORE) || ""; } catch (error) { /* storage blocked */ }
  if (!key) { location.replace("/signin" + location.hash); return; }

  // ------------------------------------------------------------------ server calls

  var keepBytes = 0;
  function api(method, path, body, keep) {
    var kept = 0;
    var options = { method: method, headers: { "X-PocketCode": "1", "X-PocketCode-Token": key } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
      // "keepalive" lets a save finish after the page is hidden; browsers allow 64 KB of it at a time.
      var bytes = new Blob([options.body]).size;
      if (keep && keepBytes + bytes < 60000) { options.keepalive = true; keepBytes += bytes; kept = bytes; }
    }
    return fetch(path, options).then(function (response) {
      keepBytes -= kept;
      if (response.status === 401) { signInAgain(); }
      return response.json().catch(function () { return { error: "Bad answer from the server." }; }).then(function (data) {
        if (!response.ok || data.error) {
          var problem = new Error(data.error || "Request failed (" + response.status + ")");
          problem.status = response.status;
          throw problem;
        }
        return data;
      });
    }, function () {
      keepBytes -= kept;
      var error = new Error("PocketCode is not answering. " + (window.PocketCodeApp ? "Close this app and open it again, or in" : "In") + " Termux run: pocketcode start");
      error.offline = true;
      throw error;
    });
  }
  // The key this page has is no longer valid (the key file was made again): forget it, and the
  // sign-in page explains how to get the new address. It never sends the page back by itself.
  var signingIn = false;
  function signInAgain() {
    if (signingIn) { return; }
    signingIn = true;
    (tabs || []).forEach(keepDraft);
    try { localStorage.removeItem(KEY_STORE); } catch (error) { /* ignore */ }
    location.replace("/signin" + location.hash);
  }
  // Downloads go through a short-lived link: inside the app they open in the phone's browser,
  // which does not have the editor's key.
  function download(address) {
    saveOthers(null).then(function (all) {   // what was typed a moment ago belongs in it
      if (all.indexOf(false) >= 0) { throw new Error("Not downloaded: your last changes could not be saved yet."); }
      return post("/api/ticket", { path: address });
    }).then(function (answer) { location.href = answer.url; }).catch(fail);
  }
  var get = function (path) { return api("GET", path); };
  var post = function (path, body) { return api("POST", path, body || {}); };
  // A file name that is not valid text cannot go into an address; the server then explains.
  var q = function (text) {
    try { return encodeURIComponent(text); } catch (error) { return encodeURIComponent(String(text).replace(/[\ud800-\udfff]/g, "\ufffd")); }
  };

  // ------------------------------------------------------------------ small UI helpers

  var toastTimer = 0;
  function toast(message, bad) {
    var el = $("toast");
    el.textContent = message;
    el.className = bad ? "bad" : "";
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, bad ? 5000 : 2200);
  }
  function fail(error) { toast(error && error.message ? error.message : String(error), true); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) { node.className = className; }
    if (text !== undefined) { node.textContent = text; }
    return node;
  }

  // ask(title, initial) -> text or null.  confirmBox(title) -> true/false.
  var dialogDone = null, dialogBefore = null;
  function openDialog(title, initial, withInput, okLabel, choices, cancelLabel) {
    return new Promise(function (resolve) {
      if (!dialogDone) { dialogBefore = document.activeElement; }
      $("dialog-title").textContent = title;
      var select = $("dialog-select");
      select.hidden = !choices;
      select.textContent = "";
      select.onchange = null;
      (choices ? choices.list : []).forEach(function (choice) {
        var option = el("option", "", choice[1]);
        option.value = choice[0];
        select.appendChild(option);
      });
      if (choices) { select.value = choices.value; select.onchange = choices.onchange || null; }
      $("dialog-input").hidden = !withInput;
      $("dialog-input").value = initial || "";
      $("dialog-ok").textContent = okLabel || "OK";
      $("dialog-cancel").textContent = cancelLabel || "Cancel";
      $("dialog").hidden = false;
      if (dialogDone) { dialogDone(undefined); }   // a second question replaces the first: neither OK nor Cancel
      dialogDone = resolve;
      if (withInput) {
        $("dialog-input").focus();
        var dot = (initial || "").lastIndexOf(".");
        try { $("dialog-input").setSelectionRange(0, dot > 0 ? dot : (initial || "").length); } catch (e) { /* ignore */ }
      } else {
        $("dialog-box").focus();   // or typing would still go into the file behind the question
      }
    });
  }
  function closeDialog(value) {
    if ($("dialog-input").hidden && dialogBefore && dialogBefore.focus) { dialogBefore.focus(); }
    dialogBefore = null;
    $("dialog").hidden = true;
    var done = dialogDone;
    dialogDone = null;
    if (done) { done(value); }
  }
  $("dialog-box").addEventListener("submit", function (event) {
    event.preventDefault();
    closeDialog($("dialog-input").hidden ? true : $("dialog-input").value.trim());
  });
  $("dialog-cancel").addEventListener("click", function () { closeDialog(null); });
  var ask = function (title, initial) { return openDialog(title, initial, true); };
  var confirmBox = function (title, okLabel) { return openDialog(title, "", false, okLabel).then(Boolean); };

  // ------------------------------------------------------------------ state

  var info = { root: "", termux: false };
  var tabs = [];          // { path, doc, saved (text on disk), timer }
  var active = null;      // tab
  var dir = "";           // folder shown in the drawer
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || "{}") || {}; } catch (e) { saved = {}; }

  // The run on screen (its id and folder), until its end was shown: kept across a reload, so the
  // output of a program that finished while Android had closed the page is not lost.
  var lastRun = saved.run || null;

  var restoring = false;   // while the last files are opening, "tabs" is not the whole list yet
  function remember() {
    if (restoring) { return; }
    try {
      localStorage.setItem(STORE, JSON.stringify({
        tabs: tabs.map(function (t) { return t.path; }),
        active: active ? active.path : null,
        dir: dir,
        fontSize: fontSize,
        wrap: cm.getOption("lineWrapping"),
        light: light,
        welcomed: true,
        args: runArgs,
        command: lastCommand,
        hints: hintsShown,
        run: lastRun,
        places: places
      }));
    } catch (e) { /* storage full or blocked: not important */ }
  }

  // ------------------------------------------------------------------ editor

  var MODES = {
    py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", json: { name: "javascript", json: true },
    ts: { name: "javascript", typescript: true }, html: "htmlmixed", htm: "htmlmixed", xml: "xml", svg: "xml", css: "css",
    sql: "text/x-sqlite", sh: "shell", bash: "shell", md: "markdown", c: "text/x-csrc", h: "text/x-csrc", cpp: "text/x-c++src",
    cc: "text/x-c++src", cxx: "text/x-c++src", hpp: "text/x-c++src", hh: "text/x-c++src"
  };
  // The languages a new file can be in. The file name ending decides how it runs.
  var LANGUAGES = [["py", "Python"], ["js", "JavaScript"], ["sql", "SQL"], ["html", "HTML"], ["c", "C"], ["cpp", "C++"],
    ["sh", "Shell"], ["css", "CSS"], ["json", "JSON"], ["md", "Markdown"], ["txt", "Text"]];
  var LANGUAGE_NAME = {};
  LANGUAGES.forEach(function (language) { LANGUAGE_NAME[language[0]] = language[1]; });
  function extOf(path) { var m = /\.([A-Za-z0-9]+)$/.exec(path); return m ? m[1].toLowerCase() : ""; }
  function baseName(path) { return path.split("/").pop(); }
  function parentOf(path) { var i = path.lastIndexOf("/"); return i < 0 ? "" : path.slice(0, i); }
  function join(folder, name) { return folder ? folder + "/" + name : name; }

  var fontSize = saved.fontSize || 14;
  var light = !!saved.light, runArgs = saved.args || {};
  var hintsShown = saved.hints || {}, places = saved.places || {};
  function applyTheme() {
    document.documentElement.classList.toggle("light", light);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) { meta.content = light ? "#ffffff" : "#161618"; }
  }
  applyTheme();
  var cm = CodeMirror($("editor"), {
    theme: "pocket",
    lineNumbers: true,
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    autoCloseBrackets: true,
    matchBrackets: true,
    styleActiveLine: true,
    lineWrapping: saved.wrap === undefined ? true : !!saved.wrap,   // on by default: no sideways scrolling on a phone
    viewportMargin: 30,
    autocapitalize: false,
    autocorrect: false,
    spellcheck: false,
    extraKeys: {
      Tab: function (editor) {
        if (editor.somethingSelected()) { editor.indentSelection("add"); } else { editor.execCommand("insertSoftTab"); }
      },
      "Shift-Tab": "indentLess",
      "Ctrl-S": function () { saveNow(active); },
      "Cmd-S": function () { saveNow(active); },
      "Ctrl-Enter": function () { run(); },
      "Cmd-Enter": function () { run(); },
      "Ctrl-/": "toggleComment",
      "Cmd-/": "toggleComment",
      "Ctrl-Space": function () { showHints(true); }
    }
  });
  // Tap a line number to select that line (easier than dragging selection handles).
  cm.on("gutterClick", function (editor, line) {
    editor.setSelection(CodeMirror.Pos(line, 0), CodeMirror.Pos(line, editor.getLine(line).length));
    editor.focus();
  });
  function applyFontSize() {
    document.documentElement.style.setProperty("--code-size", fontSize + "px");
    cm.refresh();
  }
  applyFontSize();

  function indentFor(path) { return /^(py|c|h|cpp|cc|cxx|hpp|hh|sh|bash|sql|md)$/.test(extOf(path)) ? 4 : 2; }

  // Edits that could not be saved (PocketCode stopped, the key changed, the page closed too soon)
  // are also kept in this page's own storage and brought back when the file is opened again.
  var DRAFT = "pocketcode-draft:";
  function keepDraft(tab) {
    clearTimeout(tab.draftTimer);
    tab.draftTimer = 0;
    var text = tab.doc.getValue();
    if (tab.gone || text === tab.saved) { return; }
    try { localStorage.setItem(DRAFT + tab.path, JSON.stringify({ text: text, stamp: tab.stamp })); } catch (error) { /* storage full or blocked */ }
  }
  function dropDraft(path) {
    try { localStorage.removeItem(DRAFT + path); } catch (error) { /* storage blocked */ }
  }
  function readDraft(path) {
    try {
      var draft = JSON.parse(localStorage.getItem(DRAFT + path) || "null");
      return draft && typeof draft.text === "string" ? draft : null;
    } catch (error) { return null; }
  }
  // What this tab holds is on disk now.
  function markSaved(tab, text, stamp) {
    tab.saved = text;
    tab.stamp = stamp || "";
    tab.failed = "";
    clearTimeout(tab.draftTimer);
    tab.draftTimer = 0;
    if (tab.doc.getValue() === text) { dropDraft(tab.path); }
    markDirty(tab);
    showUnsaved();
  }
  function showUnsaved() {
    var stuck = tabs.filter(function (tab) { return tab.failed; })[0];
    $("unsaved").hidden = !stuck;
    if (stuck) { $("unsaved").textContent = "\u26A0 " + baseName(stuck.path) + " is not saved yet. " + stuck.failed + "\nYour changes are kept in this page. Tap to try again."; }
  }
  $("unsaved").addEventListener("click", function () { tabs.forEach(function (tab) { if (tab.failed) { saveNow(tab); } }); });

  // Quotes and spaces that look right but are not code: phone keyboards and text copied from
  // chats and web pages have them. Python calls them "invalid character".
  var ODD = /[\u201c\u201d\u201e\u201f\u2018\u2019\u201a\u201b\u00a0\u2007\u202f\u200b\u2060]/;
  function straighten(text) {
    return text.replace(/[\u201c\u201d\u201e\u201f]/g, "\"").replace(/[\u2018\u2019\u201a\u201b]/g, "'")
      .replace(/[\u00a0\u2007\u202f]/g, " ").replace(/[\u200b\u2060]/g, "");
  }
  // In text and web pages a curly quote is usually meant.
  function isCode(path) { return !/^(md|txt|html?|xml|svg|csv)?$/.test(extOf(path)); }
  cm.on("beforeChange", function (editor, change) {
    if (!active || !change.update || !/^(\+input|\*compose)/.test(change.origin || "") || !isCode(active.path)) { return; }
    var typed = change.text.join("\n");
    if (typed.length <= 40 && ODD.test(typed)) { change.update(change.from, change.to, straighten(typed).split("\n")); }
  });
  function fixQuotes() {
    if (!active) { return; }
    var text = cm.getValue(), better = straighten(text);
    if (text === better) { toast("No curly quotes or odd spaces in this file"); return; }
    var cursor = cm.getCursor(), scroll = cm.getScrollInfo();
    cm.setValue(better);
    cm.setCursor(cursor);
    cm.scrollTo(scroll.left, scroll.top);
    toast("Fixed. Undo (\u21B6) puts them back");
  }

  // ------------------------------------------------------------------ tabs

  // Two open files with one name (every lab has a main.py) show their folder too.
  function tabLabel(tab) {
    var name = baseName(tab.path), folder = baseName(parentOf(tab.path));
    var twice = tabs.some(function (other) { return other !== tab && baseName(other.path) === name; });
    return twice && folder ? folder + "/" + name : name;
  }
  function renderTabs() {
    var bar = $("tabs");
    bar.textContent = "";
    tabs.forEach(function (tab) {
      var node = el("div", "tab" + (tab === active ? " on" : "") + (tab.doc.getValue() !== tab.saved ? " dirty" : ""));
      var label = tabLabel(tab), name = el("button", "tab-name", label);
      var close = el("button", "x", "✕");
      if (tab === active) { name.setAttribute("aria-current", "true"); }
      close.setAttribute("aria-label", "Close " + label);
      node.appendChild(el("span", "dot"));
      node.appendChild(name);
      node.appendChild(close);
      node.addEventListener("click", function () { activate(tab); });
      close.addEventListener("click", function (event) { event.stopPropagation(); closeTab(tab); });
      bar.appendChild(node);
      tab.node = node;
    });
    $("empty").hidden = tabs.length > 0;
    document.title = active ? baseName(active.path) + " - PocketCode" : "PocketCode Lite";
    if (active && active.node && active.node.scrollIntoView) { active.node.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    showLabBar();
  }
  function markDirty(tab) {
    if (tab.node) { tab.node.classList.toggle("dirty", tab.doc.getValue() !== tab.saved); }
  }

  function showLanguage() {
    var select = $("lang"), ext = active ? extOf(active.path) : "", list = LANGUAGES.slice();
    if (ext && !LANGUAGE_NAME[ext]) { list.push([ext, "." + ext]); }   // a kind of file not in the list
    if (!active) { list.unshift(["", "Language"]); }
    select.textContent = "";
    list.forEach(function (language) {
      var option = el("option", "", language[1]);
      option.value = language[0];
      select.appendChild(option);
    });
    select.value = active ? ext : "";
  }
  // Picking another language changes the open file: hello.py becomes hello.js. A file that
  // still holds only its starter example gets the new language's example.
  $("lang").addEventListener("change", function () {
    var want = this.value, tab = active;
    if (!tab) { showLanguage(); newItem(false, want); return; }
    var old = extOf(tab.path), text = tab.doc.getValue();
    if (want === old) { return; }
    var untouched = !text.trim() || text === TEMPLATES[old];
    var stem = baseName(tab.path).replace(/\.[^.]*$/, "") || "main";
    var target = join(parentOf(tab.path), stem + "." + want);
    var question = untouched ? Promise.resolve(true)
      : confirmBox("Make " + baseName(tab.path) + " a " + LANGUAGE_NAME[want] + " file?\nIt will be renamed to " + baseName(target) + ". Your code stays as it is.", "Change");
    question.then(function (yes) {
      if (!yes) { showLanguage(); return; }
      return saveNow(tab).then(function (saved) {
        if (!saved) { throw new Error("Could not save the file, so its language was not changed."); }
        return post("/api/rename", { from: tab.path, to: target });
      }).then(function (done) {
        retarget(tab.path, done.path);
        if (untouched) { tab.doc.setValue(TEMPLATES[want] || ""); }
        activate(tab);
        toast(baseName(done.path) + " \u2192 " + LANGUAGE_NAME[want]);
      });
    }).catch(function (error) { showLanguage(); fail(error); });
  });

  // The keys, the language and the indentation that go with this kind of file.
  function showKind(path) {
    var unit = indentFor(path);
    fillKeys(KEY_KIND[extOf(path)] || "py");
    showLanguage();
    cm.setOption("indentUnit", unit);
    cm.setOption("tabSize", unit);
  }
  function activate(tab) {
    showProblem(null);   // while the old document is still in the editor
    active = tab;
    cm.swapDoc(tab.doc);
    var mode = MODES[extOf(tab.path)] || null;
    if (typeof mode !== "string" || cm.getOption("mode") !== mode) { cm.setOption("mode", mode); }   // a renamed file may need another
    showKind(tab.path);
    renderTabs();
    remember();
    showProblem(null);
    scheduleCheck(tab);
    setTimeout(function () { cm.refresh(); }, 0);
  }

  // Where each file was left (cursor and scroll), kept for the next time it is opened.
  var placeTimer = 0;
  function notePlace() {
    clearTimeout(placeTimer);
    placeTimer = setTimeout(function () {
      if (!active) { return; }
      var at = cm.getCursor();
      delete places[active.path];   // re-added last: the oldest entries come first
      places[active.path] = { line: at.line, ch: at.ch, top: Math.round(cm.getScrollInfo().top) };
      var keys = Object.keys(places);
      while (keys.length > 100) { delete places[keys.shift()]; }
      remember();
    }, 500);
  }
  cm.on("cursorActivity", notePlace);
  cm.on("scroll", notePlace);

  function jumpTo(path, line, column) {
    return openFile(path).then(function (tab) {
      if (!tab) { return; }
      var at = CodeMirror.Pos(Math.max(0, Math.min(line - 1, cm.lineCount() - 1)), Math.max(0, (column || 1) - 1));
      cm.setCursor(at);
      cm.scrollIntoView(at, 120);
      cm.focus();
    });
  }

  // ------------------------------------------------------------------ syntax check while typing (Python, JSON)

  var checkTimer = 0, problem = null, problemHandle = null;
  function showProblem(found) {
    if (problemHandle) { cm.removeLineClass(problemHandle, "background", "line-error"); problemHandle = null; }
    problem = found;
    $("problem").hidden = !found;
    if (found) {
      var odd = found.line - 1 < cm.lineCount() && ODD.test(cm.getLine(found.line - 1)) && /invalid|expecting/i.test(found.message);
      found.odd = odd;
      $("problem").textContent = "\u26A0 Line " + found.line + ": " + (odd ? "tap to fix curly quotes or odd spaces." : found.message);
      if (found.line - 1 < cm.lineCount()) { problemHandle = cm.addLineClass(found.line - 1, "background", "line-error"); }
    }
    cm.refresh();
  }
  function scheduleCheck(tab) {
    clearTimeout(checkTimer);
    if (tab !== active) { return; }
    if (!/^(py|json)$/.test(extOf(tab.path))) { if (problem) { showProblem(null); } return; }
    checkTimer = setTimeout(function () {
      var text = tab.doc.getValue();
      post("/api/check", { path: tab.path, text: text }).then(function (answer) {
        if (tab !== active || tab.doc.getValue() !== text) { return; }
        var first = answer.errors[0] || null;
        if (!first && !problem) { return; }
        showProblem(first);
      }).catch(function () { /* the check is a nicety; stay quiet */ });
    }, 1100);
  }
  $("problem").addEventListener("click", function () {
    if (problem && problem.odd) { fixQuotes(); return; }
    if (problem && active) { jumpTo(active.path, problem.line, problem.column); }
  });

  function openFile(path, quiet) {
    var existing = tabs.filter(function (t) { return t.path === path; })[0];
    if (existing) { activate(existing); return Promise.resolve(existing); }
    if (opening[path]) { return opening[path]; }
    opening[path] = get("/api/file?path=" + q(path)).then(function (file) {
      delete opening[path];
      var again = tabs.filter(function (t) { return t.path === file.path; })[0];
      if (again) { activate(again); return again; }
      var tab = { path: file.path, saved: file.text, doc: CodeMirror.Doc(file.text, MODES[extOf(file.path)] || null), timer: 0, crlf: !!file.crlf, stamp: file.stamp || "" };
      var place = places[file.path];
      if (place) {   // where this file was left; setCursor keeps it inside a file that got shorter
        tab.doc.setCursor({ line: place.line, ch: place.ch });
        tab.doc.scrollTop = place.top || 0;
      }
      tab.doc.on("change", function () {
        markDirty(tab);
        clearTimeout(tab.timer);
        tab.timer = setTimeout(function () { saveNow(tab); }, 900);
        scheduleCheck(tab);
      });
      tabs.push(tab);
      activate(tab);
      var draft = readDraft(file.path);
      if (draft && draft.text !== file.text) {
        // Its stamp is the version these edits were made on: when the file changed since, the
        // save asks which one to keep.
        tab.stamp = draft.stamp || tab.stamp;
        tab.doc.setValue(draft.text);
        if (place) { tab.doc.setCursor({ line: place.line, ch: place.ch }); }
        toast("Brought back your unsaved changes to " + baseName(tab.path));
      } else {
        dropDraft(file.path);
      }
      return tab;
    }).catch(function (error) { delete opening[path]; if (!quiet) { fail(error); } return null; });
    return opening[path];
  }
  var opening = {};

  // A program, a command or the formatter may have changed files on disk. Bring open tabs up
  // to date, but never throw away edits that are not saved yet.
  function refreshTabs() {
    tabs.forEach(function (tab) {
      if (tab.doc.getValue() !== tab.saved) { return; }
      // In line behind saves and runs of this file: an answer that left the server before a
      // newer save must never arrive after it and put old text back.
      tab.chain = (tab.chain || Promise.resolve()).then(function () {
        if (tab.doc.getValue() !== tab.saved || tabs.indexOf(tab) < 0) { return null; }
        return get("/api/file?path=" + q(tab.path));
      }).then(function (file) {
        if (!file || tab.doc.getValue() !== tab.saved) { return; }
        tab.stamp = file.stamp || "";
        if (file.text === tab.saved) { return; }
        var cursor = tab.doc.getCursor(), scroll = tab === active ? cm.getScrollInfo() : null;
        tab.saved = file.text;
        tab.crlf = !!file.crlf;
        tab.doc.setValue(file.text);
        tab.doc.setCursor(cursor);
        if (scroll) { cm.scrollTo(scroll.left, scroll.top); }
        clearTimeout(tab.timer);
        markDirty(tab);
      }).catch(function () { /* deleted or unreadable: leave the tab alone */ });
    });
  }

  // Saves of one file run one after another, and each answers true (on disk) or false.
  function saveNow(tab, keep) {
    if (!tab) { return Promise.resolve(true); }
    clearTimeout(tab.timer);
    if (tab.gone) { return Promise.resolve(true); }   // its file is being deleted
    if (keep) { keepDraft(tab); }   // the page may be gone before the answer
    else if (!tab.draftTimer) { tab.draftTimer = setTimeout(function () { keepDraft(tab); }, 1500); }
    tab.chain = (tab.chain || Promise.resolve()).then(function () {
      var text = tab.doc.getValue();
      if (text === tab.saved) { markSaved(tab, text, tab.stamp); return true; }
      return api("POST", "/api/file", { path: tab.path, text: text, crlf: tab.crlf, stamp: tab.stamp }, keep).then(function (answer) {
        markSaved(tab, text, answer.stamp);
        return true;
      }, function (error) {
        keepDraft(tab);
        if (error.status === 409) { conflict(tab); return false; }
        tab.failed = error.message;   // the bar above the editor says so while we keep trying
        showUnsaved();
        clearTimeout(tab.timer);
        if (tabs.indexOf(tab) >= 0) { tab.timer = setTimeout(function () { saveNow(tab); }, 5000); }
        return false;
      });
    });
    return tab.chain;
  }

  // The file changed on disk while this tab had its own edits: the user decides which wins.
  function conflict(tab) {
    if (tab.asking || tabs.indexOf(tab) < 0) { return; }
    tab.asking = true;
    openDialog(baseName(tab.path) + " was changed somewhere else (another tab, the app, or a program).\n\nKeep mine: save what is on this screen over it.\nUse the other: load the other version here (Undo brings yours back).", "", false, "Keep mine", null, "Use the other").then(function (choice) {
      tab.asking = false;
      if (choice === true) {
        tab.stamp = "";
        return saveNow(tab);
      }
      if (choice === null) {
        return get("/api/file?path=" + q(tab.path)).then(function (file) {
          tab.crlf = !!file.crlf;
          tab.doc.setValue(file.text);   // Undo brings the old text back
          clearTimeout(tab.timer);
          markSaved(tab, file.text, file.stamp);
        }).catch(fail);
      }
      // Back or Esc: not decided. Nothing is lost; the next save asks again.
    });
  }

  function closeTab(tab) {
    saveNow(tab).then(function (saved) {
      if (saved || tabs.indexOf(tab) < 0) { return true; }
      return confirmBox("Could not save " + baseName(tab.path) + ".\nClose it anyway and lose the changes?", "Close");
    }).then(function (go) {
      var index = tabs.indexOf(tab);
      if (!go || index < 0) { return; }
      clearTimeout(tab.timer);
      clearTimeout(tab.draftTimer);
      dropDraft(tab.path);
      tabs.splice(index, 1);
      showUnsaved();
      if (active === tab) {
        active = null;
        if (tabs.length) { activate(tabs[Math.min(index, tabs.length - 1)]); return; }
        showProblem(null);
        cm.swapDoc(CodeMirror.Doc(""));
        showLanguage();
      }
      renderTabs();
      remember();
    });
  }

  // Save when the app goes to the background: Android may kill the page without warning.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { tabs.forEach(function (tab) { saveNow(tab, true); }); }
    else { if (running) { keepAwake(true); } refreshTabs(); }   // another tab or app may have changed the files meanwhile
  });

  // ------------------------------------------------------------------ completion

  var hintTimer = 0;
  function wordHints(editor) {
    var cursor = editor.getCursor(), line = editor.getLine(cursor.line), start = cursor.ch;
    while (start > 0 && /[\w$]/.test(line.charAt(start - 1))) { start--; }
    var prefix = line.slice(start, cursor.ch);
    if (!prefix) { return null; }
    var seen = {}, list = [];
    var add = function (word) {
      if (word && word !== prefix && word.lastIndexOf(prefix, 0) === 0 && !seen[word]) { seen[word] = 1; list.push(word); }
    };
    var mode = editor.getModeAt(cursor);
    (CodeMirror.hintWords[mode.name] || (mode.helperType && CodeMirror.hintWords[mode.helperType]) || []).forEach(add);
    var any = CodeMirror.hint.anyword(editor, { word: /[\w$]+/, range: 300 });
    (any && any.list || []).forEach(add);
    if (!list.length) { return null; }
    return { list: list.slice(0, 40), from: CodeMirror.Pos(cursor.line, start), to: cursor };
  }
  function kindHint(item) {
    return {
      text: item.text,
      render: function (node) {
        node.appendChild(document.createTextNode(item.text));
        if (item.kind) { node.appendChild(el("span", "hint-kind", item.kind)); }
      }
    };
  }
  function hinter(editor, callback) {
    var tab = active, cursor = editor.getCursor();
    var ext = tab ? extOf(tab.path) : "";
    if (ext === "sql") {
      var sqlResult = CodeMirror.hint.sql(editor, {});
      callback(sqlResult && sqlResult.list.length ? sqlResult : wordHints(editor));
      return;
    }
    if (ext !== "py" || jediMissing) { callback(wordHints(editor)); return; }
    post("/api/complete", { path: tab.path, text: editor.getValue(), line: cursor.line + 1, column: cursor.ch }).then(function (answer) {
      if (!answer.available) { jediMissing = true; }
      if (answer.busy) { callback(wordHints(editor)); return; }
      var now = editor.getCursor();
      if (!answer.items.length || now.line !== cursor.line || now.ch !== cursor.ch) { callback(wordHints(editor)); return; }
      var line = editor.getLine(cursor.line), start = cursor.ch;
      while (start > 0 && /[\w]/.test(line.charAt(start - 1))) { start--; }
      callback({ list: answer.items.map(kindHint), from: CodeMirror.Pos(cursor.line, start), to: cursor });
    }).catch(function () { callback(wordHints(editor)); });
  }
  hinter.async = true;
  var jediMissing = false;
  function showHints(asked) {
    if (!active) { return; }
    cm.showHint({ hint: hinter, completeSingle: false, alignWithWord: true, closeOnUnfocus: true });
    void asked;
  }
  cm.on("inputRead", function (editor, change) {
    if (!change.text || change.text.length !== 1) { return; }
    var typed = change.text[0];
    if (!/^[\w.]$/.test(typed.slice(-1))) { return; }
    var token = editor.getTokenAt(editor.getCursor());
    if (token.type && /comment|string/.test(token.type)) { return; }
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { showHints(false); }, 180);
  });

  // ------------------------------------------------------------------ key row

  var KEYS = [
    ["\u270E", "edit", "wide"],
    ["+ table", "table", "sql-table"],
    ["⇥", "tab", "wide"], ["⇤", "untab", "wide"], ["←", "left", "wide"], ["→", "right", "wide"], ["↑", "up", "wide"], ["↓", "down", "wide"],
    ["(", "("], [")", ")"], ["[", "["], ["]", "]"], ["{", "{"], ["}", "}"], ["\"", "\""], ["'", "'"],
    [":", ":"], ["=", "="], [";", ";"], [",", ","], [".", "."], ["_", "_"], ["#", "#"], ["*", "*"], ["/", "/"],
    ["<", "<"], [">", ">"], ["+", "+"], ["-", "-"], ["%", "%"], ["!", "!"], ["&", "&"], ["|", "|"], ["\\", "\\"],
    ["↶", "undo", "wide"], ["↷", "redo", "wide"], ["//", "comment", "wide"]
  ];
  var COMMANDS = { left: "goCharLeft", right: "goCharRight", up: "goLineUp", down: "goLineDown", undo: "undo", redo: "redo", comment: "toggleComment", untab: "indentLess" };
  // The keys each language needs most come first, so they are on screen without scrolling.
  var KEY_ORDER = {
    py: ["(", ")", ":", "\"", "'", "=", "[", "]", ".", "_", "#", ",", "{", "}", "+", "-", "*", "/", "<", ">", "%", "!"],
    sql: ["table", "(", ")", ";", ",", "*", "'", "=", "<", ">", ".", "_", "%", "\"", "-", "+", "/", "!", "|"],
    js: ["(", ")", "{", "}", ";", "\"", "'", "=", ".", "[", "]", ",", ":", "<", ">", "+", "-", "*", "/", "!", "&", "|", "_"],
    html: ["<", ">", "/", "=", "\"", "'", "!", "-", "{", "}", "(", ")", ";", ":", ".", "#"],
    c: ["(", ")", "{", "}", ";", "\"", "'", "=", "*", "&", "[", "]", "<", ">", "#", ",", "+", "-", "/", "%", "!", "|", "\\", "."],
    sh: ["$", "\"", "'", "|", "&", ";", "=", "(", ")", "[", "]", "{", "}", "/", ".", "-", "_", "#", ">", "<", "*", "!"]
  };
  var KEY_LABEL = { edit: "Edit menu", tab: "Indent", untab: "Unindent", left: "Left", right: "Right", up: "Up", down: "Down", undo: "Undo", redo: "Redo", comment: "Comment" };
  var KEY_KIND = { py: "py", sql: "sql", js: "js", mjs: "js", cjs: "js", json: "js", html: "html", htm: "html", css: "js",
    c: "c", h: "c", cpp: "c", cc: "c", cxx: "c", hpp: "c", hh: "c", sh: "sh", bash: "sh" };

  function typeInto(input, text) {
    var start = input.selectionStart, end = input.selectionEnd;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    input.setSelectionRange(start + text.length, start + text.length);
  }
  function pressKey(action, button) {
    var focused = document.activeElement;
    if (action === "edit") { if ($("menu").hidden) { editMenu(button); } else { closeMenu(); } return; }
    if (action === "table") { openTableForm(); return; }
    if (focused && focused.tagName === "INPUT") {
      if (action === "left" || action === "right") {
        var at = Math.max(0, focused.selectionStart + (action === "left" ? -1 : 1));
        focused.setSelectionRange(at, at);
      } else if (!COMMANDS[action] && action !== "tab") {
        typeInto(focused, action);
        focused.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    if (!active) { return; }
    var hints = cm.state.completionActive;
    if (action === "tab") {
      if (hints && hints.widget) { hints.widget.pick(); } else if (cm.somethingSelected()) { cm.indentSelection("add"); } else { cm.execCommand("insertSoftTab"); }
    } else if (hints && hints.widget && (action === "up" || action === "down")) {
      hints.widget.changeActive(hints.widget.selectedHint + (action === "up" ? -1 : 1));
    } else if (COMMANDS[action]) {
      cm.execCommand(COMMANDS[action]);
    } else {
      cm.replaceSelection(action);
    }
  }
  var keyKind = null;
  function fillKeys(kind) {
    if (kind === keyKind) { return; }
    keyKind = kind;
    var row = $("keys"), byAction = {}, order = ["edit", "tab", "untab", "left", "right"], used = {};
    KEYS.forEach(function (key) { byAction[key[1]] = key; });
    (KEY_ORDER[kind] || KEY_ORDER.py).forEach(function (action) { order.push(action); });
    ["up", "down", "undo", "redo", "comment"].forEach(function (action) { order.push(action); });
    KEYS.forEach(function (key) { order.push(key[1]); });
    row.textContent = "";
    order.forEach(function (action) {
      var key = byAction[action];
      if (!key || used[action] || (action === "table" && kind !== "sql")) { return; }
      used[action] = true;
      var button = el("button", "key" + (key[2] ? " " + key[2] : ""), key[0]);
      button.type = "button";
      button.dataset.action = key[1];
      if (KEY_LABEL[key[1]]) { button.setAttribute("aria-label", KEY_LABEL[key[1]]); }
      row.appendChild(button);
    });
    row.scrollLeft = 0;
  }
  (function buildKeys() {
    var row = $("keys"), startX = 0, moved = false;
    fillKeys("py");
    // Never let a key take focus: the on-screen keyboard would close.
    row.addEventListener("mousedown", function (event) { event.preventDefault(); });
    row.addEventListener("touchstart", function (event) { startX = event.touches[0].clientX; moved = false; }, { passive: true });
    row.addEventListener("touchmove", function (event) { if (Math.abs(event.touches[0].clientX - startX) > 10) { moved = true; } }, { passive: true });
    row.addEventListener("touchend", function (event) {
      var button = event.target.closest ? event.target.closest(".key") : null;
      if (event.cancelable) { event.preventDefault(); }  // no focus change, no synthetic click
      if (button && !moved) { pressKey(button.dataset.action, button); }
    });
    row.addEventListener("click", function (event) {   // mouse and keyboard users
      var button = event.target.closest ? event.target.closest(".key") : null;
      if (button) { event.stopPropagation(); pressKey(button.dataset.action, button); }
    });
  })();

  // ------------------------------------------------------------------ output panel

  var running = null;   // { id, next }
  var RUN_ICON = $("btn-run").innerHTML;
  var STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><rect class="fill" x="8.5" y="8.5" width="7" height="7" rx="1"/></svg>';
  var outPre = null;

  function showOutput(show) {
    $("output").hidden = !show;
    setTimeout(function () { cm.refresh(); }, 0);
  }
  function clearOutput() { $("out-body").textContent = ""; outPre = null; outTail = null; outSize = 0; preSize = 0; }
  function setStatus(text, kind) { $("out-status").textContent = text; $("out-status").className = kind || ""; }
  function appendText(text, className) {
    var body = $("out-body");
    var stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    if (className) {
      var note = el("pre", className);
      note.textContent = text;
      body.appendChild(note);
      outPre = null;
      outTail = null;
      preSize = 0;
    } else {
      if (!outPre) {
        outPre = el("pre", "");
        outTail = document.createTextNode("");
        outPre.appendChild(outTail);
        body.appendChild(outPre);
      }
      // outTail is the unfinished last line: "\r" starts it over (progress bars).
      if (text.length > 200000) { text = text.slice(-200000); }
      var lines = text.split("\n"), tail = outTail.data, finished = "";
      lines.forEach(function (piece, index) {
        piece = piece.replace(/\r+$/, "");   // only at the very end of a run: keep that last line
        var back = piece.lastIndexOf("\r");
        tail = back >= 0 ? piece.slice(back + 1) : (index ? piece : tail + piece);
        if (index < lines.length - 1) { finished += tail + "\n"; tail = ""; }
      });
      if (tail.length > 20000) { finished += tail; tail = ""; }   // endless output without line ends
      if (finished) { outPre.insertBefore(document.createTextNode(finished), outTail); }
      outTail.data = tail;
      preSize += finished.length;
      if (preSize > 30000) {   // a new block now and then, so old ones can be dropped
        outPre.removeChild(outTail);
        outPre = el("pre", "");
        outPre.appendChild(outTail);
        body.appendChild(outPre);
        preSize = 0;
      }
    }
    outSize += text.length;
    while (outSize > 300000 && body.firstChild && body.firstChild !== body.lastChild) {   // keep a slow phone responsive
      outSize -= body.firstChild.textContent.length;
      body.removeChild(body.firstChild);
    }
    if (stick) { body.scrollTop = body.scrollHeight; }
  }
  var outTail = null, preSize = 0;
  var outSize = 0;
  // Remove terminal colour codes. Carriage returns are applied by appendText.
  function clean(text) {
    return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b[=>()][0-9A-B]?/g, "").replace(/\r+\n/g, "\n");
  }
  // Output arrives in pieces: hold back a colour code or "\r\n" that was cut in the middle.
  function cutPartial(text) {
    var cut = /(\u001b(\[[0-9;?]*|\][^\u0007]*)?|\r+)$/.exec(text);
    if (!cut || cut[0].length > 200) { return [text, ""]; }
    return [text.slice(0, cut.index), cut[0]];
  }
  function setRunning(state) {
    running = state;
    $("btn-run").classList.toggle("busy", !!state);
    $("btn-run").innerHTML = state ? STOP_ICON : RUN_ICON;
    $("btn-run").setAttribute("aria-label", state ? "Stop" : "Run");
    $("btn-output").classList.toggle("live", !!state);
    $("out-stop").hidden = !state;
    keepAwake(!!state);
    $("out-input").hidden = !state;
  }

  // A long run should not stop because the screen went dark. Not every browser has this.
  var wakeLock = null;
  function keepAwake(on) {
    // The Android app's WebView has no wake lock; the app keeps the screen on for us.
    if (window.PocketCodeApp && window.PocketCodeApp.keepScreenOn) {
      try { window.PocketCodeApp.keepScreenOn(!!on); } catch (error) { /* older app */ }
    }
    try {
      if (on && !wakeLock && navigator.wakeLock) {
        navigator.wakeLock.request("screen").then(function (lock) {
          if (!running || wakeLock) { lock.release(); return; }
          wakeLock = lock;
          // The browser lets go of it whenever the page is hidden: see visibilitychange.
          lock.addEventListener("release", function () { if (wakeLock === lock) { wakeLock = null; } });
        }, function () { /* refused: nothing to do */ });
      } else if (!on && wakeLock) {
        wakeLock.release();
        wakeLock = null;
      }
    } catch (error) { wakeLock = null; }
  }

  function follow(id, title, whenDone) {
    clearOutput();
    $("out-title").textContent = title;
    setStatus("running…");
    showOutput(true);
    var state = { id: id, next: 0, carry: "", misses: 0 };
    setRunning(state);
    lastRun = { id: id, dir: runDir };
    remember();
    (function poll() {
      get("/api/proc?id=" + q(id) + "&from=" + state.next).then(function (part) {
        if (running !== state) { return; }
        var skipped = part.next - part.text.length - state.next;
        if (skipped > 0) { appendText("\n[… " + skipped + " characters of output skipped …]\n", "note"); }
        if (state.misses) { setStatus("running…"); }
        state.next = part.next;
        state.misses = 0;
        var pieces = part.done ? [state.carry + part.text, ""] : cutPartial(state.carry + part.text);
        state.carry = pieces[1];
        if (pieces[0]) { appendText(clean(pieces[0])); }
        if (part.done) {
          setRunning(null);
          lastRun = null;
          remember();
          linkifyOutput();
          offerMissingModule();
          explainShadowedModule();
          if (part.crash) {
            $("out-body").appendChild(el("div", "note", "The program crashed. " + part.crash));
            $("out-body").scrollTop = $("out-body").scrollHeight;
          }
          refreshTabs();
          var ok = part.code === 0;
          if (part.seconds >= 10 && navigator.vibrate) { try { navigator.vibrate(ok ? 60 : [60, 80, 60]); } catch (error) { /* not allowed */ } }
          setStatus(ok ? "finished in " + part.seconds + " s" : (part.crash ? "crashed" : part.code < 0 ? "stopped" : "exit code " + part.code) + " · " + part.seconds + " s", ok ? "ok" : "bad");
          if (whenDone) { whenDone(part.code); }
        } else if (part.text.length > 50000) {
          setTimeout(poll, 300);   // a flood of output: leave the page time to react to Stop
        } else {
          poll();
        }
      }).catch(function (error) {
        if (running !== state) { return; }
        if (error.offline) {
          // The program is still running in Termux: keep asking, however long the pause was.
          if (++state.misses === 4) { setStatus("waiting for PocketCode…", "bad"); }
          setTimeout(poll, state.misses < 4 ? 1200 : 3000);
          return;
        }
        setRunning(null); setStatus("lost contact", "bad"); fail(error);
      });
    })();
  }

  // After a run: turn "File "x.py", line 3" (Python), "/path/x.js:3:5" (Node) and "x.c:3:5:" (compilers)
  // into links that open the file at that line.
  var runDir = "";
  function linkTarget(name) {
    var root = info.root + "/";
    if (name.lastIndexOf("file://", 0) === 0) { name = name.slice(7); }
    if (name.lastIndexOf(root, 0) === 0) { return name.slice(root.length).replace(/(^|\/)\.\//g, "$1"); }
    if (name.charAt(0) === "/" || name.charAt(0) === "<") { return null; }   // outside the projects folder
    return join(runDir, name.replace(/^\.\//, ""));
  }
  function linkifyOutput() {
    // Python tracebacks, absolute paths with :line (Node), name:line at a line start (compilers),
    // and bash's "./name.sh: line N:".
    // (The {1,300} keeps a very long line without spaces from freezing the page.)
    var pattern = /File "([^"\n]+)", line (\d+)|((?:file:\/\/)?\/[^\s():"']{1,300}\.\w{1,10}):(\d+)(?::\d+)?|(^|\n)([\w.\/-]+\.(?:py|js|mjs|c|cc|cpp|h|sh)):(\d+)\b|(^|\n)([\w.\/-]+\.(?:sh|bash)): line (\d+):/g;
    Array.prototype.forEach.call($("out-body").querySelectorAll("pre:not(.echo)"), function (pre) {
      var text = pre.textContent, last = 0, match, parts = document.createDocumentFragment(), any = false;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(text))) {
        var name = match[1] || match[3] || match[6] || match[9], line = +(match[2] || match[4] || match[7] || match[10]);
        var target = linkTarget(name);
        if (!target) { continue; }
        var lead = (match[5] || match[8] || "").length;
        parts.appendChild(document.createTextNode(text.slice(last, match.index + lead)));
        var link = el("span", "link", text.slice(match.index + lead, pattern.lastIndex));
        link.dataset.path = target;
        link.dataset.line = line;
        parts.appendChild(link);
        last = pattern.lastIndex;
        any = true;
      }
      if (!any) { return; }
      parts.appendChild(document.createTextNode(text.slice(last)));
      pre.textContent = "";
      pre.appendChild(parts);
    });
    outPre = null;
  }
  $("out-body").addEventListener("click", function (event) {
    var link = event.target.closest ? event.target.closest(".link") : null;
    if (link) { jumpTo(link.dataset.path, +link.dataset.line); }
  });

  // "No module named 'x'": offer the package that provides it.
  var MODULE_PACKAGES = { cv2: "opencv-python", PIL: "pillow", bs4: "beautifulsoup4", yaml: "pyyaml", sklearn: "scikit-learn",
    dotenv: "python-dotenv", dateutil: "python-dateutil", serial: "pyserial", psycopg2: "psycopg2-binary", Crypto: "pycryptodome",
    telegram: "python-telegram-bot", discord: "discord.py", docx: "python-docx", jwt: "pyjwt", attr: "attrs" };
  var POPULAR_NAMES = {};
  function offerMissingModule() {
    if (typeof POPULAR !== "undefined") { POPULAR.forEach(function (group) { group[1].forEach(function (item) { POPULAR_NAMES[item[0]] = true; }); }); }
    var match = /ModuleNotFoundError: No module named '([A-Za-z0-9_]+)/.exec($("out-body").textContent);
    if (!match) { return; }
    var name = MODULE_PACKAGES[match[1]] || match[1];
    var note = el("div", "note"), button = el("button", "small primary", "Install " + name);
    note.appendChild(document.createTextNode(MODULE_PACKAGES[match[1]] || POPULAR_NAMES[match[1]]
      ? "The module \u201C" + match[1] + "\u201D is not installed. "
      : "The module \u201C" + match[1] + "\u201D was not found. If it is your own file, check its name and folder. If it is a package from pypi.org: "));
    button.addEventListener("click", function () { pip("install", name); });
    note.appendChild(button);
    $("out-body").appendChild(note);
    $("out-body").scrollTop = $("out-body").scrollHeight;
  }

  // A file named like one of Python's own modules (random.py, string.py...) is imported instead
  // of that module, which ends in a confusing error. Say what happened and how to fix it.
  function explainShadowedModule() {
    var text = $("out-body").textContent;
    var match = /partially initialized module '([A-Za-z0-9_]+)'|module '([A-Za-z0-9_]+)' has no attribute/.exec(text);
    if (!match) { return; }
    var name = match[1] || match[2];
    // Only for Python's own modules and well-known packages: your own utils.py missing a
    // function gives the same error and is a different problem.
    var known = (info.stdlib || []).indexOf(name) >= 0 || POPULAR_NAMES[name] || MODULE_PACKAGES[name] ||
      ["numpy", "pandas", "requests", "flask", "matplotlib", "pygame"].indexOf(name) >= 0;
    if (!known) { return; }
    // Only when the traceback shows the user's own file of that name, not a library's.
    var own = new RegExp('File "([^"\\n]*[\\/])?' + name + '\\.py"').exec(text);
    if (!own || /[\\/](lib|site-packages|dist-packages)[\\/]/.test(own[0])) { return; }
    var note = el("div", "note");
    note.appendChild(document.createTextNode("Your file " + name + ".py has the same name as Python\u2019s own \u201C" + name +
      "\u201D module, so Python imported your file instead of it. Rename your file (for example my_" + name +
      ".py) with \u22EF in the files list."));
    $("out-body").appendChild(note);
    $("out-body").scrollTop = $("out-body").scrollHeight;
  }

  function stop() {
    if (running) { post("/api/kill", { id: running.id }).catch(fail); }
  }

  function makeGrid(columns, rows) {
    var scroll = el("div", "table-scroll"), table = el("table", "grid"), head = el("tr");
    columns.forEach(function (name) { head.appendChild(el("th", "", name)); });
    table.appendChild(head);
    rows.forEach(function (row) {
      var tr = el("tr");
      row.forEach(function (cell) {
        var real = cell && typeof cell === "object";   // 2.0: sent as text, or it would show as 2
        tr.appendChild(cell === null ? el("td", "null", "NULL") : el("td", real || typeof cell === "number" ? "num" : "", String(real ? cell.number : cell)));
      });
      table.appendChild(tr);
    });
    // Long values are cut short to keep the table readable: a tap shows one in full.
    table.addEventListener("click", function (event) {
      var cell = event.target.closest ? event.target.closest("td") : null;
      if (cell) { cell.classList.toggle("open"); }
    });
    scroll.appendChild(table);
    return scroll;
  }

  // Look inside a SQLite database file: its tables, then the rows of one.
  function showDb(path, table) {
    if (running || starting) { toast("Stop the running program first."); return; }
    get("/api/db?path=" + q(path) + (table ? "&table=" + q(table) : "")).then(function (data) {
      clearOutput();
      var body = $("out-body");
      $("out-title").textContent = baseName(path);
      if (!table) {
        setStatus(data.tables.length + (data.tables.length === 1 ? " table" : " tables"), "ok");
        if (!data.tables.length) { body.appendChild(el("div", "note", "This database has no tables yet. Run a .sql file with CREATE TABLE.")); }
        data.tables.forEach(function (item) {
          var row = el("button", "db-table");
          row.appendChild(el("span", "tname", item.name));
          row.appendChild(el("span", "tcount", item.rows === null ? "" : item.rows + (item.rows === 1 ? " row" : " rows")));
          row.addEventListener("click", function () { showDb(path, item.name); });
          body.appendChild(row);
        });
      } else {
        setStatus(data.table, "ok");
        var back = el("button", "small", "\u2190 Tables");
        back.addEventListener("click", function () { showDb(path); });
        body.appendChild(back);
        body.appendChild(el("div", "schema", data.schema.map(function (c) { return c.name + " " + (c.type || "") + (c.pk ? " PRIMARY KEY" : ""); }).join("\n")));
        body.appendChild(makeGrid(data.columns, data.rows));
        body.appendChild(el("div", "note", data.rows.length + (data.more ? "+ rows (first " + data.rows.length + " shown)" : data.rows.length === 1 ? " row" : " rows")));
      }
      showOutput(true);
      body.scrollTop = 0;
    }).catch(fail);
  }

  // Like a database app: the tables you asked for, and errors. Statements that only did their
  // job (CREATE, INSERT...) are counted in one line instead of each getting an "OK".
  function renderSql(result) {
    clearOutput();
    $("out-title").textContent = "SQL";
    var body = $("out-body"), failed = false, quiet = [], changed = 0;
    result.results.forEach(function (item) {
      if (!item.error && !item.columns) {
        if (item.sql) { quiet.push(item.sql.replace(/\s+/g, " ")); }
        var count = /(\d+) rows? changed/.exec(item.message || "");
        if (count) { changed += parseInt(count[1], 10); }
        var more = /^(\d+) more statements? ran OK/.exec(item.message || "");
        if (more) { for (var i = 0; i < parseInt(more[1], 10); i++) { quiet.push(""); } }
        return;
      }
      var block = el("div", "sql-block");
      var shown = el("div", "sql-text", item.sql.replace(/\s+/g, " "));
      shown.addEventListener("click", function () { shown.classList.toggle("open"); });
      if (item.sql) { block.appendChild(shown); }
      if (item.error) {
        failed = true;
        block.appendChild(el("div", "sql-error", "Error: " + item.error));
      } else {
        block.appendChild(makeGrid(item.columns, item.rows));
        block.appendChild(el("div", "note", item.rows.length + (item.more ? "+ rows (first " + item.rows.length + " shown)" : item.rows.length === 1 ? " row" : " rows")));
      }
      body.appendChild(block);
    });
    if (quiet.length) {
      var line = el("div", "sql-ok", "\u2713 " + quiet.length + (quiet.length === 1 ? " statement" : " statements") + " ran" +
        (changed ? ", " + changed + (changed === 1 ? " row" : " rows") + " changed" : "") + (quiet.filter(Boolean).length ? "  (tap to list)" : ""));
      var list = el("div", "sql-list");
      list.hidden = true;
      quiet.filter(Boolean).forEach(function (text) { list.appendChild(el("div", "sql-text", text)); });
      line.addEventListener("click", function () { list.hidden = !list.hidden; });
      body.insertBefore(list, body.firstChild);
      body.insertBefore(line, body.firstChild);
    }
    if (!result.results.length) { body.appendChild(el("div", "note", "Nothing to run: the file has no SQL statements.")); }
    body.appendChild(el("div", "note", "Database file: " + result.database));
    setStatus(failed ? "stopped at the first error" : "done", failed ? "bad" : "ok");
    showOutput(true);
    body.scrollTop = failed ? body.scrollHeight : 0;
  }


  // Files a program may import or include: their last edits must be on disk before it runs.
  function saveOthers(except) {
    return Promise.all(tabs.filter(function (tab) { return tab !== except && tab.doc.getValue() !== tab.saved; })
      .map(function (tab) { return saveNow(tab); }));
  }

  // options (from a lab test): {args, stdin} for this one run. The arguments are not kept, and
  // the input is sent as if typed, followed by end of input.
  function run(options) {
    if (running) { stop(); return; }
    var once = options && typeof options.args === "string" ? options : null;
    if (starting) { return; }
    if (!active) { toast("Open a file first."); return; }
    var tab = active, text;
    runDir = parentOf(tab.path);
    clearTimeout(tab.timer);
    starting = true;
    var slow = setTimeout(function () { toast("Working on it\u2026"); }, 1500);   // a long SQL query shows nothing until its end
    var began = function () { starting = false; clearTimeout(slow); };
    // Queued behind any save of this file that is still on its way.
    tab.chain = (tab.chain || Promise.resolve()).then(function () { return saveOthers(tab); }).then(function () {
      text = tab.doc.getValue();
      var only = extOf(tab.path) === "sql" && tab === active && cm.somethingSelected() ? cm.getSelection() : "";
      return post("/api/run", { path: tab.path, text: text, crlf: tab.crlf, stamp: tab.stamp, args: once ? once.args : runArgs[tab.path] || "", only: only });
    }).then(function (answer) {
      began();
      markSaved(tab, text, answer.stamp);
      if (answer.open) {
        var address = answer.open;
        // Inside the PocketCode app a plain navigation is handed to the phone's browser.
        if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
        toast("Opened in the browser");
      } else if (answer.sql) {
        renderSql(answer.sql);
      } else {
        var shownArgs = once ? once.args : runArgs[tab.path];
        follow(answer.id, baseName(tab.path) + (shownArgs ? " " + shownArgs : ""));
        if (once && once.stdin) {
          appendText(once.stdin.replace(/\n?$/, "\n"), "echo");
          // In a terminal, end of input after an unfinished line only hands over that line: a
          // second one is needed before the program sees the end.
          var unfinished = once.stdin.slice(-1) !== "\n";
          post("/api/stdin", { id: answer.id, text: once.stdin }).then(function () {
            return post("/api/stdin", { id: answer.id, eof: true });
          }).then(function () {
            if (unfinished) { return post("/api/stdin", { id: answer.id, eof: true }); }
          }).catch(function () { /* the program may already have ended */ });
        } else if (once) {
          post("/api/stdin", { id: answer.id, eof: true }).catch(function () {});
        }
      }
    }).catch(function (error) {
      began();
      if (error.status === 409) { keepDraft(tab); conflict(tab); return; }
      fail(error);
      saveNow(tab);   // the run did not happen, the edit must still reach the disk
    });
  }
  // The arguments stay with the file until they are changed or emptied.
  function runWithArguments() {
    if (!active) { toast("Open a file first."); return; }
    if (running || starting) { toast("Stop the running program first."); return; }
    var path = active.path;
    ask("Arguments for " + baseName(path) + "\n(empty for none)", runArgs[path] || "").then(function (value) {
      if (value == null || !active || active.path !== path) { return; }
      if (value.trim()) { runArgs[path] = value.trim(); } else { delete runArgs[path]; }
      remember();
      run();
    });
  }
  var starting = false;

  $("btn-run").addEventListener("click", function () { run(); });
  $("btn-output").addEventListener("click", function () { showOutput($("output").hidden); });
  $("out-close").addEventListener("click", function () { showOutput(false); });
  $("out-size").addEventListener("click", function () { $("output").classList.toggle("tall"); cm.refresh(); });
  $("out-stop").addEventListener("click", stop);
  $("stdin-eof").addEventListener("click", function () {
    if (!running) { return; }
    appendText("(end of input)\n", "echo");
    post("/api/stdin", { id: running.id, eof: true }).catch(fail);
  });
  // Buttons here must not take the focus, or the keyboard closes on every tap.
  ["out-bar", "out-input", "pip-form"].forEach(function (id) {
    $(id).addEventListener("mousedown", function (event) { if (event.target.tagName === "BUTTON") { event.preventDefault(); } });
  });
  $("out-input").addEventListener("submit", function (event) {
    event.preventDefault();
    if (!running) { return; }
    var text = $("stdin").value;
    $("stdin").value = "";
    appendText(text + "\n", "echo");
    post("/api/stdin", { id: running.id, text: text + "\n" }).catch(fail);
  });

  // ------------------------------------------------------------------ files drawer

  function shade(on, onTap) {
    $("shade").hidden = !on;
    $("shade").onclick = on ? onTap : null;
  }
  function openDrawer() {
    closeMenu();
    $("drawer").hidden = false;
    shade(true, closeDrawer);
    loadDir(dir);
  }
  function closeDrawer() { $("drawer").hidden = true; shade(false); }
  $("dialog-input").addEventListener("input", function () {
    // Typing a name with a known ending picks that language in the dropdown.
    var select = $("dialog-select"), ext = extOf(this.value);
    if (!select.hidden && LANGUAGE_NAME[ext]) { select.value = ext; }
  });

  function sizeText(bytes) {
    return bytes < 1024 ? bytes + " B" : bytes < 1048576 ? Math.round(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
  }
  function loadDir(path) {
    return get("/api/tree?path=" + q(path)).then(function (listing) {
      dir = listing.path;
      remember();
      $("dir-path").textContent = dir ? "projects/" + dir : "projects";
      $("dir-up").style.visibility = dir ? "visible" : "hidden";
      var list = $("file-list");
      list.textContent = "";
      if (!listing.entries.length) { list.appendChild(el("div", "empty-note", "This folder is empty.\nTap + File to start.")); }
      listing.entries.forEach(function (entry) {
        var row = el("div", "entry"), full = join(dir, entry.name);
        var name = el("button", "name" + (entry.dir ? " dir" : ""), (entry.dir ? "▸ " : "") + entry.name);
        var more = el("button", "more", "⋯");
        more.setAttribute("aria-label", "More for " + entry.name);
        name.addEventListener("click", function () {
          if (entry.dir) { loadDir(full); }
          else if (/\.(db|sqlite|sqlite3)$/i.test(entry.name)) { closeDrawer(); showDb(full); }
          else { openFile(full).then(function (tab) { if (tab) { closeDrawer(); cm.focus(); } }); }
        });
        more.addEventListener("click", function (event) { entryMenu(event, full, entry); });
        row.appendChild(name);
        if (!entry.dir) { row.appendChild(el("span", "size", sizeText(entry.size))); }
        row.appendChild(more);
        list.appendChild(row);
      });
    }).catch(function (error) {
      if (path) { return loadDir(""); }
      fail(error);
    });
  }

  function newItem(isDir, language) {
    var lastLanguage = language ||
      (active && /^(py|js|sql|html|c|cpp|sh)$/.test(extOf(active.path)) ? extOf(active.path) : "py");
    var question = isDir ? ask("New folder name", "") : openDialog("New file: pick the language, then a name", "main." + lastLanguage, true, "Create", {
      list: LANGUAGES, value: lastLanguage,
      onchange: function () {   // keep the name's ending in step with the language
        var input = $("dialog-input"), stem = input.value.trim().replace(/\.[A-Za-z0-9]+$/, "") || "main";
        input.value = stem + "." + this.value;
        input.focus();
        try { input.setSelectionRange(0, stem.length); } catch (e) { /* ignore */ }
      }
    });
    question.then(function (name) {
      if (!name) { return; }
      if (!isDir && !/\.[A-Za-z0-9]+$/.test(name)) { name += "." + $("dialog-select").value; }   // "main" -> "main.py"
      var path = join(dir, name.replace(/^\/+/, ""));
      // The folder on screen may have been deleted elsewhere: do not quietly bring it back.
      get("/api/tree?path=" + q(dir)).catch(function () {
        dir = "";
        loadDir("");
        throw new Error("That folder no longer exists. Showing the top folder: try again there.");
      }).then(function () {
        return post("/api/new", { path: path, dir: isDir });
      }).then(function (made) {
        if (isDir) { return loadDir(dir); }
        closeDrawer();
        dropDraft(made.path);   // left from a deleted file of the same name
        var starter = TEMPLATES[extOf(made.path)];
        var filled = starter ? post("/api/file", { path: made.path, text: starter }) : Promise.resolve();
        return filled.then(function () { return openFile(made.path); }).then(function () {
          cm.setCursor(cm.lineCount(), 0);
          cm.focus();
        });
      }).catch(fail);
    });
  }

  // Starter text for new files, so a new file runs right away.
  var TEMPLATES = {
    py: 'print("Hello from Python")\n',
    js: 'console.log("Hello from JavaScript");\n',
    sh: '#!/bin/sh\necho "Hello from the shell"\n',
    sql: "CREATE TABLE IF NOT EXISTS people (\n    id INTEGER PRIMARY KEY,\n    name TEXT NOT NULL\n);\n\nINSERT INTO people (name) VALUES ('Ada'), ('Linus');\n\nSELECT * FROM people;\n",
    html: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>My page</title>\n  <style>\n    body { font-family: sans-serif; margin: 2rem; }\n  </style>\n</head>\n<body>\n  <h1>Hello</h1>\n  <script>\n    console.log("page loaded");\n  </script>\n</body>\n</html>\n',
    c: '#include <stdio.h>\n\nint main(void) {\n    printf("Hello from C\\n");\n    return 0;\n}\n',
    cpp: '#include <iostream>\n\nint main() {\n    std::cout << "Hello from C++" << std::endl;\n    return 0;\n}\n',
    json: "{\n  \n}\n"
  };

  function retarget(oldPath, newPath) {
    tabs.forEach(function (tab) {
      if (tab.path === oldPath) { tab.path = newPath; if (tab === active) { cm.setOption("mode", MODES[extOf(newPath)] || null); } }
      else if (tab.path.lastIndexOf(oldPath + "/", 0) === 0) { tab.path = newPath + tab.path.slice(oldPath.length); }
    });
    [places, runArgs].forEach(function (kept) {   // the cursor and the arguments go along
      Object.keys(kept).forEach(function (path) {
        if (path !== oldPath && path.lastIndexOf(oldPath + "/", 0) !== 0) { return; }
        kept[newPath + path.slice(oldPath.length)] = kept[path];
        delete kept[path];
      });
    });
    if (active) {   // its ending, and so its language, may be another one now
      showKind(active.path);
      scheduleCheck(active);
    }
    renderTabs();
    remember();
  }
  function forget(path) {
    // A new file of the same name starts fresh.
    [places, runArgs].forEach(function (kept) {
      Object.keys(kept).forEach(function (name) {
        if (name === path || name.lastIndexOf(path + "/", 0) === 0) { delete kept[name]; }
      });
    });
    remember();
    tabs.filter(function (tab) { return tab.path === path || tab.path.lastIndexOf(path + "/", 0) === 0; }).forEach(function (tab) {
      clearTimeout(tab.timer);
      tab.saved = tab.doc.getValue();   // nothing left to save
      closeTab(tab);
    });
  }
  function previewAddress(path) {
    return location.protocol + "//" + location.hostname + ":" + (info.previewPort || 8082) + "/" + path.split("/").map(q).join("/");
  }
  function entryMenu(event, path, entry) {
    event.stopPropagation();
    var items = [
      ["Rename", function () {
        ask("Rename to", entry.name).then(function (name) {
          if (!name || name === entry.name) { return; }
          var wait = tabs.filter(function (t) { return t.path === path || t.path.lastIndexOf(path + "/", 0) === 0; }).map(function (t) { return saveNow(t); });
          Promise.all(wait).then(function (saved) {
            if (saved.indexOf(false) >= 0) { throw new Error("Could not save the file, so it was not renamed."); }
            return post("/api/rename", { from: path, to: join(parentOf(path), name) });
          }).then(function (done) { retarget(path, done.path); return loadDir(dir); }).catch(fail);
        });
      }],
      ["Delete", function () {
        confirmBox("Delete " + entry.name + (entry.dir ? " and everything in it?" : "?") + "\nThis cannot be undone.", "Delete").then(function (yes) {
          if (!yes) { return; }
          // Let a save that is on its way finish first, or it would bring the file back.
          var inside = tabs.filter(function (t) { return t.path === path || t.path.lastIndexOf(path + "/", 0) === 0; });
          inside.forEach(function (t) { clearTimeout(t.timer); t.gone = true; });
          Promise.all(inside.map(function (t) { return t.chain; })).then(function () {
            return post("/api/delete", { path: path });
          }).then(function () { forget(path); return loadDir(dir); }).catch(function (error) {
            inside.forEach(function (t) { t.gone = false; });
            fail(error);
          });
        });
      }, "danger-text"]
    ];
    items.splice(1, 0, ["Move…", function () {
      ask("Move to which folder?\n(empty for the top folder)", parentOf(path)).then(function (folder) {
        if (folder == null) { return; }
        folder = folder.replace(/^\/+|\/+$/g, "");
        if (folder === parentOf(path)) { return; }
        var wait = tabs.filter(function (t) { return t.path === path || t.path.lastIndexOf(path + "/", 0) === 0; }).map(function (t) { return saveNow(t); });
        Promise.all(wait).then(function (saved) {
          if (saved.indexOf(false) >= 0) { throw new Error("Could not save the file, so it was not moved."); }
          return post("/api/rename", { from: path, to: join(folder, entry.name) });
        }).then(function (done) { retarget(path, done.path); toast("Moved to " + (folder || "the top folder")); return loadDir(dir); }).catch(fail);
      });
    }]);
    if (!entry.dir) {
      items.splice(1, 0, ["Duplicate", function () {
        var open = tabs.filter(function (t) { return t.path === path; })[0];
        saveNow(open).then(function (saved) {
          if (!saved) { throw new Error("Could not save the file, so it was not duplicated."); }
          return post("/api/copy", { path: path });
        })
          .then(function (done) { return loadDir(dir).then(function () { return openFile(done.path); }); }).catch(fail);
      }]);
    }
    if (entry.dir) {
      items.unshift(["Download as zip", function () { download("/zip/" + path); }]);
    }
    if (!entry.dir) {
      items.unshift(["Download to phone", function () { download("/download/" + path); }]);
    }
    if (!entry.dir && /\.(html?|svg|png|jpe?g|gif|pdf|txt|json|csv)$/i.test(entry.name)) {
      items.unshift(["Open in browser", function () {
        saveOthers(null).then(function () {
          var address = previewAddress(path);
          if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
        });
      }]);
    }
    showMenu(items, event.currentTarget);
  }

  $("btn-files").addEventListener("click", function (event) { event.stopPropagation(); openDrawer(); });
  $("drawer-close").addEventListener("click", closeDrawer);
  $("dir-up").addEventListener("click", function () { loadDir(parentOf(dir)); });
  $("new-file").addEventListener("click", function () { newItem(false); });
  $("new-folder").addEventListener("click", function () { newItem(true); });
  $("empty-new").addEventListener("click", function () { newItem(false); });
  $("import-file").addEventListener("click", function () { $("import-input").click(); });
  $("import-input").addEventListener("change", function () {
    var files = Array.prototype.slice.call(this.files || []), target = dir, chain = Promise.resolve(), done = 0, failed = [];
    this.value = "";
    files.forEach(function (file) {
      chain = chain.then(function () {
        if (file.size > 8 * 1024 * 1024) { throw new Error(file.name + " is too large (over 8 MB)."); }
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(String(reader.result).split(",")[1] || ""); };
          reader.onerror = function () { reject(new Error("Could not read " + file.name)); };
          reader.readAsDataURL(file);
        }).then(function (data) { return post("/api/upload", { path: join(target, file.name), data: data }); }).then(function () { done++; });
      }).catch(function (error) { failed.push(error.message); });   // the others still go on
    });
    chain.then(function () {
      var text = done + (done === 1 ? " file imported" : " files imported");
      if (failed.length) { toast((done ? text + ". " : "") + "Not imported: " + failed.join(" "), true); }
      else if (done) { toast(text); }
      loadDir(dir);
    });
  });

  // ------------------------------------------------------------------ menus

  function showMenu(items, anchor) {
    var menu = $("menu");
    menu.textContent = "";
    items.forEach(function (item) {
      if (!item) { menu.appendChild(el("div", "sep")); return; }
      var button = el("button", item[2] || "", item[0]);
      button.addEventListener("click", function () { closeMenu(); item[1](); });
      menu.appendChild(button);
    });
    var box = anchor.getBoundingClientRect(), high = window.innerHeight, wide = window.innerWidth;
    menu.style.top = menu.style.bottom = menu.style.left = menu.style.right = "auto";
    if (box.top > high / 2) {   // anchor near the bottom (key row): open upwards
      menu.style.bottom = Math.max(8, high - box.top + 4) + "px";
      menu.style.maxHeight = Math.max(120, box.top - 16) + "px";
    } else {
      menu.style.top = Math.max(8, box.bottom + 4) + "px";
      menu.style.maxHeight = Math.max(120, high - box.bottom - 16) + "px";
    }
    if (box.left < wide / 2) { menu.style.left = Math.max(8, Math.min(box.left, wide - 230)) + "px"; } else { menu.style.right = "8px"; }
    menu.hidden = false;
    setTimeout(function () { document.addEventListener("click", closeMenu, { once: true }); }, 0);
  }
  // Tapping a menu item must not take focus from the editor (the keyboard would close).
  $("menu").addEventListener("mousedown", function (event) { event.preventDefault(); });
  function closeMenu() { $("menu").hidden = true; }

  // ------------------------------------------------------------------ settings and tools
  // One calm screen instead of a long menu: the look of the editor at the top, then tools.
  function tools() {
    var list = [
      ["pip", "Python packages", "Install libraries from pypi.org", openPackages],
      [">>>", "Python console", "Try Python one line at a time", function () { startConsole("python"); }],
      ["$", "Run a command", "ls, git, pip, python -m ...", runCommand],
      ["lab", "Pocket Labs", "Lessons and activities on PocketLearn", function () {
        var address = (info.learnUrl || "https://pocketlearn.vercel.app") + "/labs";
        if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
      }],
      ["zip", "Back up all files", "Save all projects to the phone as a .zip", function () { download("/zip/"); }],
      ["?", "Help", "Update, start, fix problems, what each button does", showHelp]
    ];
    // On small phones these two buttons are not in the top bar (see app.css).
    if (window.matchMedia && window.matchMedia("(max-width: 419px)").matches) {
      list.unshift(["+", "New file", "Pick a language and a name", function () { newItem(false); }],
        [">_", "Output", "Show the last program's output", function () { showOutput(true); }]);
    }
    return list;
  }
  function openSettings() {
    closeMenu();
    var box = $("tool-list");
    box.textContent = "";
    tools().forEach(function (tool) {
      var button = el("button", "tool");
      button.type = "button";
      button.appendChild(el("span", "tool-mark", tool[0]));
      var text = el("span", "tool-text");
      text.appendChild(el("span", "tool-name", tool[1]));
      text.appendChild(el("span", "tool-note", tool[2]));
      button.appendChild(text);
      button.appendChild(el("span", "tool-go", "\u203A"));
      button.addEventListener("click", function () { closeSettings(); tool[3](); });
      box.appendChild(button);
    });
    showLook();
    $("settings").hidden = false;
  }
  function closeSettings() { $("settings").hidden = true; cm.refresh(); }
  function showLook() {
    $("font-size").textContent = String(fontSize);
    $("theme-dark").className = light ? "" : "on";
    $("theme-light").className = light ? "on" : "";
  }
  $("btn-settings").addEventListener("click", function (event) { event.stopPropagation(); openSettings(); });
  $("settings-close").addEventListener("click", closeSettings);
  $("font-down").addEventListener("click", function () { fontSize = Math.max(10, fontSize - 1); applyFontSize(); remember(); showLook(); });
  $("font-up").addEventListener("click", function () { fontSize = Math.min(24, fontSize + 1); applyFontSize(); remember(); showLook(); });
  $("theme-dark").addEventListener("click", function () { light = false; applyTheme(); remember(); showLook(); });
  $("theme-light").addEventListener("click", function () { light = true; applyTheme(); remember(); showLook(); });
  $("out-copy").addEventListener("click", function () { copyText($("out-body").innerText); });
  $("find-all").addEventListener("click", function () { closeFind(); searchFiles(); });
  $("btn-new").addEventListener("click", function () { closeMenu(); newItem(false); });
  $("btn-find").addEventListener("click", function () {
    closeMenu();
    if (!active) { searchFiles(); return; }
    if ($("find").hidden) { openFind(); } else { closeFind(); }
  });

  // ---- find and replace bar
  function matches(needle, most) {
    var found = [], hit;
    if (!needle) { return found; }
    var finder = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), text = cm.getValue();
    while ((hit = finder.exec(text)) && found.length < (most || 5000)) { found.push(hit.index); }
    return found;
  }
  function findStep(direction) {
    var needle = $("find-text").value, found = matches(needle);
    if (!found.length) { $("find-count").textContent = needle ? "0" : ""; return false; }
    var from = cm.indexFromPos(cm.getCursor(direction > 0 ? "to" : "from")), index;
    if (direction > 0) {
      index = 0;
      while (index < found.length && found[index] < from) { index++; }
      if (index === found.length) { index = 0; }
    } else {
      index = found.length - 1;
      while (index >= 0 && found[index] >= from) { index--; }
      if (index < 0) { index = found.length - 1; }
    }
    cm.setSelection(cm.posFromIndex(found[index]), cm.posFromIndex(found[index] + needle.length));
    cm.scrollIntoView(null, 80);
    $("find-count").textContent = (index + 1) + "/" + found.length;
    return true;
  }
  function openFind() {
    if (!active) { return; }
    var selected = cm.getSelection();
    $("find").hidden = false;
    if (selected && selected.indexOf("\n") < 0) { $("find-text").value = selected; }
    cm.refresh();
    $("find-text").focus();
    $("find-text").select();
    $("find-count").textContent = $("find-text").value ? String(matches($("find-text").value).length) : "";
  }
  function closeFind() { $("find").hidden = true; cm.refresh(); cm.focus(); }
  function replaceOne() {
    var needle = $("find-text").value;
    if (!needle) { return; }
    if (cm.getSelection().toLowerCase() === needle.toLowerCase()) { cm.replaceSelection($("replace-text").value); }
    findStep(1);
  }
  function replaceEvery() {
    var needle = $("find-text").value, found = matches(needle, 1e7), value = $("replace-text").value;
    if (!found.length) { return; }
    // One change for all of them: one each took 12 seconds for 20,000.
    var text = cm.getValue(), at = found[0], end = found[found.length - 1] + needle.length, parts = [];
    found.forEach(function (index) { parts.push(text.slice(at, index), value); at = index + needle.length; });
    var cursor = cm.getCursor(), scroll = cm.getScrollInfo();
    cm.operation(function () {
      cm.replaceRange(parts.join(""), cm.posFromIndex(found[0]), cm.posFromIndex(end));
      cm.setCursor(cursor);
    });
    cm.scrollTo(scroll.left, scroll.top);
    $("find-count").textContent = String(matches(needle).length);
    toast(found.length + (found.length === 1 ? " replacement" : " replacements"));
  }
  $("find-next").addEventListener("click", function () { findStep(1); });
  $("find-prev").addEventListener("click", function () { findStep(-1); });
  $("find-close").addEventListener("click", closeFind);
  $("replace-one").addEventListener("click", replaceOne);
  $("replace-all").addEventListener("click", replaceEvery);
  $("find-text").addEventListener("keydown", function (event) { if (event.key === "Enter") { event.preventDefault(); findStep(1); } });
  $("find-text").addEventListener("input", function () {
    $("find-count").textContent = this.value ? String(matches(this.value).length) : "";
  });
  // The buttons must not take focus from the text boxes (the keyboard would close).
  $("find").addEventListener("mousedown", function (event) { if (event.target.tagName === "BUTTON") { event.preventDefault(); } });

  // ---- edit actions (the pencil key): things that are fiddly with a finger
  function lineRange() {
    var from = cm.getCursor("from").line, to = cm.getCursor("to");
    var last = to.ch === 0 && to.line > from ? to.line - 1 : to.line;
    return { first: from, last: last };
  }
  function copyText(text) {
    var sorry = function () { toast("Could not copy. Long-press the text instead.", true); return false; };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { toast("Copied"); return true; }, sorry);
    }
    return Promise.resolve(sorry());
  }
  function selectedOrLine() {
    if (cm.somethingSelected()) { return cm.getSelection(); }
    return cm.getLine(cm.getCursor().line) + "\n";
  }
  function lineEnd(line) { return CodeMirror.Pos(line, cm.getLine(line).length); }
  function moveLines(direction) {
    var range = lineRange(), count = cm.lineCount();
    if ((direction < 0 && range.first === 0) || (direction > 0 && range.last >= count - 1)) { return; }
    cm.operation(function () {
      if (direction < 0) {
        var above = cm.getLine(range.first - 1);
        cm.replaceRange("", CodeMirror.Pos(range.first - 1, 0), CodeMirror.Pos(range.first, 0));
        cm.replaceRange("\n" + above, lineEnd(range.last - 1));
      } else {
        var below = cm.getLine(range.last + 1);
        cm.replaceRange("", lineEnd(range.last), lineEnd(range.last + 1));
        cm.replaceRange(below + "\n", CodeMirror.Pos(range.first, 0));
      }
      cm.setSelection(CodeMirror.Pos(range.first + direction, 0), lineEnd(range.last + direction));
    });
  }
  // Ready-made pieces of code: less typing on a phone keyboard.
  var SNIPPETS = {
    py: [
      ["for loop", "for i in range(10):\n    print(i)\n"],
      ["for each item", "for item in items:\n    print(item)\n"],
      ["while loop", "while condition:\n    pass\n"],
      ["if / elif / else", "if x > 0:\n    pass\nelif x == 0:\n    pass\nelse:\n    pass\n"],
      ["function", "def name(a, b):\n    return a + b\n"],
      ["class", "class Name:\n    def __init__(self, value):\n        self.value = value\n\n    def show(self):\n        print(self.value)\n"],
      ["try / except", "try:\n    pass\nexcept Exception as error:\n    print(\"Error:\", error)\n"],
      ["ask for a number", "number = int(input(\"Enter a number: \"))\n"],
      ["read a file", "with open(\"file.txt\", encoding=\"utf-8\") as f:\n    text = f.read()\n"],
      ["write a file", "with open(\"file.txt\", \"w\", encoding=\"utf-8\") as f:\n    f.write(\"hello\\n\")\n"],
      ["list comprehension", "squares = [n * n for n in range(10)]\n"],
      ["main block", "def main():\n    pass\n\n\nif __name__ == \"__main__\":\n    main()\n"]
    ],
    js: [
      ["function", "function name(a, b) {\n  return a + b;\n}\n"],
      ["arrow function", "const name = (a, b) => a + b;\n"],
      ["for loop", "for (let i = 0; i < 10; i++) {\n  console.log(i);\n}\n"],
      ["for each item", "for (const item of items) {\n  console.log(item);\n}\n"],
      ["if / else", "if (x > 0) {\n\n} else {\n\n}\n"],
      ["class", "class Name {\n  constructor(value) {\n    this.value = value;\n  }\n\n  show() {\n    console.log(this.value);\n  }\n}\n"],
      ["try / catch", "try {\n\n} catch (error) {\n  console.error(error);\n}\n"],
      ["fetch JSON", "const response = await fetch(url);\nconst data = await response.json();\n"]
    ],
    sql: [
      ["SELECT", "SELECT column1, column2\nFROM table_name\nWHERE condition\nORDER BY column1;\n"],
      ["INSERT", "INSERT INTO table_name (column1, column2)\nVALUES ('value1', 'value2');\n"],
      ["UPDATE", "UPDATE table_name\nSET column1 = 'value'\nWHERE id = 1;\n"],
      ["DELETE", "DELETE FROM table_name\nWHERE id = 1;\n"],
      ["CREATE TABLE", "CREATE TABLE table_name (\n    id INTEGER PRIMARY KEY,\n    name TEXT NOT NULL,\n    created TEXT DEFAULT CURRENT_TIMESTAMP\n);\n"],
      ["JOIN", "SELECT a.name, b.total\nFROM table_a AS a\nJOIN table_b AS b ON b.a_id = a.id;\n"],
      ["GROUP BY", "SELECT column1, COUNT(*) AS how_many\nFROM table_name\nGROUP BY column1\nHAVING COUNT(*) > 1;\n"]
    ],
    html: [
      ["page", "<!doctype html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>Page</title>\n</head>\n<body>\n\n</body>\n</html>\n"],
      ["link", "<a href=\"https://example.com\">text</a>\n"],
      ["image", "<img src=\"picture.png\" alt=\"description\">\n"],
      ["list", "<ul>\n  <li>one</li>\n  <li>two</li>\n</ul>\n"],
      ["table", "<table>\n  <tr><th>Name</th><th>Value</th></tr>\n  <tr><td>a</td><td>1</td></tr>\n</table>\n"],
      ["button with script", "<button id=\"go\">Tap me</button>\n<script>\n  document.getElementById(\"go\").addEventListener(\"click\", function () {\n    alert(\"Hello\");\n  });\n</script>\n"],
      ["form", "<form>\n  <label>Name <input name=\"name\"></label>\n  <button>Send</button>\n</form>\n"]
    ],
    c: [
      ["main", "#include <stdio.h>\n\nint main(void) {\n    printf(\"Hello\\n\");\n    return 0;\n}\n"],
      ["for loop", "for (int i = 0; i < 10; i++) {\n    printf(\"%d\\n\", i);\n}\n"],
      ["if / else", "if (x > 0) {\n\n} else {\n\n}\n"],
      ["read a number", "int number;\nscanf(\"%d\", &number);\n"],
      ["function", "int add(int a, int b) {\n    return a + b;\n}\n"],
      ["struct", "struct Point {\n    int x;\n    int y;\n};\n"]
    ]
  };
  var SNIPPET_KIND = { py: "py", js: "js", mjs: "js", cjs: "js", sql: "sql", html: "html", htm: "html", c: "c", cpp: "c", cc: "c", cxx: "c", h: "c", hpp: "c", hh: "c" };
  function snippetMenu(anchor) {
    var list = active && SNIPPETS[SNIPPET_KIND[extOf(active.path)]];
    if (!list) { toast("No snippets for this kind of file."); return; }
    showMenu(list.map(function (snippet) {
      return [snippet[0], function () {
        // Lines after the first get the indentation of the line the cursor is on.
        var indent = /^\s*/.exec(cm.getLine(cm.getCursor().line).slice(0, cm.getCursor().ch))[0];
        var text = snippet[1].replace(/\n$/, "").split("\n").join("\n" + indent);
        cm.replaceSelection(text + (cm.getCursor().ch === indent.length && !cm.somethingSelected() ? "\n" + indent : ""));
        cm.focus();
      }];
    }), anchor);
  }
  function shareFile() {
    if (!active) { return; }
    var text = cm.somethingSelected() ? cm.getSelection() : cm.getValue(), name = baseName(active.path);
    if (navigator.share) {
      navigator.share({ title: name, text: text }).catch(function (error) {
        if (error && error.name !== "AbortError") { copyText(text); }
      });
    } else if (window.PocketCodeApp && window.PocketCodeApp.share) {
      window.PocketCodeApp.share(name, text);   // the Android app: the phone's own share sheet
    } else {
      copyText(text);
    }
  }


  function editMenu(anchor) {
    if (!active) { return; }
    var sql = extOf(active.path) === "sql";
    showMenu((sql ? [["Create table\u2026", openTableForm]] : []).concat([
      ["Insert snippet\u2026", function () { setTimeout(function () { snippetMenu(anchor); }, 0); }],
      ["Run with arguments\u2026", runWithArguments],
      ["Format file", formatFile],
      ["Fix curly quotes and odd spaces", fixQuotes],
      ["Share\u2026", shareFile],
      ["Wrap long lines: " + (cm.getOption("lineWrapping") ? "on" : "off"), function () { cm.setOption("lineWrapping", !cm.getOption("lineWrapping")); remember(); }],
      null,
      ["Select all", function () { cm.execCommand("selectAll"); }],
      ["Copy", function () { copyText(selectedOrLine()); }],
      ["Cut", function () {
        var text = selectedOrLine();
        copyText(text).then(function (copied) { if (!copied) { return; } if (cm.somethingSelected()) { cm.replaceSelection(""); } else { cm.execCommand("deleteLine"); } });
      }],
      ["Paste", function () {
        var sorry = function () { toast("Long-press in the editor and choose Paste.", true); };
        if (!navigator.clipboard || !navigator.clipboard.readText) { sorry(); return; }
        navigator.clipboard.readText().then(function (text) { cm.replaceSelection(text); }, sorry);
      }],
      null,
      ["Duplicate line", function () {
        var r = lineRange(), text = cm.getRange(CodeMirror.Pos(r.first, 0), lineEnd(r.last));
        cm.replaceRange("\n" + text, lineEnd(r.last));
      }],
      ["Delete line", function () {
        var r = lineRange();
        cm.operation(function () { for (var i = r.first; i <= r.last; i++) { cm.setCursor(r.first, 0); cm.execCommand("deleteLine"); } });
      }],
      ["Move line up", function () { moveLines(-1); }],
      ["Move line down", function () { moveLines(1); }],
      null,
      ["Go to line…", function () {
        ask("Go to line (1 to " + cm.lineCount() + ")", String(cm.getCursor().line + 1)).then(function (value) {
          var line = parseInt(value, 10);
          if (line > 0 && active) { jumpTo(active.path, line); }
        });
      }]
    ]), anchor);
  }

  // ------------------------------------------------------------------ create table form (SQL)
  var SQL_TYPES = ["INTEGER", "TEXT", "REAL", "NUMERIC", "BLOB"];
  function sqlName(name) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : '"' + name.replace(/"/g, '""') + '"'; }
  function addColumnRow(column) {
    column = column || {};
    var row = el("div", "col-row"), top = el("div", "col-top"), flags = el("div", "col-flags");
    var name = el("input");
    name.type = "text"; name.placeholder = "column name"; name.value = column.name || "";
    name.autocapitalize = "off"; name.setAttribute("autocorrect", "off"); name.spellcheck = false; name.className = "col-name";
    var type = el("select", "col-type");
    SQL_TYPES.forEach(function (t) { var option = el("option", "", t); option.value = t; type.appendChild(option); });
    type.value = column.type || "TEXT";
    var remove = el("button", "x", "\u2715");
    remove.type = "button";
    remove.setAttribute("aria-label", "Remove column");
    remove.addEventListener("click", function () { row.parentNode.removeChild(row); tableSql(); });
    top.appendChild(name); top.appendChild(type); top.appendChild(remove);
    [["pk", "Primary key"], ["nn", "Not empty"], ["ai", "Auto number"], ["uq", "Unique"]].forEach(function (flag) {
      var label = el("label"), box = el("input");
      box.type = "checkbox"; box.className = "col-" + flag[0]; box.checked = !!column[flag[0]];
      label.appendChild(box); label.appendChild(document.createTextNode(flag[1]));
      flags.appendChild(label);
    });
    row.appendChild(top); row.appendChild(flags);
    row.addEventListener("input", tableSql);
    row.addEventListener("change", function (event) {
      // Auto number only exists for a whole-number primary key.
      if (event.target.className === "col-ai" && event.target.checked) { type.value = "INTEGER"; row.querySelector(".col-pk").checked = true; }
      tableSql();
    });
    $("table-cols").appendChild(row);
    return name;
  }
  function tableSql() {
    var table = $("table-name").value.trim(), columns = [], problem = "";
    Array.prototype.forEach.call(document.querySelectorAll("#table-cols .col-row"), function (row) {
      var name = row.querySelector(".col-name").value.trim();
      if (!name) { return; }
      columns.push({ name: name, type: row.querySelector(".col-type").value, pk: row.querySelector(".col-pk").checked,
        nn: row.querySelector(".col-nn").checked, ai: row.querySelector(".col-ai").checked, uq: row.querySelector(".col-uq").checked });
    });
    var keys = columns.filter(function (column) { return column.pk; }), seen = {};
    columns.forEach(function (column) { var low = column.name.toLowerCase(); if (seen[low]) { problem = "Two columns are called " + column.name + "."; } seen[low] = true; });
    if (!table) { problem = problem || "Give the table a name."; }
    if (!columns.length) { problem = problem || "Add at least one column with a name."; }
    if (keys.length > 1 && keys.some(function (column) { return column.ai; })) { problem = problem || "Auto number works with one primary key only."; }
    var lines = columns.map(function (column) {
      var line = "    " + sqlName(column.name) + " " + column.type;
      if (column.pk && keys.length === 1) { line += " PRIMARY KEY" + (column.ai ? " AUTOINCREMENT" : ""); }
      if (column.nn && !(column.pk && keys.length === 1)) { line += " NOT NULL"; }
      if (column.uq && !column.pk) { line += " UNIQUE"; }
      return line;
    });
    if (keys.length > 1) { lines.push("    PRIMARY KEY (" + keys.map(function (column) { return sqlName(column.name); }).join(", ") + ")"); }
    var text = "CREATE TABLE IF NOT EXISTS " + sqlName(table || "table_name") + " (\n" + lines.join(",\n") + "\n);";
    $("table-sql").textContent = problem ? problem : text;
    $("table-sql").className = problem ? "bad" : "";
    return problem ? null : text;
  }
  function openTableForm() {
    closeMenu();
    if (!active || extOf(active.path) !== "sql") { toast("Open a .sql file first."); return; }
    $("table-name").value = "";
    $("table-cols").textContent = "";
    addColumnRow({ name: "id", type: "INTEGER", pk: true, ai: true });
    addColumnRow({ name: "name", type: "TEXT", nn: true });
    tableSql();
    $("table-dialog").hidden = false;
    $("table-name").focus();
  }
  function closeTableForm() { $("table-dialog").hidden = true; cm.focus(); }

  // Back (the phone's Back button in the Android app, or Esc on a keyboard) closes the topmost
  // open thing. Returns false when nothing was open, so the app can go to the background.
  function goBack() {
    if (!$("menu").hidden) { closeMenu(); return true; }
    if (!$("dialog").hidden) { closeDialog(undefined); return true; }
    if (!$("table-dialog").hidden) { closeTableForm(); return true; }
    if (!$("packages").hidden) { $("packages").hidden = true; return true; }
    if (!$("settings").hidden) { closeSettings(); return true; }
    if (!$("drawer").hidden) { closeDrawer(); return true; }
    if (!$("find").hidden) { closeFind(); return true; }
    if (!$("output").hidden) { showOutput(false); return true; }
    return false;
  }
  window.pocketcodeBack = goBack;
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && goBack()) { event.preventDefault(); }
    // The browser's own search sees only the lines that are on screen.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f" && active
      && $("dialog").hidden && $("table-dialog").hidden && $("packages").hidden && $("settings").hidden && $("drawer").hidden) {
      event.preventDefault();
      openFind();
    }
  });
  $("table-add").addEventListener("click", function () { addColumnRow().focus(); tableSql(); });
  $("table-cancel").addEventListener("click", closeTableForm);
  $("table-name").addEventListener("input", tableSql);
  $("table-box").addEventListener("submit", function (event) {
    event.preventDefault();
    var text = tableSql();
    if (!text) { toast($("table-sql").textContent, true); return; }
    $("table-dialog").hidden = true;
    // At the end of the file, after a blank line, so it never lands inside another statement.
    var last = cm.lastLine(), end = CodeMirror.Pos(last, cm.getLine(last).length), value = cm.getValue();
    var lead = !value.trim() ? "" : (/\n\n$/.test(value) ? "" : (/\n$/.test(value) ? "\n" : "\n\n"));
    cm.replaceRange(lead + text + "\n", end);
    var from = cm.posFromIndex(cm.getValue().length - text.length - 1), to = cm.posFromIndex(cm.getValue().length - 1);
    cm.setSelection(from, to);
    cm.scrollIntoView(to, 60);
    if ($("table-run").checked) { run(); } else { cm.setCursor(to); cm.focus(); }
  });

  // Find text in every file of the projects folder; tap a result to open it there.
  function searchFiles() {
    var start = cm.somethingSelected() && cm.getSelection().indexOf("\n") < 0 ? cm.getSelection() : lastSearch;
    ask("Search in all files", start).then(function (text) {
      if (!text || !text.trim()) { return; }
      lastSearch = text;
      if (running || starting) { toast("Stop the running program first."); return; }
      Promise.all(tabs.map(function (tab) { return saveNow(tab); })).then(function () {
        return get("/api/search?q=" + q(text));
      }).then(function (answer) {
        clearOutput();
        showOutput(true);
        $("out-title").textContent = "Search";
        var count = answer.hits.length, names = answer.files || [];
        if (names.length) { $("out-body").appendChild(el("div", "note", "Files with this in their name")); }
        names.forEach(function (name) {
          var row = el("div", "hit");
          row.appendChild(el("span", "link", name));
          row.addEventListener("click", function () { openFile(name); });
          $("out-body").appendChild(row);
        });
        if (names.length && count) { $("out-body").appendChild(el("div", "note", "Lines")); }
        setStatus(count || names.length ? (count ? count + (answer.more ? "+" : "") + (count === 1 ? " line" : " lines") : names.length + (names.length === 1 ? " file" : " files")) : "nothing found", count || names.length ? "ok" : "bad");
        var body = $("out-body");
        answer.hits.forEach(function (hit) {
          var row = el("div", "hit");
          var link = el("span", "link", hit.path + ":" + hit.line);
          row.appendChild(link);
          row.appendChild(el("span", "hit-text", "  " + hit.text));
          row.addEventListener("click", function () { jumpTo(hit.path, hit.line); });
          body.appendChild(row);
        });
        if (answer.more) { body.appendChild(el("div", "note", "More matches exist. Search for something more specific to see them.")); }
        if (!count && !names.length) { body.appendChild(el("div", "note", "No file contains \u201c" + text + "\u201d.")); }
      }).catch(fail);
    });
  }
  var lastSearch = "";

  function formatFile() {
    if (!active) { return; }
    var tab = active, text = tab.doc.getValue();
    post("/api/format", { path: tab.path, text: text }).then(function (answer) {
      if (tab.doc.getValue() !== text) { return; }   // edited meanwhile
      if (answer.text === text) { toast("Already tidy"); return; }
      var cursor = tab.doc.getCursor();
      tab.doc.setValue(answer.text);
      tab.doc.setCursor(cursor);
      toast("Formatted");
    }).catch(fail);
  }

  var HELP = [
    ["\u25B6", "Runs the open file. It turns into a red stop button while the program runs."],
    ["\u2630", "Your files. Tap \u22EF next to a file to rename, move, delete or download it."],
    ["\uD83D\uDD0D", "Find and replace in the open file."],
    ["+", "New file. Pick its language from the list and give it a name."],
    ["Python \u25BE", "The language of the open file. Pick another to change it (hello.py becomes hello.js)."],
    ["\u2699", "Settings and tools: text size, light or dark, Python packages, console, backup."],
    [">_", "Shows or hides the output. Type input for a running program in the box at the bottom."]
  ];
  function showWelcome() {
    clearOutput();
    $("out-title").textContent = "Welcome";
    setStatus("");
    $("out-body").appendChild(el("div", "note", "Close this with \u2715. Help is under \u2699 any time."));
    HELP.forEach(function (line) {
      var row = el("div", "help-row");
      row.appendChild(el("span", "help-key", line[0]));
      row.appendChild(el("span", "help-text", line[1]));
      $("out-body").appendChild(row);
    });
    showOutput(true);
  }
  // Help: how to update, start, fix and install PocketCode (commands are typed in Termux), then
  // what each button does. A command the editor can safely run itself gets Run here; update,
  // start, stop and restart do not, because they stop or replace the editor running them.
  var SAFE_HERE = { "pocketcode status": 1, "pocketcode doctor": 1, "pocketcode selftest": 1 };
  function helpCommand(command) {
    var row = el("div", "help-cmd");
    row.appendChild(el("code", "", command));
    var copy = el("button", "small", "Copy");
    copy.type = "button";
    copy.addEventListener("click", function () { copyText(command); });
    row.appendChild(copy);
    if (SAFE_HERE[command]) {
      var here = el("button", "small primary", "Run here");
      here.type = "button";
      here.addEventListener("click", function () { startConsole("shell", command); });
      row.appendChild(here);
    }
    return row;
  }
  function helpSection(title, open, parts) {
    var box = el("details", "help-section");
    box.open = open;
    box.appendChild(el("summary", "", title));
    parts.forEach(function (part) {
      box.appendChild(typeof part === "string" ? el("p", "help-p", part) : part);
    });
    return box;
  }
  function appVersion() {   // apps before 0.2.0 cannot tell
    try { return window.PocketCodeApp && window.PocketCodeApp.version ? " \u00b7 App: " + window.PocketCodeApp.version() : ""; } catch (error) { return ""; }
  }
  function showHelp() {
    if (running || starting) { toast("Stop the running program first."); return; }
    clearOutput();
    $("out-title").textContent = "Help";
    setStatus("");
    var where = info.termux ? "Termux" : "a terminal";
    var body = $("out-body");
    body.appendChild(helpSection("Update PocketCode", true, [
      "Type this in " + where + ". It downloads the newest PocketCode, lists what is new and restarts the editor. Reload this page afterwards.",
      helpCommand("pocketcode update"),
      "Version: " + (info.version || "unknown") + appVersion()
    ]));
    body.appendChild(helpSection("Start, stop, restart", false, [
      info.termux ? "The PocketCode app starts the editor for you. If the page does not load, type these in Termux." : "Type these in a terminal.",
      helpCommand("pocketcode start"), helpCommand("pocketcode stop"), helpCommand("pocketcode restart"), helpCommand("pocketcode status"),
      "Another browser asks for the editor's key: this prints the address with the key. Open it there once; that browser keeps the key for this page only (clearing the site's data forgets it).",
      helpCommand("pocketcode url")
    ]));
    body.appendChild(helpSection("Something is wrong", false, [
      "Doctor checks Python, the languages and the editor: every line is PASS or FAIL, and a FAIL says how to fix it.",
      helpCommand("pocketcode doctor"),
      "Selftest runs every language through this editor. Paste its report when you ask someone for help.",
      helpCommand("pocketcode selftest"),
      "The editor's log is ~/.local/state/pocketcode/lite.log"
    ]));
    body.appendChild(helpSection("First install", false, info.termux ? [
      "On a new phone: install Termux from F-Droid (not the Play Store), open it and type these one by one.",
      helpCommand("pkg update -y && pkg install -y git"),
      helpCommand("git clone https://github.com/dnggr/pocketcode.git"),
      helpCommand("bash pocketcode/installer/install-termux.sh"),
      helpCommand("pocketcode start")
    ] : [
      "On Debian or Ubuntu (Windows: inside WSL2):",
      helpCommand("git clone https://github.com/dnggr/pocketcode.git"),
      helpCommand("bash pocketcode/installer/install-linux.sh"),
      helpCommand("pocketcode start")
    ]));
    body.appendChild(helpSection("The app and Pocket Labs", false, [
      "The PocketCode app gives the editor its own icon. Download it here, then open the file to install it:",
      helpCommand("https://github.com/dnggr/pocketcode/releases/download/apk-latest/pocketcode-launcher.apk"),
      "Pocket Labs: open a lab on PocketLearn and tap Open in PocketCode. Tap Check to run the tests. When they all pass, tap Back to PocketLearn to save it and get the next lab."
    ]));
    var rows = HELP.concat([
      ["\u270E", "First key of the bottom row: snippets, copy, paste, duplicate or move lines, go to a line."],
      ["\u21E5 \u21E4", "Indent and unindent. \u21E5 also accepts the highlighted suggestion."],
      ["Line numbers", "Tap one to select that line."],
      ["Errors", "A red bar shows a syntax error while you type. After a run, tap an underlined line in the error to jump to it."],
      [".sql", "Runs on a SQLite database file next to it with the same name. Select part of the file to run only that part. The + table key builds a CREATE TABLE for you."],
      [".html", "Opens in your browser. Keep that tab: it reloads by itself when you change the file."],
      ["Your files", info.root]
    ]).map(function (line) {
      var row = el("div", "help-row");
      row.appendChild(el("span", "help-key", line[0]));
      row.appendChild(el("span", "help-text", line[1]));
      return row;
    });
    body.appendChild(helpSection("What the buttons do", false, rows));
    $("output").classList.add("tall");
    showOutput(true);
  }

  // ---- Python console and one-off commands
  var lastCommand = saved.command || "";
  function workDir() { return active ? parentOf(active.path) : dir; }
  function startConsole(kind, command) {
    if (running || starting) { toast("Stop the current run first."); return; }
    runDir = workDir();
    starting = true;
    saveOthers(null).then(function () { return post("/api/console", { kind: kind, command: command || "", dir: runDir }); }).then(function (answer) {
      starting = false;
      follow(answer.id, kind === "python" ? "Python console" : command);
      if (kind === "python") { $("stdin").focus(); }
    }).catch(function (error) { starting = false; fail(error); });
  }
  function runCommand() {
    ask("Command to run in projects" + (workDir() ? "/" + workDir() : "") + "\n(for example: ls, git status, python -m pytest)", lastCommand).then(function (command) {
      if (!command) { return; }
      lastCommand = command;
      remember();
      startConsole("shell", command);
    });
  }

  // ------------------------------------------------------------------ packages

  var POPULAR = [
    ["Web and APIs", [
      ["requests", "Call web APIs and download pages"], ["httpx", "Modern HTTP client, sync and async"], ["flask", "Small web framework"],
      ["fastapi", "Fast API framework with type hints"], ["uvicorn", "Server that runs FastAPI apps"], ["django", "Full web framework"],
      ["beautifulsoup4", "Read and scrape HTML"], ["jinja2", "HTML templates"]
    ]],
    ["Data", [
      ["numpy", "Fast arrays and maths"], ["pandas", "Tables and data analysis"], ["matplotlib", "Charts and plots"],
      ["openpyxl", "Read and write Excel files"], ["pyyaml", "Read and write YAML"], ["sympy", "Algebra and calculus"]
    ]],
    ["Databases", [
      ["sqlalchemy", "SQL toolkit and ORM"], ["tinydb", "Tiny document database in one file"], ["redis", "Redis client"],
      ["pymongo", "MongoDB client"], ["psycopg2-binary", "PostgreSQL client"]
    ]],
    ["Tools", [
      ["jedi", "Smarter autocomplete in this editor"], ["pytest", "Write and run tests"], ["rich", "Colours and tables in the terminal"],
      ["tqdm", "Progress bars"], ["python-dotenv", "Load settings from a .env file"], ["pydantic", "Data validation"],
      ["click", "Build command line tools"], ["faker", "Fake names and data for testing"], ["pillow", "Open and edit images"],
      ["black", "Code formatter"], ["ruff", "Fast linter"]
    ]]
  ];
  var installed = null;
  var segment = "popular";
  var norm = function (name) { return name.toLowerCase().replace(/[-_.]+/g, "-"); };

  function pkgRow(name, description, version) {
    var row = el("div", "pkg"), infoBox = el("div", "info");
    infoBox.appendChild(el("div", "pname", name));
    infoBox.appendChild(el("div", "pdesc", description));
    row.appendChild(infoBox);
    if (version !== undefined) {
      var remove = el("button", "small", "Remove");
      remove.addEventListener("click", function () {
        confirmBox("Remove " + name + "?", "Remove").then(function (yes) { if (yes) { pip("uninstall", name); } });
      });
      if (!/^(pip|setuptools|wheel)$/.test(norm(name))) { row.appendChild(remove); }
    } else if (installed && installed[norm(name)]) {
      row.appendChild(el("span", "have", "✓ " + installed[norm(name)]));
    } else {
      var add = el("button", "small primary", "Install");
      add.addEventListener("click", function () { pip("install", name); });
      row.appendChild(add);
    }
    return row;
  }
  function renderPackages() {
    var list = $("package-list");
    list.textContent = "";
    $("seg-popular").classList.toggle("on", segment === "popular");
    $("seg-installed").classList.toggle("on", segment === "installed");
    if (segment === "popular") {
      POPULAR.forEach(function (group) {
        list.appendChild(el("div", "group-title", group[0]));
        group[1].forEach(function (item) { list.appendChild(pkgRow(item[0], item[1])); });
      });
    } else if (!installed) {
      list.appendChild(el("div", "empty-note", "Loading…"));
    } else {
      var names = Object.keys(installed).sort();
      list.appendChild(el("div", "group-title", names.length + " installed"));
      names.forEach(function (name) { list.appendChild(pkgRow(name, "version " + installed[name], installed[name])); });
    }
  }
  function loadInstalled() {
    return get("/api/packages").then(function (answer) {
      installed = {};
      answer.packages.forEach(function (p) { installed[norm(p.name)] = p.version; });
      renderPackages();
    }).catch(fail);
  }
  function openPackages() {
    $("packages").hidden = false;
    renderPackages();
    loadInstalled();
  }
  function pip(action, name) {
    if (running || starting) { toast("Wait for the current run to finish, or stop it."); return; }
    starting = true;
    post("/api/pip", { action: action, name: name }).then(function (answer) {
      starting = false;
      $("packages").hidden = true;
      follow(answer.id, (action === "install" ? "Installing " : "Removing ") + name, function (code) {
        installed = null;
        jediMissing = false;
        if (!$("packages").hidden) { loadInstalled(); }
        toast(code === 0 ? name + (action === "install" ? " installed" : " removed") : "That did not work. Read the output.", code !== 0);
      });
    }).catch(function (error) { starting = false; fail(error); });
  }
  $("packages-close").addEventListener("click", function () { $("packages").hidden = true; });
  $("seg-popular").addEventListener("click", function () { segment = "popular"; renderPackages(); });
  $("seg-installed").addEventListener("click", function () { segment = "installed"; renderPackages(); });
  $("pip-form").addEventListener("submit", function (event) {
    event.preventDefault();
    // "pip install requests" is what every guide says: take the name out of it.
    var name = $("pip-name").value.trim().replace(/^(python3?\s+-m\s+)?pip3?\s+install\s+/i, "");
    if (name) { $("pip-name").value = ""; pip("install", name); }
  });

  // ------------------------------------------------------------------ layout: stay above the on-screen keyboard

  function fit() {
    var view = window.visualViewport;
    var app = $("app");
    if (view) {
      app.style.height = view.height + "px";
      app.style.top = view.offsetTop + "px";
    }
    cm.refresh();
    if (cm.hasFocus()) { cm.scrollIntoView(null, 30); }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", fit);
    window.visualViewport.addEventListener("scroll", fit);
  }
  window.addEventListener("resize", fit);


  // ------------------------------------------------------------------ Pocket Labs

  // Activities from the PocketLearn site. The app opens the editor at #lab=<id> (from a
  // pocketcode://lab/<id> link); the server downloads the lab from PocketLearn itself, makes
  // labs/<id>/<file> once, and runs the lab's tests on Check. A lab's file shows the lab bar.
  var labs = {};
  var labShown = null;
  function labOf(path) {
    var m = /^labs\/([a-z0-9][a-z0-9-]{0,59})\/[^\/]+$/.exec(path || "");
    return m && (!labs[m[1]] || labs[m[1]].file === baseName(path)) ? m[1] : null;
  }
  function showLabBar() {
    var id = active ? labOf(active.path) : null;
    labShown = id && labs[id] ? id : null;
    $("lab-bar").hidden = !labShown;
    if (labShown) { $("lab-title").textContent = labs[labShown].title; }
    if (id && !labs[id] && labs[id] !== false) {
      labs[id] = false;   // asked once per page load
      post("/api/lab/info", { id: id }).then(function (answer) { labs[id] = answer.lab; showLabBar(); cm.refresh(); }).catch(function () {});
    }
    setTimeout(function () { cm.refresh(); }, 0);
  }
  function openLab(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(id)) { return; }
    // A link can arrive while something covers the editor.
    closeMenu(); closeDrawer(); $("settings").hidden = true; $("packages").hidden = true;
    toast("Getting the lab from PocketLearn…");
    post("/api/lab/open", { id: id }).then(function (answer) {
      labs[id] = answer.lab;
      return openFile(answer.path).then(function () {
        showLabBar();
        showLabTask(id);
        toast(answer.created ? "Lab ready: " + answer.path : "Opened your work on this lab");
      });
    }).catch(fail);
  }
  function labButton(text, primary, onTap) {
    var button = el("button", "small" + (primary ? " primary" : ""), text);
    button.addEventListener("click", onTap);
    return button;
  }
  function backToLearn(id, passed) {
    var address = labs[id].url + (passed ? "?result=pass" : "");
    // Inside the app a new window is handed to the phone's browser, where PocketLearn is signed in.
    if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
  }
  function showLabTask(id) {
    var lab = labs[id];
    if (!lab) { return; }
    if (running || starting) { return; }
    clearOutput();
    $("out-title").textContent = lab.title;
    setStatus("");
    var body = $("out-body");
    lab.brief.forEach(function (block) {
      if (block.type === "code") { body.appendChild(el("pre", "lab-code", block.text)); }
      else { body.appendChild(el("div", block.type === "tip" ? "lab-tip" : "lab-p", block.text.replace(/`/g, ""))); }
    });
    body.appendChild(el("div", "note", lab.tests.length + " test" + (lab.tests.length === 1 ? "" : "s") + ". Tap Check to run them."));
    // Hints come one at a time; how many were opened is kept per lab.
    var hintBox = el("div", "lab-hints");
    body.appendChild(hintBox);
    (function showHints() {
      hintBox.textContent = "";
      var shown = Math.min(hintsShown[id] || 0, lab.hints.length);
      lab.hints.slice(0, shown).forEach(function (hint, i) {
        hintBox.appendChild(el("div", "lab-tip", "Hint " + (i + 1) + ": " + hint));
      });
      if (shown < lab.hints.length) {
        hintBox.appendChild(labButton("Show a hint (" + (shown + 1) + " of " + lab.hints.length + ")", false, function () {
          hintsShown[id] = shown + 1;
          remember();
          showHints();
        }));
      }
    })();
    var row = el("div", "lab-done");
    row.appendChild(labButton("Open on PocketLearn", false, function () { backToLearn(id, false); }));
    row.appendChild(labButton("Start this lab over", false, function () { startLabOver(id); }));
    body.appendChild(row);
    body.scrollTop = 0;
    showOutput(true);
  }
  // The server keeps the file as it is as <file>.bak and writes the lab's starting code.
  function startLabOver(id) {
    if (running || starting) { toast("Stop the running program first."); return; }
    var name = labs[id].file;
    confirmBox("Start this lab over?\nYour " + name + " is kept as " + name + ".bak next to it, and the lab's starting code replaces it.", "Start over").then(function (go) {
      if (!go) { return; }
      var path = labFilePath(id);
      var tab = tabs.filter(function (t) { return t.path === path; })[0];
      return saveNow(tab).then(function (saved) {
        if (!saved) { throw new Error("Could not save your work first, so nothing was changed."); }
        return post("/api/lab/reset", { id: id });
      }).then(function (answer) {
        tab = tabs.filter(function (t) { return t.path === answer.path; })[0];
        if (tab) {
          tab.saved = answer.text;
          tab.stamp = answer.stamp || "";
          tab.doc.setValue(answer.text);   // Undo brings your code back too
          clearTimeout(tab.timer);
          markDirty(tab);
        }
        return openFile(answer.path).then(function () {
          if (answer.backup) { loadDir(dir).catch(function () {}); }
          toast(answer.backup ? "Started over. Your code is in " + baseName(answer.backup) : "Started over");
        });
      });
    }).catch(fail);
  }
  // Expected and actual output line by line, the first line that differs marked in both.
  function labDiff(expected, got) {
    var result = window.PocketDiff.compare(expected, got);
    var box = el("div", "lab-diff");
    if (!result.same) { box.appendChild(el("div", "diff-message", window.PocketDiff.message(result))); }
    [["diff-expected", "Expected", result.expected], ["diff-got", "Your program gave", result.got]].forEach(function (column) {
      var part = el("div", "diff-col " + column[0]);
      part.appendChild(el("div", "note", column[1]));
      if (!column[2].length) { part.appendChild(el("div", "diff-line", "(nothing)")); }
      column[2].forEach(function (text, i) {
        var line = el("div", "diff-line" + (i + 1 === result.line ? " bad" : ""));
        line.appendChild(el("span", "diff-no", String(i + 1)));
        line.appendChild(el("span", "diff-text", text === "" ? "\u23CE" : text));
        part.appendChild(line);
      });
      box.appendChild(part);
    });
    return box;
  }
  // Shell-quoted so the server's shlex.split gives back exactly these arguments.
  function quoteArgs(list) {
    return list.map(function (arg) { return "'" + String(arg).replace(/'/g, "'\\''") + "'"; }).join(" ");
  }
  // Always the lab's own file, even when another tab is open by now.
  function runLabTest(id, result) {
    if (running || starting) { toast("Stop the running program first."); return; }
    openFile(labFilePath(id)).then(function (tab) {
      if (tab) { run({ args: quoteArgs(result.args || []), stdin: result.stdin || "" }); }
    });
  }
  function labFilePath(id) { return "labs/" + id + "/" + labs[id].file; }
  // Check runs in the background on the server, so the Check button can stop it.
  var labJob = null;
  function setCheckButton(stopping) {
    var button = $("lab-check");
    button.textContent = stopping ? "Stop" : "Check";
    button.classList.toggle("primary", !stopping);
    button.classList.toggle("danger", stopping);
  }
  function waitLabJob(job) {
    return get("/api/lab/job?id=" + q(job) + "&wait=20").then(function (answer) {
      if (!answer.done) { return waitLabJob(job); }
      if (answer.error) { var problem = new Error(answer.error); problem.status = answer.status; throw problem; }
      return answer.result;
    });
  }
  function checkLab() {
    var id = labShown;
    if (!id) { return; }
    if (labJob) {
      post("/api/lab/stop", { job: labJob }).catch(function () {});
      setStatus("Stopping…");
      return;
    }
    if (starting && $("lab-check").textContent === "Stop") { return; }   // still saving
    if (running || starting) { toast("Stop the running program first."); return; }
    starting = true;
    setCheckButton(true);
    clearOutput();
    $("out-title").textContent = labs[id].title;
    setStatus("Checking…");
    showOutput(true);
    saveNow(active).then(function (saved) {
      if (!saved) { throw new Error("Your last changes could not be saved, so they were not checked. Try again."); }
      return post("/api/lab/check", { id: id, background: true });
    }).then(function (answer) {
      labJob = answer.job;
      return waitLabJob(answer.job);
    }).then(function (answer) {
      var body = $("out-body");
      var all = answer.passed === answer.total;
      setStatus((answer.stopped ? "Stopped: " : "") + answer.passed + " of " + answer.total + " pass", all ? "ok" : "bad");
      answer.results.forEach(function (r) {
        var box = el("div", "lab-test " + (r.pass ? "pass" : r.skipped ? "skip" : "fail"));
        box.appendChild(el("b", "", (r.pass ? "✓ " : r.skipped ? "– " : "✗ ") + r.name));
        if (r.skipped) {
          box.appendChild(el("div", "note", r.note));
        } else if (!r.pass) {
          if (r.stdin) { box.appendChild(el("div", "note", "Input")); box.appendChild(el("pre", "", r.stdin)); }
          if (r.expected !== undefined) { box.appendChild(labDiff(r.expected, r.got || "")); }
          if (r.stdin !== undefined) {
            var again = el("div", "lab-done");
            again.appendChild(labButton("Run with this input", false, runLabTest.bind(null, id, r)));
            box.appendChild(again);
          }
          if (r.note) { box.appendChild(el("pre", "error", r.note)); }
        }
        body.appendChild(box);
      });
      if (all) {
        body.insertBefore(el("div", "lab-p", "Every test passes. Well done! Go back to PocketLearn to save it."), body.firstChild);
        var row = el("div", "lab-done");
        row.appendChild(labButton("Back to PocketLearn ✓", true, function () { backToLearn(id, true); }));
        body.insertBefore(row, body.children[1]);
        if (navigator.vibrate) { navigator.vibrate(60); }
      }
      body.scrollTop = 0;
    }).catch(function (error) {
      setStatus("Not checked", "bad");
      appendText(error.message, "error");
    }).then(function () { starting = false; labJob = null; setCheckButton(false); });
  }
  // Not before the page has started: opening the last files and the welcome would cover the lab.
  var started = false;
  function labFromAddress() {
    if (!started) { return; }
    var m = /^#lab=([a-z0-9][a-z0-9-]{0,59})$/.exec(location.hash);
    if (!m) { return; }
    history.replaceState(null, "", location.pathname + location.search);
    openLab(m[1]);
  }
  $("lab-task").addEventListener("click", function () { if (labShown) { showLabTask(labShown); } });
  $("lab-check").addEventListener("click", checkLab);
  window.addEventListener("hashchange", labFromAddress);

  // ------------------------------------------------------------------ start

  if (location.search) { history.replaceState(null, "", location.pathname + location.hash); }
  get("/api/info").then(function (answer) {
    info = answer;
    $("pip-hint").textContent = info.termux
      ? "Any package on pypi.org can be installed by name. On a phone, big compiled ones (numpy, pandas...) are installed from Termux's own packages when it has them."
      : "Any package on pypi.org can be installed by name.";
    dir = saved.dir || "";
    restoring = true;
    var paths = saved.tabs || [];
    var chain = Promise.resolve();
    paths.forEach(function (path) { chain = chain.then(function () { return openFile(path, true); }); });
    return chain.then(function () {
      restoring = false;
      var wanted = tabs.filter(function (t) { return t.path === saved.active; })[0];
      if (wanted) { activate(wanted); }
      if (!tabs.length) { return openFile("hello.py", true); }
    }).then(function () { if (!saved.welcomed) { showWelcome(); remember(); } });
  }).catch(fail).then(function () {
    restoring = false;
    renderTabs();
    showLanguage();
    fit();
    return get("/api/procs").then(function (answer) {
      var last = answer.running[answer.running.length - 1];
      // Nothing running: did the run this page was showing finish while the page was away?
      last = last || (answer.finished || []).filter(function (run) { return lastRun && run.id === lastRun.id; })[0];
      if (last && !running) {
        runDir = lastRun && lastRun.id === last.id ? lastRun.dir || "" : "";
        follow(last.id, last.title);
      }
    }).catch(function () { /* older server */ });
  }).then(function () {
    if (!tabs.length) { $("lab-bar").hidden = true; }
    started = true;
    labFromAddress();
  });
})();

/* PocketCode Lite: phone-first editor. Plain JavaScript, no build step. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var STORE = "pocketcode-lite";
  var FULL_IDE_URL = "http://127.0.0.1:8080/";

  // ------------------------------------------------------------------ server calls

  function api(method, path, body) {
    var options = { method: method, headers: { "X-PocketCode": "1" } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetch(path, options).then(function (response) {
      return response.json().catch(function () { return { error: "Bad answer from the server." }; }).then(function (data) {
        if (!response.ok || data.error) { throw new Error(data.error || "Request failed (" + response.status + ")"); }
        return data;
      });
    }, function () { throw new Error("PocketCode is not answering. In Termux run: pocketcode lite"); });
  }
  var get = function (path) { return api("GET", path); };
  var post = function (path, body) { return api("POST", path, body || {}); };
  var q = encodeURIComponent;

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
  var dialogDone = null;
  function openDialog(title, initial, withInput, okLabel) {
    return new Promise(function (resolve) {
      $("dialog-title").textContent = title;
      $("dialog-input").hidden = !withInput;
      $("dialog-input").value = initial || "";
      $("dialog-ok").textContent = okLabel || "OK";
      $("dialog").hidden = false;
      dialogDone = resolve;
      if (withInput) {
        $("dialog-input").focus();
        var dot = (initial || "").lastIndexOf(".");
        try { $("dialog-input").setSelectionRange(0, dot > 0 ? dot : (initial || "").length); } catch (e) { /* ignore */ }
      }
    });
  }
  function closeDialog(value) {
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

  var info = { root: "", termux: false, fullIde: false };
  var tabs = [];          // { path, doc, saved (text on disk), timer }
  var active = null;      // tab
  var dir = "";           // folder shown in the drawer
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || "{}") || {}; } catch (e) { saved = {}; }

  function remember() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        tabs: tabs.map(function (t) { return t.path; }),
        active: active ? active.path : null,
        dir: dir,
        fontSize: fontSize
      }));
    } catch (e) { /* storage full or blocked: not important */ }
  }

  // ------------------------------------------------------------------ editor

  var MODES = {
    py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", json: { name: "javascript", json: true },
    ts: { name: "javascript", typescript: true }, html: "htmlmixed", htm: "htmlmixed", xml: "xml", svg: "xml", css: "css",
    sql: "text/x-sqlite", sh: "shell", bash: "shell", md: "markdown", c: "text/x-csrc", cpp: "text/x-c++src"
  };
  function extOf(path) { var m = /\.([A-Za-z0-9]+)$/.exec(path); return m ? m[1].toLowerCase() : ""; }
  function baseName(path) { return path.split("/").pop(); }
  function parentOf(path) { var i = path.lastIndexOf("/"); return i < 0 ? "" : path.slice(0, i); }
  function join(folder, name) { return folder ? folder + "/" + name : name; }

  var fontSize = saved.fontSize || 14;
  var cm = CodeMirror($("editor"), {
    theme: "pocket",
    lineNumbers: true,
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    autoCloseBrackets: true,
    matchBrackets: true,
    styleActiveLine: true,
    lineWrapping: false,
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
      "Ctrl-/": "toggleComment",
      "Cmd-/": "toggleComment",
      "Ctrl-Space": function () { showHints(true); }
    }
  });
  function applyFontSize() {
    document.documentElement.style.setProperty("--code-size", fontSize + "px");
    cm.refresh();
  }
  applyFontSize();

  function indentFor(path) { return /^(py|c|cpp|sh|bash|sql|md)$/.test(extOf(path)) ? 4 : 2; }

  // ------------------------------------------------------------------ tabs

  function renderTabs() {
    var bar = $("tabs");
    bar.textContent = "";
    tabs.forEach(function (tab) {
      var node = el("div", "tab" + (tab === active ? " on" : "") + (tab.doc.getValue() !== tab.saved ? " dirty" : ""));
      var name = el("span", "", baseName(tab.path));
      var close = el("button", "x", "✕");
      node.appendChild(el("span", "dot"));
      node.appendChild(name);
      node.appendChild(close);
      node.addEventListener("click", function () { activate(tab); });
      close.addEventListener("click", function (event) { event.stopPropagation(); closeTab(tab); });
      bar.appendChild(node);
      tab.node = node;
    });
    $("empty").hidden = tabs.length > 0;
    $("title").textContent = active ? active.path : "PocketCode";
    if (active && active.node && active.node.scrollIntoView) { active.node.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }
  function markDirty(tab) {
    if (tab.node) { tab.node.classList.toggle("dirty", tab.doc.getValue() !== tab.saved); }
  }

  function activate(tab) {
    active = tab;
    cm.swapDoc(tab.doc);
    var mode = MODES[extOf(tab.path)] || null;
    if (typeof mode !== "string" || cm.getOption("mode") !== mode) { cm.setOption("mode", mode); }   // a renamed file may need another
    var unit = indentFor(tab.path);
    cm.setOption("indentUnit", unit);
    cm.setOption("tabSize", unit);
    renderTabs();
    remember();
    setTimeout(function () { cm.refresh(); }, 0);
  }

  function openFile(path, quiet) {
    var existing = tabs.filter(function (t) { return t.path === path; })[0];
    if (existing) { activate(existing); return Promise.resolve(existing); }
    return get("/api/file?path=" + q(path)).then(function (file) {
      var tab = { path: file.path, saved: file.text, doc: CodeMirror.Doc(file.text, MODES[extOf(file.path)] || null), timer: 0 };
      tab.doc.on("change", function () {
        markDirty(tab);
        clearTimeout(tab.timer);
        tab.timer = setTimeout(function () { saveNow(tab); }, 900);
      });
      tabs.push(tab);
      activate(tab);
      return tab;
    }).catch(function (error) { if (!quiet) { fail(error); } return null; });
  }

  function saveNow(tab) {
    if (!tab) { return Promise.resolve(); }
    clearTimeout(tab.timer);
    var text = tab.doc.getValue();
    if (text === tab.saved) { return Promise.resolve(); }
    return post("/api/file", { path: tab.path, text: text }).then(function () {
      tab.saved = text;
      markDirty(tab);
    }).catch(fail);
  }

  function closeTab(tab) {
    saveNow(tab).then(function () {
      var index = tabs.indexOf(tab);
      if (index < 0) { return; }
      tabs.splice(index, 1);
      if (active === tab) {
        active = null;
        if (tabs.length) { activate(tabs[Math.min(index, tabs.length - 1)]); return; }
        cm.swapDoc(CodeMirror.Doc(""));
      }
      renderTabs();
      remember();
    });
  }

  // Save when the app goes to the background: Android may kill the page without warning.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { tabs.forEach(saveNow); }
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
    ["⇥", "tab", "wide"], ["←", "left", "wide"], ["→", "right", "wide"], ["↑", "up", "wide"], ["↓", "down", "wide"],
    ["(", "("], [")", ")"], ["[", "["], ["]", "]"], ["{", "{"], ["}", "}"], ["\"", "\""], ["'", "'"],
    [":", ":"], ["=", "="], [";", ";"], [",", ","], [".", "."], ["_", "_"], ["#", "#"], ["*", "*"], ["/", "/"],
    ["<", "<"], [">", ">"], ["+", "+"], ["-", "-"], ["%", "%"], ["!", "!"], ["&", "&"], ["|", "|"], ["\\", "\\"],
    ["↶", "undo", "wide"], ["↷", "redo", "wide"], ["//", "comment", "wide"]
  ];
  var COMMANDS = { left: "goCharLeft", right: "goCharRight", up: "goLineUp", down: "goLineDown", undo: "undo", redo: "redo", comment: "toggleComment" };

  function typeInto(input, text) {
    var start = input.selectionStart, end = input.selectionEnd;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    input.setSelectionRange(start + text.length, start + text.length);
  }
  function pressKey(action) {
    var focused = document.activeElement;
    if (focused && focused.tagName === "INPUT") {
      if (action === "left" || action === "right") {
        var at = Math.max(0, focused.selectionStart + (action === "left" ? -1 : 1));
        focused.setSelectionRange(at, at);
      } else if (!COMMANDS[action] && action !== "tab") {
        typeInto(focused, action);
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
  (function buildKeys() {
    var row = $("keys"), startX = 0, moved = false;
    KEYS.forEach(function (key) {
      var button = el("button", "key" + (key[2] ? " " + key[2] : ""), key[0]);
      button.type = "button";
      button.dataset.action = key[1];
      row.appendChild(button);
    });
    // Never let a key take focus: the on-screen keyboard would close.
    row.addEventListener("mousedown", function (event) { event.preventDefault(); });
    row.addEventListener("touchstart", function (event) { startX = event.touches[0].clientX; moved = false; }, { passive: true });
    row.addEventListener("touchmove", function (event) { if (Math.abs(event.touches[0].clientX - startX) > 10) { moved = true; } }, { passive: true });
    row.addEventListener("touchend", function (event) {
      var button = event.target.closest ? event.target.closest(".key") : null;
      if (event.cancelable) { event.preventDefault(); }  // no focus change, no synthetic click
      if (button && !moved) { pressKey(button.dataset.action); }
    });
    row.addEventListener("click", function (event) {   // mouse and keyboard users
      var button = event.target.closest ? event.target.closest(".key") : null;
      if (button) { pressKey(button.dataset.action); }
    });
  })();

  // ------------------------------------------------------------------ output panel

  var running = null;   // { id, next }
  var outPre = null;

  function showOutput(show) {
    $("output").hidden = !show;
    setTimeout(function () { cm.refresh(); }, 0);
  }
  function clearOutput() { $("out-body").textContent = ""; outPre = null; }
  function setStatus(text, kind) { $("out-status").textContent = text; $("out-status").className = kind || ""; }
  function appendText(text, className) {
    var body = $("out-body");
    var stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    if (className || !outPre) {
      var pre = el("pre", className || "");
      body.appendChild(pre);
      if (!className) { outPre = pre; } else { outPre = null; }
      pre.textContent = text;
    } else {
      outPre.appendChild(document.createTextNode(text));
    }
    if (stick) { body.scrollTop = body.scrollHeight; }
  }
  // Remove terminal colour codes and apply carriage returns (progress bars) the simple way.
  function clean(text) {
    return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\r\n/g, "\n").replace(/[^\n]*\r/g, "");
  }
  function setRunning(state) {
    running = state;
    $("btn-run").classList.toggle("busy", !!state);
    $("btn-run").textContent = state ? "■" : "▶";
    $("btn-output").classList.toggle("live", !!state);
    $("out-stop").hidden = !state;
    $("out-input").hidden = !state;
  }

  function follow(id, title, whenDone) {
    clearOutput();
    $("out-title").textContent = title;
    setStatus("running…");
    showOutput(true);
    var state = { id: id, next: 0 };
    setRunning(state);
    (function poll() {
      get("/api/proc?id=" + q(id) + "&from=" + state.next).then(function (part) {
        if (running !== state) { return; }
        state.next = part.next;
        if (part.text) { appendText(clean(part.text)); }
        if (part.done) {
          setRunning(null);
          var ok = part.code === 0;
          setStatus(ok ? "finished in " + part.seconds + " s" : (part.code < 0 ? "stopped" : "exit code " + part.code) + " · " + part.seconds + " s", ok ? "ok" : "bad");
          if (whenDone) { whenDone(part.code); }
        } else {
          poll();
        }
      }).catch(function (error) {
        if (running === state) { setRunning(null); setStatus("lost contact", "bad"); fail(error); }
      });
    })();
  }

  function stop() {
    if (running) { post("/api/kill", { id: running.id }).catch(fail); }
  }

  function renderSql(result) {
    clearOutput();
    $("out-title").textContent = "SQL";
    var body = $("out-body"), failed = false;
    result.results.forEach(function (item) {
      var block = el("div", "sql-block");
      block.appendChild(el("div", "sql-text", item.sql.replace(/\s+/g, " ")));
      if (item.error) {
        failed = true;
        block.appendChild(el("div", "sql-error", "Error: " + item.error));
      } else if (item.columns) {
        var scroll = el("div", "table-scroll"), table = el("table", "grid"), head = el("tr");
        item.columns.forEach(function (name) { head.appendChild(el("th", "", name)); });
        table.appendChild(head);
        item.rows.forEach(function (row) {
          var tr = el("tr");
          row.forEach(function (cell) {
            tr.appendChild(cell === null ? el("td", "null", "NULL") : el("td", typeof cell === "number" ? "num" : "", String(cell)));
          });
          table.appendChild(tr);
        });
        scroll.appendChild(table);
        block.appendChild(scroll);
        block.appendChild(el("div", "note", item.rows.length + (item.more ? "+ rows (first " + item.rows.length + " shown)" : item.rows.length === 1 ? " row" : " rows")));
      } else {
        block.appendChild(el("div", "sql-ok", item.message));
      }
      body.appendChild(block);
    });
    if (!result.results.length) { body.appendChild(el("div", "note", "Nothing to run: the file has no SQL statements.")); }
    body.appendChild(el("div", "note", "Database file: " + result.database));
    setStatus(failed ? "stopped at the first error" : "done", failed ? "bad" : "ok");
    showOutput(true);
    body.scrollTop = failed ? body.scrollHeight : 0;
  }

  function run() {
    if (running) { stop(); return; }
    if (!active) { toast("Open a file first."); return; }
    var tab = active, text = tab.doc.getValue();
    clearTimeout(tab.timer);
    post("/api/run", { path: tab.path, text: text }).then(function (answer) {
      tab.saved = text;
      markDirty(tab);
      if (answer.open) {
        var address = location.origin + answer.open;
        // Inside the PocketCode app a plain navigation is handed to the phone's browser.
        if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
        toast("Opened in the browser");
      } else if (answer.sql) {
        renderSql(answer.sql);
      } else {
        follow(answer.id, baseName(tab.path));
      }
    }).catch(fail);
  }

  $("btn-run").addEventListener("click", run);
  $("btn-output").addEventListener("click", function () { showOutput($("output").hidden); });
  $("out-close").addEventListener("click", function () { showOutput(false); });
  $("out-clear").addEventListener("click", function () { clearOutput(); if (!running) { setStatus(""); } });
  $("out-size").addEventListener("click", function () { $("output").classList.toggle("tall"); cm.refresh(); });
  $("out-stop").addEventListener("click", stop);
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
        name.addEventListener("click", function () {
          if (entry.dir) { loadDir(full); } else { openFile(full).then(function (tab) { if (tab) { closeDrawer(); cm.focus(); } }); }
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

  function newItem(isDir) {
    ask(isDir ? "New folder name" : "New file name (for example main.py)", isDir ? "" : "main.py").then(function (name) {
      if (!name) { return; }
      var path = join(dir, name.replace(/^\/+/, ""));
      post("/api/new", { path: path, dir: isDir }).then(function (made) {
        if (isDir) { return loadDir(dir); }
        closeDrawer();
        return openFile(made.path).then(function () { cm.focus(); });
      }).catch(fail);
    });
  }

  function retarget(oldPath, newPath) {
    tabs.forEach(function (tab) {
      if (tab.path === oldPath) { tab.path = newPath; if (tab === active) { cm.setOption("mode", MODES[extOf(newPath)] || null); } }
      else if (tab.path.lastIndexOf(oldPath + "/", 0) === 0) { tab.path = newPath + tab.path.slice(oldPath.length); }
    });
    renderTabs();
    remember();
  }
  function forget(path) {
    tabs.filter(function (tab) { return tab.path === path || tab.path.lastIndexOf(path + "/", 0) === 0; }).forEach(function (tab) {
      clearTimeout(tab.timer);
      tab.saved = tab.doc.getValue();   // nothing left to save
      closeTab(tab);
    });
  }
  function entryMenu(event, path, entry) {
    event.stopPropagation();
    var items = [
      ["Rename", function () {
        ask("Rename to", entry.name).then(function (name) {
          if (!name || name === entry.name) { return; }
          var wait = tabs.filter(function (t) { return t.path === path; }).map(saveNow);
          Promise.all(wait).then(function () { return post("/api/rename", { from: path, to: join(parentOf(path), name) }); })
            .then(function (done) { retarget(path, done.path); return loadDir(dir); }).catch(fail);
        });
      }],
      ["Delete", function () {
        confirmBox("Delete " + entry.name + (entry.dir ? " and everything in it?" : "?") + "\nThis cannot be undone.", "Delete").then(function (yes) {
          if (!yes) { return; }
          post("/api/delete", { path: path }).then(function () { forget(path); return loadDir(dir); }).catch(fail);
        });
      }, "danger-text"]
    ];
    if (!entry.dir && /\.(html?|svg|png|jpe?g|gif|pdf|txt|json|csv)$/i.test(entry.name)) {
      items.unshift(["Open in browser", function () {
        var address = location.origin + "/view/" + path.split("/").map(q).join("/");
        if (window.PocketCodeClipboard || !window.open(address, "_blank")) { location.href = address; }
      }]);
    }
    showMenu(items, event.currentTarget);
  }

  $("btn-files").addEventListener("click", openDrawer);
  $("drawer-close").addEventListener("click", closeDrawer);
  $("dir-up").addEventListener("click", function () { loadDir(parentOf(dir)); });
  $("new-file").addEventListener("click", function () { newItem(false); });
  $("new-folder").addEventListener("click", function () { newItem(true); });
  $("empty-new").addEventListener("click", function () { newItem(false); });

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
    var box = anchor.getBoundingClientRect();
    menu.style.top = Math.min(box.bottom + 4, window.innerHeight - 60 - items.length * 46) + "px";
    menu.style.top = Math.max(8, parseFloat(menu.style.top)) + "px";
    menu.hidden = false;
    setTimeout(function () { document.addEventListener("click", closeMenu, { once: true }); }, 0);
  }
  function closeMenu() { $("menu").hidden = true; }

  $("btn-menu").addEventListener("click", function (event) {
    event.stopPropagation();
    var items = [
      ["New file", function () { newItem(false); }],
      ["Python packages", openPackages],
      ["Find in file", findInFile],
      null,
      ["Text bigger", function () { fontSize = Math.min(24, fontSize + 1); applyFontSize(); remember(); }],
      ["Text smaller", function () { fontSize = Math.max(10, fontSize - 1); applyFontSize(); remember(); }],
      ["Wrap long lines: " + (cm.getOption("lineWrapping") ? "on" : "off"), function () { cm.setOption("lineWrapping", !cm.getOption("lineWrapping")); }]
    ];
    if (info.fullIde) { items.push(null, ["Open the full IDE (heavy)", openFullIde]); }
    showMenu(items, event.currentTarget);
  });

  function findInFile() {
    if (!active) { return; }
    ask("Find in " + baseName(active.path), cm.getSelection().split("\n")[0]).then(function (needle) {
      if (!needle) { return; }
      var text = cm.getValue().toLowerCase(), from = cm.indexFromPos(cm.getCursor());
      var at = text.indexOf(needle.toLowerCase(), from);
      if (at < 0) { at = text.indexOf(needle.toLowerCase()); }
      if (at < 0) { toast("Not found: " + needle); return; }
      cm.setSelection(cm.posFromIndex(at), cm.posFromIndex(at + needle.length));
      cm.scrollIntoView(null, 80);
      cm.focus();
    });
  }

  function openFullIde() {
    confirmBox("Open the full IDE?\nIt needs about 1 GB of memory and takes a while to start. Use the Back button to return here.", "Open").then(function (yes) {
      if (!yes) { return; }
      post("/api/full-ide").then(function (answer) {
        follow(answer.id, "Full IDE", function (code) { if (code === 0) { location.href = FULL_IDE_URL; } });
      }).catch(fail);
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
    if (running) { toast("Wait for the current run to finish, or stop it."); return; }
    post("/api/pip", { action: action, name: name }).then(function (answer) {
      $("packages").hidden = true;
      follow(answer.id, (action === "install" ? "Installing " : "Removing ") + name, function (code) {
        installed = null;
        jediMissing = false;
        if (!$("packages").hidden) { loadInstalled(); }
        toast(code === 0 ? name + (action === "install" ? " installed" : " removed") : "That did not work. Read the output.", code !== 0);
      });
    }).catch(fail);
  }
  $("packages-close").addEventListener("click", function () { $("packages").hidden = true; });
  $("seg-popular").addEventListener("click", function () { segment = "popular"; renderPackages(); });
  $("seg-installed").addEventListener("click", function () { segment = "installed"; renderPackages(); });
  $("pip-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var name = $("pip-name").value.trim();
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
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", fit);
    window.visualViewport.addEventListener("scroll", fit);
  }
  window.addEventListener("resize", fit);

  // ------------------------------------------------------------------ start

  get("/api/info").then(function (answer) {
    info = answer;
    $("pip-hint").textContent = info.termux
      ? "Any package on pypi.org can be installed by name. On a phone, big compiled ones (numpy, pandas...) are installed from Termux's own packages when it has them."
      : "Any package on pypi.org can be installed by name.";
    dir = saved.dir || "";
    var paths = saved.tabs || [];
    var chain = Promise.resolve();
    paths.forEach(function (path) { chain = chain.then(function () { return openFile(path, true); }); });
    return chain.then(function () {
      var wanted = tabs.filter(function (t) { return t.path === saved.active; })[0];
      if (wanted) { activate(wanted); }
      if (!tabs.length) { return openFile("hello.py", true); }
    });
  }).catch(fail).then(function () { renderTabs(); fit(); });
})();

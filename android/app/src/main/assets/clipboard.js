// Injected into the editor page by the PocketCode launcher app.
//
// An Android WebView cannot grant a page permission to read the clipboard, so
// navigator.clipboard.readText() always fails there, and the editor's Paste needs it.
// The app exposes Android's clipboard as window.PocketCodeClipboard; route the page's calls to it.
(function () {
  var bridge = window.PocketCodeClipboard;
  if (!bridge || window.__pocketcodeClipboard) {
    return;
  }
  window.__pocketcodeClipboard = true;

  function readText() {
    try {
      return Promise.resolve(String(bridge.readText() || ""));
    } catch (error) {
      return Promise.resolve("");
    }
  }

  function writeText(text) {
    try {
      bridge.writeText(String(text));
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  try {
    var target = navigator.clipboard;
    if (!target) {
      target = {};
      Object.defineProperty(navigator, "clipboard", { value: target, configurable: true });
    }
    Object.defineProperty(target, "readText", { value: readText, configurable: true });
    Object.defineProperty(target, "writeText", { value: writeText, configurable: true });
  } catch (error) {
    // Leave the browser's own clipboard in place.
  }
})();

// Loaded into code-server on Android (Termux) with: NODE_OPTIONS="--require <this file>"
// code-server and its extensions only know "linux"; without this, extensions refuse to install.
Object.defineProperty(process, "platform", {
  get() {
    return "linux";
  },
});

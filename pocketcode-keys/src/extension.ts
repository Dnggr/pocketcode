import * as vscode from "vscode";

type Mode = "editor" | "terminal";

/** One step of a button press: a VS Code command and its optional argument. */
type Step = readonly [command: string, arg?: unknown];

interface Button {
  label: string;
  tooltip: string;
  /** Steps to run in editor mode. Omit to hide the button in editor mode. */
  editor?: Step[];
  /** Steps to run in terminal mode. Omit to hide the button in terminal mode. */
  terminal?: Step[];
  /** Handled inside the extension instead of by running steps. */
  internal?: "nextPage" | "toggleMode" | "run" | "terminal";
}

const PAGE_COUNT = 3;
const PRESS_COMMAND = "pocketcode.keys.press";
const SEND_SEQUENCE = "workbench.action.terminal.sendSequence";
const DEFAULT_SYMBOLS = ["( )", "[ ]", "{ }", '" "', ":", "=", "_", "#", "/"];

const seq = (text: string): Step => [SEND_SEQUENCE, { text }];
const type = (text: string): Step => ["type", { text }];

const NEXT_PAGE: Button = { label: "⋯", tooltip: "Next page", internal: "nextPage" };
const MODE: Button = { label: "⌨", tooltip: "Switch EDITOR / TERMINAL keys", internal: "toggleMode" };
const TAB: Button = { label: "⇥", tooltip: "Tab", editor: [["tab"]], terminal: [seq("\t")] };
const ESC: Button = {
  label: "Esc",
  tooltip: "Escape",
  editor: [
    ["hideSuggestWidget"],
    ["editor.action.inlineSuggest.hide"],
    ["cancelSelection"],
    ["closeFindWidget"],
  ],
  terminal: [seq("\u001b")],
};

const EDITOR_PAGE_1: Button[] = [
  TAB,
  { label: "✓", tooltip: "Accept AI suggestion", editor: [["editor.action.inlineSuggest.commit"]] },
  { label: "←", tooltip: "Left", editor: [["cursorLeft"]] },
  { label: "↓", tooltip: "Down", editor: [["cursorDown"]] },
  { label: "↑", tooltip: "Up", editor: [["cursorUp"]] },
  { label: "→", tooltip: "Right", editor: [["cursorRight"]] },
  { label: "↶", tooltip: "Undo", editor: [["undo"]] },
  { label: "↷", tooltip: "Redo", editor: [["redo"]] },
  MODE,
  NEXT_PAGE,
];

const TERMINAL_PAGE_1: Button[] = [
  TAB,
  { label: "^C", tooltip: "Ctrl+C (interrupt)", terminal: [seq("\u0003")] },
  { label: "^D", tooltip: "Ctrl+D (end of input)", terminal: [seq("\u0004")] },
  { label: "^L", tooltip: "Ctrl+L (clear screen)", terminal: [seq("\u000c")] },
  { label: "↑", tooltip: "Previous command", terminal: [seq("\u001b[A")] },
  { label: "↓", tooltip: "Next command", terminal: [seq("\u001b[B")] },
  { label: "←", tooltip: "Left", terminal: [seq("\u001b[D")] },
  { label: "→", tooltip: "Right", terminal: [seq("\u001b[C")] },
  ESC,
  MODE,
  NEXT_PAGE,
];

const ACTIONS_PAGE: Button[] = [
  ESC,
  {
    label: "💾",
    tooltip: "Save",
    editor: [["workbench.action.files.save"]],
    terminal: [["workbench.action.files.save"]],
  },
  { label: "▶", tooltip: "Run file", internal: "run", editor: [] },
  {
    label: "⌘",
    tooltip: "Command palette",
    editor: [["workbench.action.showCommands"]],
    terminal: [["workbench.action.showCommands"]],
  },
  { label: "//", tooltip: "Toggle comment", editor: [["editor.action.commentLine"]] },
  { label: "⇤", tooltip: "Outdent", editor: [["outdent"]] },
  { label: ">_", tooltip: "Toggle terminal", internal: "terminal", editor: [], terminal: [] },
  NEXT_PAGE,
];

/** "( )" style entries are pairs: insert both characters and put the cursor between them. */
function symbolButton(symbol: string): Button {
  const pair = /^(\S+) (\S+)$/.exec(symbol);
  if (pair) {
    const [, open, close] = pair;
    const back = close.length;
    return {
      label: symbol,
      tooltip: `Insert ${open}${close}`,
      editor: [type(open + close), ...Array<Step>(back).fill(["cursorLeft"])],
      terminal: [seq(open + close + "\u001b[D".repeat(back))],
    };
  }
  return { label: symbol, tooltip: `Insert ${symbol}`, editor: [type(symbol)], terminal: [seq(symbol)] };
}

function symbolsPage(): Button[] {
  const configured = vscode.workspace.getConfiguration("pocketcode.keys").get<unknown>("symbols");
  const symbols = Array.isArray(configured)
    ? configured.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  return [...(symbols.length > 0 ? symbols : DEFAULT_SYMBOLS).map(symbolButton), NEXT_PAGE];
}

export function activate(context: vscode.ExtensionContext): void {
  const state = context.workspaceState;
  let page = clampPage(state.get<number>("pocketcode.keys.page", 1));
  // Always start on the editor keys. After a reload the IDE restores old terminals in the
  // background while the editor has focus; those restore events must not switch the row
  // (see onDidChangeActiveTerminal below).
  let mode: Mode = "editor";
  const startedAt = Date.now();
  const STARTUP_MS = 10000;
  let items: vscode.StatusBarItem[] = [];
  let visible: Button[] = [];

  const enabled = (): boolean =>
    vscode.workspace.getConfiguration("pocketcode.keys").get<boolean>("enabled", true);

  // Tapping a status bar button can take focus; put it back where the keys should go.
  const refocus = (): Promise<void> =>
    tryCommand(mode === "terminal" ? "workbench.action.terminal.focus" : "workbench.action.focusActiveEditorGroup");

  // Phone layout: a phone is too narrow for side bar + editor + panel next to each other,
  // so whatever takes focus gets the whole screen.
  const phoneLayout = (): boolean =>
    vscode.workspace.getConfiguration("pocketcode.keys").get<boolean>("phoneLayout", false);
  const closeSideBars = async (): Promise<void> => {
    if (phoneLayout()) {
      await tryCommand("workbench.action.closeSidebar");
      await tryCommand("workbench.action.closeAuxiliaryBar");
    }
  };

  function currentButtons(): Button[] {
    const all = page === 2 ? symbolsPage() : page === 3 ? ACTIONS_PAGE : mode === "terminal" ? TERMINAL_PAGE_1 : EDITOR_PAGE_1;
    return all.filter((b) => b.internal === "nextPage" || b.internal === "toggleMode" || b[mode] !== undefined);
  }

  function render(): void {
    for (const item of items) {
      item.dispose();
    }
    items = [];
    visible = enabled() ? currentButtons() : [];
    visible.forEach((button, index) => {
      // Left-aligned items are ordered by priority, highest first.
      const item = vscode.window.createStatusBarItem(
        `pocketcode.keys.${index}`,
        vscode.StatusBarAlignment.Left,
        100000 - index,
      );
      item.name = "PocketCode Keys";
      item.text = button.label;
      item.tooltip =
        button.internal === "toggleMode" ? `${button.tooltip} (now: ${mode.toUpperCase()})` : button.tooltip;
      item.command = { command: PRESS_COMMAND, title: button.tooltip, arguments: [index] };
      item.show();
      items.push(item);
    });
  }

  function setPage(next: number): void {
    page = clampPage(next);
    void state.update("pocketcode.keys.page", page);
    render();
  }

  function setMode(next: Mode): void {
    if (mode === next) {
      return;
    }
    mode = next;
    render();
  }

  async function runSteps(steps: Step[]): Promise<void> {
    await refocus();
    for (const [command, arg] of steps) {
      await tryCommand(command, arg);
    }
  }

  async function runFile(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === "python") {
      await tryCommand("python.execInTerminal", editor.document.uri);
    } else {
      await tryCommand("workbench.action.debug.run");
    }
  }

  // Taps are handled one at a time, in order: a key is several round trips to the IDE, and two
  // quick taps would otherwise interleave. The button is looked up when the tap arrives, so a
  // re-render in between cannot turn it into a different key.
  let queue: Promise<void> = Promise.resolve();
  function enqueue(index: number): Promise<void> {
    const button = visible[index];
    queue = queue.then(() => press(button)).catch(() => undefined);
    return queue;
  }

  async function press(button: Button | undefined): Promise<void> {
    if (!button) {
      return;
    }
    if (button.internal === "nextPage") {
      setPage((page % PAGE_COUNT) + 1);
      await refocus();
    } else if (button.internal === "toggleMode") {
      setMode(mode === "editor" ? "terminal" : "editor");
      await refocus();
    } else if (button.internal === "terminal") {
      // Focus is put on the current mode's target first, so the toggle is predictable:
      // from the editor it shows and focuses the terminal, from the terminal it hides it.
      // Showing or hiding the panel fires no event, so switch the key row here.
      // Decide the target first: creating the first terminal fires onDidChangeActiveTerminal,
      // which already switches the mode while the toggle is still running.
      const next: Mode = mode === "editor" ? "terminal" : "editor";
      await closeSideBars();
      await refocus();
      await tryCommand("workbench.action.terminal.toggleTerminal");
      setMode(next);
      if (mode === "editor") {
        await refocus();
      }
    } else if (button.internal === "run") {
      await runFile();
    } else {
      await runSteps(button[mode] ?? []);
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(PRESS_COMMAND, (index: number) => enqueue(index)),
    vscode.commands.registerCommand("pocketcode.keys.nextPage", () => setPage((page % PAGE_COUNT) + 1)),
    vscode.commands.registerCommand("pocketcode.keys.toggleMode", () =>
      setMode(mode === "editor" ? "terminal" : "editor"),
    ),
    vscode.window.onDidChangeActiveTerminal((terminal) => {
      if (terminal && Date.now() - startedAt < STARTUP_MS && vscode.window.activeTextEditor) {
        return; // a terminal being restored after a reload, not the user opening one
      }
      if (terminal) {
        setMode("terminal");
        // Closing a side bar hands focus to the editor; give it back to the terminal.
        void closeSideBars().then(() => (phoneLayout() && mode === "terminal" ? refocus() : undefined));
      } else {
        // The last terminal was closed (exit, ^D): terminal keys would only open a new one.
        setMode("editor");
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        setMode("editor");
        void closeSideBars();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("pocketcode.keys")) {
        render();
      }
    }),
    { dispose: () => items.forEach((item) => item.dispose()) },
  );

  render();
  if (phoneLayout()) {
    // The Chat side bar can be left open by an earlier session; it has no use on a phone.
    void tryCommand("workbench.action.closeAuxiliaryBar");
  }
}

export function deactivate(): void {
  // Status bar items are disposed through context.subscriptions.
}

function clampPage(value: number): number {
  return Number.isInteger(value) && value >= 1 && value <= PAGE_COUNT ? value : 1;
}

/** Run a command and ignore failures, so one unavailable command never breaks a button. */
async function tryCommand(command: string, arg?: unknown): Promise<void> {
  try {
    if (arg === undefined) {
      await vscode.commands.executeCommand(command);
    } else {
      await vscode.commands.executeCommand(command, arg);
    }
  } catch (error) {
    console.warn(`pocketcode-keys: ${command} failed`, error);
  }
}

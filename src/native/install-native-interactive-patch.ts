import { spawn } from "node:child_process";
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { matchesKey, type Component, type TUI } from "@earendil-works/pi-tui";
import { ScrollableChatContainer } from "./scrollable-chat-container.js";

type ContainerLike = Component & {
  children?: Component[];
  clear?: () => void;
};

type InteractiveModeInternals = {
  ui: TUI;
  chatContainer: ContainerLike;
  headerContainer: ContainerLike;
  pendingMessagesContainer: Component;
  statusContainer: Component;
  widgetContainerAbove: Component;
  editorContainer: Component;
  widgetContainerBelow: Component;
  footer: Component;
};

const PATCHED = Symbol.for("pi-newtui.native-interactive-patched");
const MOUSE_REPORTING_GUARD = Symbol.for("pi-newtui.mouse-reporting-guard");

export function installNativeInteractivePatch(): void {
  const proto = InteractiveMode.prototype as typeof InteractiveMode.prototype & Record<PropertyKey, unknown>;
  if (proto[PATCHED]) return;
  proto[PATCHED] = true;

  const originalInit = InteractiveMode.prototype.init;
  InteractiveMode.prototype.init = async function patchedInit(this: InteractiveMode): Promise<void> {
    const internalViewport = isInternalViewportEnabled();
    if (internalViewport) installScrollableChat(this);
    await originalInit.call(this);
    if (internalViewport) {
      moveHeaderIntoChat(this);
      installMouseReportingGuard(this);
      enableMouseReporting(this);
    } else {
      clearHeader(this);
    }
  };

  const originalStop = InteractiveMode.prototype.stop;
  InteractiveMode.prototype.stop = function patchedStop(this: InteractiveMode): void {
    try {
      disableMouseReporting(this);
    } finally {
      originalStop.call(this);
    }
  };
}

function installScrollableChat(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  assertNativeShape(internals);
  if (internals.chatContainer instanceof ScrollableChatContainer) return;

  const previousChildren = internals.chatContainer.children ?? [];
  const fixedComponentsBeforeChat = () => [internals.headerContainer];
  const fixedComponentsAfterChat = () => [
    internals.pendingMessagesContainer,
    internals.statusContainer,
    internals.widgetContainerAbove,
    internals.editorContainer,
    internals.widgetContainerBelow,
    internals.footer,
  ];
  const scrollable = new ScrollableChatContainer({
    getViewportRows: () => internals.ui.terminal.rows,
    getRowsBefore: (width) => fixedComponentsBeforeChat().reduce((sum, component) => sum + component.render(width).length, 0),
    getViewportTop: () => readPreviousViewportTop(internals.ui),
    getFixedComponents: () => [...fixedComponentsBeforeChat(), ...fixedComponentsAfterChat()],
  });
  for (const child of previousChildren) scrollable.addChild(child);
  internals.chatContainer = scrollable;
  const wheelScroller = createWheelScroller(scrollable, () => internals.ui.requestRender());

  internals.ui.addInputListener((data) => {
    const mouse = parseMouseEvent(data);
    if (mouse) {
      if (mouse.kind === "wheel") {
        wheelScroller(mouse.direction);
        return { consume: true };
      }
      if (mouse.kind === "press") {
        scrollable.beginSelection(mouse.x, mouse.y);
        internals.ui.requestRender();
        return { consume: true };
      }
      if (mouse.kind === "drag") {
        scrollable.updateSelection(mouse.x, mouse.y);
        internals.ui.requestRender();
        return { consume: true };
      }
      if (mouse.kind === "release") {
        const selectedText = scrollable.finishSelection();
        if (selectedText) copyToClipboard(selectedText);
        internals.ui.requestRender();
        return { consume: true };
      }
    }
    if (matchesKey(data, "pageUp")) {
      scrollable.scrollUp();
      internals.ui.requestRender();
      return { consume: true };
    }
    if (matchesKey(data, "pageDown")) {
      scrollable.scrollDown();
      internals.ui.requestRender();
      return { consume: true };
    }
    if (matchesKey(data, "escape") && !scrollable.isAtBottom) {
      scrollable.jumpBottom();
      internals.ui.requestRender();
      return { consume: true };
    }
    return undefined;
  });
}

function moveHeaderIntoChat(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  assertNativeShape(internals);
  if (!(internals.chatContainer instanceof ScrollableChatContainer)) return;
  const headerChildren = internals.headerContainer.children ?? [];
  if (headerChildren.length === 0) return;

  internals.chatContainer.prependChildren(headerChildren);
  clearHeader(mode);
}

function clearHeader(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  assertNativeShape(internals);
  if (internals.headerContainer.clear) internals.headerContainer.clear();
  else internals.headerContainer.children = [];
  internals.ui.invalidate();
  internals.ui.requestRender();
}

function readPreviousViewportTop(ui: TUI): number {
  const value = (ui as unknown as { previousViewportTop?: unknown }).previousViewportTop;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isInternalViewportEnabled(): boolean {
  const value = process.env.PITUI_INTERNAL_VIEWPORT ?? "";
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function installMouseReportingGuard(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  assertNativeShape(internals);
  const ui = internals.ui as GuardedTui;
  if (ui[MOUSE_REPORTING_GUARD]) {
    ui[MOUSE_REPORTING_GUARD]!.active = true;
    return;
  }

  const state: MouseReportingGuardState = { active: true, allowDisable: false };
  const originalStart = ui.start.bind(ui);
  const originalWrite = ui.terminal.write.bind(ui.terminal);
  state.originalWrite = originalWrite;
  ui[MOUSE_REPORTING_GUARD] = state;

  ui.start = function guardedStart(): void {
    originalStart();
    if (state.active) enableMouseReportingForUi(ui);
  };

  ui.terminal.write = (data: string): void => {
    originalWrite(data);
    if (state.active && !state.allowDisable && disablesMouseReporting(data)) {
      scheduleMouseReportingRestore(ui);
    }
  };
}

function enableMouseReporting(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  assertNativeShape(internals);
  enableMouseReportingForUi(internals.ui);
}

function disableMouseReporting(mode: InteractiveMode): void {
  const internals = mode as unknown as InteractiveModeInternals;
  if (!internals.ui?.terminal) return;
  const ui = internals.ui as GuardedTui;
  const state = ui[MOUSE_REPORTING_GUARD];
  if (state) {
    state.active = false;
    state.allowDisable = true;
  }
  try {
    ui.terminal.write("\x1b[?1007l\x1b[?1006l\x1b[?1002l\x1b[?1000l");
  } finally {
    if (state) state.allowDisable = false;
  }
}

function enableMouseReportingForUi(ui: TUI): void {
  ui.terminal.write("\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?1007h");
}

function disablesMouseReporting(data: string): boolean {
  return /\x1b\[\?(?:1000|1002|1006|1007)l/.test(data);
}

function scheduleMouseReportingRestore(ui: GuardedTui): void {
  const state = ui[MOUSE_REPORTING_GUARD];
  if (!state || state.restoreScheduled) return;
  state.restoreScheduled = true;
  setTimeout(() => {
    state.restoreScheduled = false;
    if (state.active) enableMouseReportingForUi(ui);
  }, 0);
}

type MouseReportingGuardState = {
  active: boolean;
  allowDisable: boolean;
  restoreScheduled?: boolean;
  originalWrite?: (data: string) => void;
};

type GuardedTui = TUI & {
  [MOUSE_REPORTING_GUARD]?: MouseReportingGuardState;
};

function createWheelScroller(scrollable: ScrollableChatContainer, requestRender: () => void): (direction: "up" | "down") => void {
  let pendingLines = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    timer = undefined;
    if (pendingLines === 0) return;

    const maxLines = readPositiveIntegerEnv("PITUI_WHEEL_MAX_LINES_PER_FRAME", 4);
    const lines = clamp(pendingLines, -maxLines, maxLines);
    pendingLines -= lines;

    if (lines < 0) scrollable.scrollUp(-lines);
    else if (lines > 0) scrollable.scrollDown(lines);
    requestRender();

    if (pendingLines !== 0) timer = setTimeout(flush, 16);
  };

  return (direction) => {
    const step = readPositiveIntegerEnv("PITUI_WHEEL_LINES", 1);
    pendingLines += direction === "up" ? -step : step;
    if (!timer) timer = setTimeout(flush, 8);
  };
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

type MouseEvent =
  | { kind: "wheel"; direction: "up" | "down"; x: number; y: number }
  | { kind: "press" | "drag" | "release"; x: number; y: number };

function parseMouseEvent(data: string): MouseEvent | undefined {
  const matches = [...data.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)];
  const match = matches.at(-1);
  if (!match) return undefined;

  const button = Number.parseInt(match[1]!, 10);
  const x = Number.parseInt(match[2]!, 10);
  const y = Number.parseInt(match[3]!, 10);
  const eventType = match[4];

  if ((button & 64) !== 0 && eventType === "M") {
    return { kind: "wheel", direction: (button & 1) === 0 ? "up" : "down", x, y };
  }
  if (eventType === "m") return { kind: "release", x, y };
  if ((button & 32) !== 0) return { kind: "drag", x, y };
  if ((button & 3) === 0) return { kind: "press", x, y };
  return undefined;
}

function copyToClipboard(text: string): void {
  const command = process.platform === "darwin" ? "pbcopy" : undefined;
  if (!command) return;

  const child = spawn(command, { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.end(text);
}

function assertNativeShape(internals: InteractiveModeInternals): void {
  const missing = [
    "ui",
    "chatContainer",
    "headerContainer",
    "pendingMessagesContainer",
    "statusContainer",
    "widgetContainerAbove",
    "editorContainer",
    "widgetContainerBelow",
    "footer",
  ].filter((key) => !(key in internals));
  if (missing.length > 0) {
    throw new Error(`pi-newtui cannot patch this Pi version; missing InteractiveMode fields: ${missing.join(", ")}`);
  }
  if (!internals.ui?.terminal) {
    throw new Error("pi-newtui cannot patch this Pi version; InteractiveMode.ui.terminal is unavailable");
  }
  if (!Array.isArray(internals.chatContainer.children)) {
    throw new Error("pi-newtui cannot patch this Pi version; chatContainer is not Container-compatible");
  }
}

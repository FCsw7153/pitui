import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { sliceByColumn } from "@earendil-works/pi-tui/dist/utils.js";
import { captureCopyMetadata, readCopyMetadata, stripCopyMetadata } from "./copy-metadata.js";

export type ScrollableChatContainerOptions = {
  getViewportRows(): number;
  getFixedComponents(): Component[];
  getRowsBefore?(width: number): number;
  getViewportTop?(): number;
};

const DEFAULT_RENDER_CACHE_MAX_LINES = 20_000;
const DEFAULT_RENDER_CACHE_MAX_CHARS = 4_000_000;

export class ScrollableChatContainer implements Component {
  children: Component[] = [];
  private followBottom = true;
  private topLine = 0;
  private lastTotalLines = 0;
  private lastViewportRows = 1;
  private lastVisibleLines: string[] = [];
  private lastRowsBefore = 0;
  private lastFrameTopRows = 0;
  private renderCache?: RenderCache;
  private renderVersion = 0;
  private selection?: {
    anchor: SelectionPoint;
    focus: SelectionPoint;
  };

  constructor(private readonly options: ScrollableChatContainerOptions) {}

  get isAtBottom(): boolean {
    return this.followBottom;
  }

  addChild(component: Component): void {
    this.watchChild(component);
    this.children.push(component);
    this.markRenderCacheDirty();
  }

  prependChildren(components: Component[]): void {
    for (const component of components) this.watchChild(component);
    this.children.unshift(...components);
    this.markRenderCacheDirty();
  }

  removeChild(component: Component): void {
    const index = this.children.indexOf(component);
    if (index !== -1) {
      this.children.splice(index, 1);
      this.unwatchChild(component);
      this.markRenderCacheDirty();
    }
  }

  clear(): void {
    for (const child of this.children) this.unwatchChild(child);
    this.children = [];
    this.followBottom = true;
    this.topLine = 0;
    this.markRenderCacheDirty();
  }

  invalidate(): void {
    this.markRenderCacheDirty();
    for (const child of this.children) child.invalidate?.();
  }

  scrollUp(lines?: number): void {
    const page = lines ?? Math.max(1, this.lastViewportRows - 2);
    const maxStart = this.currentMaxStart();
    const currentStart = this.followBottom ? maxStart : this.topLine;
    this.topLine = clamp(currentStart - page, 0, maxStart);
    this.followBottom = maxStart === 0;
  }

  scrollDown(lines?: number): void {
    const page = lines ?? Math.max(1, this.lastViewportRows - 2);
    const wasFollowing = this.followBottom;
    const maxStart = this.currentMaxStart();
    const currentStart = wasFollowing ? maxStart : this.topLine;
    this.topLine = clamp(currentStart + page, 0, maxStart);
    this.followBottom = wasFollowing || maxStart === 0;
  }

  jumpBottom(): void {
    this.followBottom = true;
    this.topLine = this.currentMaxStart();
  }

  beginSelection(x: number, y: number): void {
    const point = this.toContentPoint(x, y);
    this.selection = { anchor: point, focus: point };
  }

  updateSelection(x: number, y: number): void {
    if (!this.selection) return;
    this.selection.focus = this.toContentPoint(x, y);
  }

  finishSelection(): string {
    if (!this.selection) return "";
    const text = this.getSelectedText();
    this.selection = undefined;
    return text;
  }

  render(width: number): string[] {
    const allLines = this.renderChildren(width);
    const viewportRows = this.computeViewportRows(width);
    const framed = viewportRows >= 4 && width >= 12;
    const contentRows = framed ? viewportRows - 2 : viewportRows;
    this.lastRowsBefore = this.options.getRowsBefore?.(width) ?? 0;
    this.lastFrameTopRows = framed ? 1 : 0;
    this.lastTotalLines = allLines.length;
    this.lastViewportRows = contentRows;
    const maxStart = this.currentMaxStart();
    const start = this.followBottom ? maxStart : clamp(this.topLine, 0, maxStart);
    this.topLine = start;
    const visible = allLines.slice(start, start + contentRows);
    while (visible.length < contentRows) visible.push("");
    this.lastVisibleLines = visible;
    const renderedVisible = this.applySelection(visible.map(stripCopyMetadata), width);
    if (!framed) return renderedVisible;
    return [this.topBorder(width), ...renderedVisible, this.bottomBorder(width)];
  }

  private renderChildren(width: number): string[] {
    if (isRenderCacheEnabled() && this.renderCache && this.renderCache.width === width && this.renderCache.version === this.renderVersion) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];
    for (const child of this.children) {
      lines.push(...captureCopyMetadata(() => child.render(width)));
    }
    this.renderCache = isRenderCacheEnabled() && shouldCacheRenderedLines(lines) ? { width, version: this.renderVersion, lines } : undefined;
    return lines;
  }

  private watchChild(component: Component): void {
    const mutable = component as PatchedComponent;
    if (!mutable[CHILD_INVALIDATE_PATCH]) {
      mutable[CHILD_INVALIDATE_PATCH] = {
        containers: new Set(),
        originalMethods: new Map(),
      };
      for (const methodName of CHILD_MUTATION_METHODS) {
        patchChildMutationMethod(mutable, methodName);
      }
    }
    mutable[CHILD_INVALIDATE_PATCH]!.containers.add(this);
  }

  private unwatchChild(component: Component): void {
    (component as PatchedComponent)[CHILD_INVALIDATE_PATCH]?.containers.delete(this);
  }

  markRenderCacheDirty(): void {
    this.renderVersion += 1;
    this.renderCache = undefined;
  }

  private computeViewportRows(width: number): number {
    const fixedRows = this.options
      .getFixedComponents()
      .reduce((sum, component) => sum + component.render(width).length, 0);
    return Math.max(1, this.options.getViewportRows() - fixedRows);
  }

  private currentMaxStart(): number {
    return Math.max(0, this.lastTotalLines - this.lastViewportRows);
  }

  private topBorder(width: number): string {
    const status = this.isAtBottom ? "bottom" : `history @${this.topLine + 1}`;
    return frameLine(width, ` pi-newtui messages · ${status} `, "┌", "┐");
  }

  private bottomBorder(width: number): string {
    return frameLine(width, " Wheel/Page scroll · drag to copy · Esc bottom ", "└", "┘");
  }

  private toContentPoint(x: number, y: number): SelectionPoint {
    const screenRow = Math.max(0, y - 1);
    const logicalRow = screenRow + Math.max(0, this.options.getViewportTop?.() ?? 0);
    const row = logicalRow - this.lastRowsBefore - this.lastFrameTopRows;
    return {
      row: clamp(row, 0, Math.max(0, this.lastVisibleLines.length - 1)),
      col: Math.max(0, x - 1),
    };
  }

  private applySelection(lines: string[], width: number): string[] {
    const range = this.selectionRange();
    if (!range) return lines;

    return lines.map((line, row) => {
      const selected = selectedColumnsForRow(range, row, line, width);
      if (!selected) return line;
      const renderedLine = stripCopyMetadata(line);
      const before = sliceByColumn(renderedLine, 0, selected.start, true);
      const middle = sliceByColumn(renderedLine, selected.start, selected.end - selected.start, true);
      const after = sliceByColumn(renderedLine, selected.end, Math.max(0, width - selected.end), true);
      return before + "\x1b[7m" + middle + "\x1b[27m" + after;
    });
  }

  private getSelectedText(): string {
    const range = this.selectionRange();
    if (!range) return "";

    const selectedLines: string[] = [];
    for (let row = range.start.row; row <= range.end.row; row++) {
      const line = this.lastVisibleLines[row] ?? "";
      const selected = selectedColumnsForRow(range, row, stripCopyMetadata(line), Number.POSITIVE_INFINITY);
      if (!selected) continue;
      const copyLine = copyTextForSelection(line, selected.start, selected.end);
      if (copyLine === undefined) continue;
      selectedLines.push(readCopyMetadata(line) ? copyLine : copyLine.trimEnd());
    }
    return trimBoundaryBlankLines(selectedLines).join("\n");
  }

  private selectionRange(): SelectionRange | undefined {
    if (!this.selection) return undefined;
    const { anchor, focus } = this.selection;
    if (anchor.row < focus.row || (anchor.row === focus.row && anchor.col <= focus.col)) {
      return { start: anchor, end: focus };
    }
    return { start: focus, end: anchor };
  }
}

type RenderCache = {
  width: number;
  version: number;
  lines: string[];
};

const CHILD_INVALIDATE_PATCH = Symbol.for("pi-newtui.scrollable-child-invalidate-patch");
const CHILD_MUTATION_METHODS = [
  "invalidate",
  "setText",
  "setCustomBgFn",
  "setLines",
  "setExpanded",
  "setHideThinkingBlock",
  "setHiddenThinkingLabel",
  "updateContent",
  "updateArgs",
  "setArgsComplete",
  "updateResult",
  "setShowImages",
  "setImageWidthCells",
  "appendOutput",
  "setComplete",
  "updateDisplay",
  "addChild",
  "removeChild",
  "clear",
  "setMessage",
  "setIndicator",
] as const;

type ChildMutationMethod = (typeof CHILD_MUTATION_METHODS)[number];

type ChildInvalidatePatch = {
  containers: Set<ScrollableChatContainer>;
  originalMethods: Map<ChildMutationMethod, (...args: unknown[]) => unknown>;
};

type PatchedComponent = Component & {
  [key: string]: unknown;
  [CHILD_INVALIDATE_PATCH]?: ChildInvalidatePatch;
};

function patchChildMutationMethod(component: PatchedComponent, methodName: ChildMutationMethod): void {
  const originalMethod = component[methodName];
  if (typeof originalMethod !== "function") return;

  component[CHILD_INVALIDATE_PATCH]!.originalMethods.set(methodName, originalMethod as (...args: unknown[]) => unknown);
  component[methodName] = function patchedChildMutationMethod(this: Component, ...args: unknown[]): unknown {
    const patch = (this as PatchedComponent)[CHILD_INVALIDATE_PATCH];
    for (const container of patch?.containers ?? []) container.markRenderCacheDirty();
    return patch?.originalMethods.get(methodName)?.apply(this, args);
  };
}

type SelectionPoint = {
  row: number;
  col: number;
};

type SelectionRange = {
  start: SelectionPoint;
  end: SelectionPoint;
};

function isRenderCacheEnabled(): boolean {
  const value = process.env.PITUI_RENDER_CACHE ?? "";
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function shouldCacheRenderedLines(lines: string[]): boolean {
  const maxLines = readPositiveIntegerEnv("PITUI_RENDER_CACHE_MAX_LINES", DEFAULT_RENDER_CACHE_MAX_LINES);
  if (lines.length > maxLines) return false;

  const maxChars = readPositiveIntegerEnv("PITUI_RENDER_CACHE_MAX_CHARS", DEFAULT_RENDER_CACHE_MAX_CHARS);
  let chars = 0;
  for (const line of lines) {
    chars += line.length;
    if (chars > maxChars) return false;
  }
  return true;
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function selectedColumnsForRow(
  range: SelectionRange,
  row: number,
  line: string,
  width: number,
): { start: number; end: number } | undefined {
  if (row < range.start.row || row > range.end.row) return undefined;
  const lineWidth = Math.max(visibleWidth(line), width === Number.POSITIVE_INFINITY ? 0 : width);
  const start = row === range.start.row ? range.start.col : 0;
  const end = row === range.end.row ? range.end.col : lineWidth;
  if (end <= start) return undefined;
  return { start: Math.max(0, start), end: Math.max(0, end) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function trimBoundaryBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === "") start += 1;
  while (end > start && lines[end - 1] === "") end -= 1;
  return lines.slice(start, end);
}

function copyTextForSelection(line: string, selectedStart: number, selectedEnd: number): string | undefined {
  const metadata = readCopyMetadata(line);
  if (metadata) {
    if (metadata.text === null) return undefined;
    const startCol = metadata.startCol ?? 0;
    const copyStart = Math.max(0, selectedStart - startCol);
    const copyEnd = Math.max(copyStart, selectedEnd - startCol);
    const copyWidth = visibleWidth(metadata.text);
    if (selectedStart <= startCol && selectedEnd >= startCol + copyWidth) return metadata.text;
    return sliceByColumn(metadata.text, copyStart, copyEnd - copyStart, true);
  }

  return stripAnsi(sliceByColumn(stripCopyMetadata(line), selectedStart, selectedEnd - selectedStart, true));
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[_^PX][\s\S]*?(?:\x1b\\|\x07))/g, "");
}

function frameLine(width: number, label: string, left: string, right: string): string {
  if (width <= 2) return "";
  const safeLabel = label.length > width - 2 ? label.slice(0, Math.max(0, width - 3)) + "…" : label;
  const fill = Math.max(0, width - 2 - safeLabel.length);
  return left + safeLabel + "─".repeat(fill) + right;
}

import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { withCopyMetadata } from "./copy-metadata.js";

type MarkdownInstance = {
  theme: {
    codeBlock: (text: string) => string;
    codeBlockBorder: (text: string) => string;
    code?: (text: string) => string;
    italic?: (text: string) => string;
    listBullet: (text: string) => string;
    highlightCode?: (code: string, lang?: string) => string[];
  };
  options?: { preserveOrderedListMarkers?: boolean };
  getOrderedListMarker?: (item: MarkdownListItem) => string | undefined;
  getUnorderedListMarker?: (item: MarkdownListItem) => string | undefined;
  renderToken: (token: MarkdownToken, width: number, nextTokenType?: string, styleContext?: unknown) => string[];
  renderInlineTokens?: (tokens: MarkdownToken[], styleContext?: unknown) => string;
  renderList?: (token: MarkdownListToken, depth: number, width: number, styleContext?: unknown) => string[];
};

type MarkdownToken = {
  type: string;
  text?: string;
  raw?: string;
  lang?: string;
  tokens?: MarkdownToken[];
};

type MarkdownListItem = {
  raw: string;
  task?: boolean;
  checked?: boolean;
  tokens: MarkdownToken[];
};

type MarkdownListToken = MarkdownToken & {
  ordered?: boolean;
  start?: number;
  loose?: boolean;
  items: MarkdownListItem[];
};

type MarkdownClass = {
  prototype: MarkdownInstance & Record<PropertyKey, unknown>;
};

const MARKDOWN_PATCHED = Symbol.for("pi-newtui.markdown-patched");

export async function installMarkdownPatch(): Promise<void> {
  const modules = await Promise.allSettled([
    import("@earendil-works/pi-tui/dist/components/markdown.js"),
    import(new URL("../../node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/components/markdown.js", import.meta.url).href),
  ]);

  for (const result of modules) {
    if (result.status !== "fulfilled") continue;
    const markdownClass = (result.value as { Markdown?: MarkdownClass }).Markdown;
    if (markdownClass) patchMarkdownClass(markdownClass);
  }
}

function patchMarkdownClass(markdownClass: MarkdownClass): void {
  const prototype = markdownClass.prototype;
  if (prototype[MARKDOWN_PATCHED]) return;
  prototype[MARKDOWN_PATCHED] = true;

  prototype.renderList = function patchedRenderList(
    this: MarkdownInstance,
    token: MarkdownListToken,
    depth: number,
    width: number,
    styleContext?: unknown,
  ): string[] {
    return renderList(this, token, depth, width, styleContext);
  };

  const originalRenderToken = prototype.renderToken;
  prototype.renderToken = function patchedRenderToken(
    this: MarkdownInstance,
    token: MarkdownToken,
    width: number,
    nextTokenType?: string,
    styleContext?: unknown,
  ): string[] {
    if (token.type === "code") {
      return renderCodeBlock(this, token.text ?? "", token.lang ?? "", width, nextTokenType);
    }

    const mathBlock = getMathBlock(token);
    if (mathBlock) {
      return renderMathBlock(this, mathBlock, width, nextTokenType);
    }

    return originalRenderToken
      .call(this, token, width, nextTokenType, styleContext)
      .map((line) => renderInlineMath(this, line));
  };
}

function renderList(
  markdown: MarkdownInstance,
  token: MarkdownListToken,
  depth: number,
  width: number,
  styleContext?: unknown,
): string[] {
  const lines: string[] = [];
  const indent = "    ".repeat(depth);
  const startNumber = typeof token.start === "number" ? token.start : 1;

  for (let index = 0; index < token.items.length; index++) {
    const item = token.items[index];
    const isLastItem = index === token.items.length - 1;
    const bullet = token.ordered
      ? markdown.options?.preserveOrderedListMarkers
        ? markdown.getOrderedListMarker?.(item) ?? `${startNumber + index}. `
        : `${startNumber + index}. `
      : markdown.options?.preserveOrderedListMarkers
        ? normalizeUnorderedMarker(markdown.getUnorderedListMarker?.(item), depth)
        : unorderedMarker(depth);
    const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
    const marker = bullet + taskMarker;
    const firstPrefix = indent + markdown.theme.listBullet(marker);
    const continuationPrefix = indent + " ".repeat(visibleWidth(marker));
    const itemWidth = Math.max(1, width - visibleWidth(firstPrefix));
    let renderedAnyLine = false;

    for (const itemToken of item.tokens) {
      if (itemToken.type === "list") {
        lines.push(...renderList(markdown, itemToken as MarkdownListToken, depth + 1, width, styleContext));
        renderedAnyLine = true;
        continue;
      }

      const itemLines = markdown.renderToken(itemToken, itemWidth, undefined, styleContext);
      for (const line of itemLines) {
        for (const wrappedLine of wrapTextWithAnsi(line, itemWidth)) {
          const linePrefix = renderedAnyLine ? continuationPrefix : firstPrefix;
          lines.push(linePrefix + wrappedLine);
          renderedAnyLine = true;
        }
      }
    }

    if (!renderedAnyLine) lines.push(firstPrefix);
    if (token.loose && !isLastItem) lines.push("");
  }

  return lines;
}

function unorderedMarker(depth: number): string {
  return `${depth % 2 === 0 ? "•" : "◦"} `;
}

function normalizeUnorderedMarker(marker: string | undefined, depth: number): string {
  return marker && marker.trim() !== "" ? unorderedMarker(depth) : unorderedMarker(depth);
}

function renderCodeBlock(markdown: MarkdownInstance, code: string, lang: string, width: number, nextTokenType?: string): string[] {
  const contentWidth = Math.max(8, width);
  const innerWidth = Math.max(1, contentWidth - 4);
  const label = lang.trim() ? ` ${lang.trim()} ` : " code ";
  const lines = [withCopyMetadata(border(markdown, "┌", "┐", contentWidth, label), { text: null })];
  const highlighted = markdown.theme.highlightCode
    ? markdown.theme.highlightCode(code.replace(/\n$/, ""), lang.trim() || undefined)
    : code.replace(/\n$/, "").split("\n").map((line) => markdown.theme.codeBlock(line));

  const sourceLines = code.replace(/\n$/, "").split("\n");
  let sourceIndex = 0;
  for (const rawLine of highlighted.length > 0 ? highlighted : [""]) {
    const copySourceLine = sourceLines[sourceIndex] ?? "";
    sourceIndex += 1;
    const wrapped = wrapTextWithAnsi(rawLine, innerWidth);
    for (const [wrappedIndex, wrappedLine] of (wrapped.length > 0 ? wrapped : [""]).entries()) {
      const copyText = wrappedIndex === 0 ? copySourceLine : null;
      lines.push(withCopyMetadata(
        markdown.theme.codeBlockBorder("│ ") + padAnsi(wrappedLine, innerWidth) + markdown.theme.codeBlockBorder(" │"),
        { text: copyText, startCol: 2 },
      ));
    }
  }
  lines.push(withCopyMetadata(markdown.theme.codeBlockBorder("└" + "─".repeat(Math.max(0, contentWidth - 2)) + "┘"), { text: null }));
  if (nextTokenType && nextTokenType !== "space") lines.push("");
  return lines;
}

function renderMathBlock(markdown: MarkdownInstance, math: string, width: number, nextTokenType?: string): string[] {
  const contentWidth = Math.max(8, width);
  const innerWidth = Math.max(1, contentWidth - 4);
  const lines = [border(markdown, "╭", "╮", contentWidth, " math ")];
  for (const rawLine of math.trim().split("\n")) {
    const styled = styleMath(markdown, rawLine.trim());
    const wrapped = wrapTextWithAnsi(styled, innerWidth);
    for (const wrappedLine of wrapped.length > 0 ? wrapped : [""]) {
      lines.push(markdown.theme.codeBlockBorder("│ ") + padAnsi(wrappedLine, innerWidth) + markdown.theme.codeBlockBorder(" │"));
    }
  }
  lines.push(markdown.theme.codeBlockBorder("╰" + "─".repeat(Math.max(0, contentWidth - 2)) + "╯"));
  if (nextTokenType && nextTokenType !== "space") lines.push("");
  return lines;
}

function getMathBlock(token: MarkdownToken): string | undefined {
  if (token.type !== "paragraph" && token.type !== "text") return undefined;
  const raw = (token.raw ?? token.text ?? "").trim();
  if (raw.startsWith("$$") && raw.endsWith("$$") && raw.length >= 4) {
    return raw.slice(2, -2).trim();
  }
  if (raw.startsWith("\\[") && raw.endsWith("\\]") && raw.length >= 4) {
    return raw.slice(2, -2).trim();
  }
  return undefined;
}

function renderInlineMath(markdown: MarkdownInstance, text: string): string {
  return text
    .replace(/\\\((.+?)\\\)/g, (_match, expr: string) => styleMath(markdown, expr.trim()))
    .replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_match, expr: string) => styleMath(markdown, expr.trim()));
}

function styleMath(markdown: MarkdownInstance, text: string): string {
  const styled = markdown.theme.code ? markdown.theme.code(text) : markdown.theme.codeBlock(text);
  return markdown.theme.italic ? markdown.theme.italic(styled) : styled;
}

function border(markdown: MarkdownInstance, left: string, right: string, width: number, label: string): string {
  const safeLabel = visibleWidth(label) > width - 2 ? truncateToWidth(label, Math.max(0, width - 3), "…") : label;
  const fill = Math.max(0, width - 2 - visibleWidth(safeLabel));
  return markdown.theme.codeBlockBorder(left + safeLabel + "─".repeat(fill) + right);
}

function padAnsi(text: string, width: number): string {
  const truncated = visibleWidth(text) > width ? truncateToWidth(text, width, "") : text;
  return truncated + " ".repeat(Math.max(0, width - visibleWidth(truncated)));
}

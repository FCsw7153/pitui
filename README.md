# pi-newtui

`pi-newtui` is a parity-first UI patch for Pi.

It does **not** implement a second agent client. It runs Pi's native `main(args)` and native `InteractiveMode`; the runtime changes are small TUI patches for the chat viewport, startup chrome, selection/copy, and Markdown rendering while native Pi logic stays intact.

## Contract

Non-negotiable behavior:

- Agent, tools, model handling, sessions, settings, project trust, command routing, extensions, skills, prompt templates, retry, compaction, import/export/share/copy, login/logout, and all other operation logic must stay native Pi logic.
- `pi-newtui` must not reimplement slash command semantics or maintain a separate session/runtime flow.
- UI changes may be incomplete at first, but missing UI polish must not remove native Pi capabilities.

## Current Patch

Implemented:

- Calls native Pi CLI entrypoint: `main(process.argv.slice(2))`.
- Monkey-patches `InteractiveMode.init()` before native initialization.
- Replaces `chatContainer` with `ScrollableChatContainer` by default so the editor/footer stay fixed while messages scroll internally.
- Moves native startup help/header content into scrollable message history so it no longer permanently consumes top screen space.
- Supports mouse wheel / trackpad scrolling inside the message viewport.
- Supports app-level drag selection inside messages; releasing the drag copies semantic plain text to the macOS clipboard.
- Adds `PageUp` / `PageDown` / `Escape` keyboard navigation for the message viewport.
- Patches native Pi Markdown rendering for bullet lists, boxed code blocks, and terminal-styled inline/block math.
- Optional fallback: `PITUI_INTERNAL_VIEWPORT=0 pitui` disables the internal viewport and returns to native terminal scrollback.

Not yet implemented:

- A formal parity test harness against native Pi interactive flows.

## Install / Run

From this folder:

```bash
npm install
npm run build
npm run dev -- [native pi args...]
```

After linking:

```bash
npm link
pitui [native pi args...]
```

Examples:

```bash
pitui
pitui --continue
pitui --resume
pitui --session /path/to/session.jsonl
pitui --model cpa/gpt-5.5:xhigh
pitui --cwd /path/to/project
```

`pitui --help` should show the native Pi help text, not a custom help surface.

`pitui` uses an internal message viewport by default so the input/editor area remains fixed. Because terminal mouse tracking is needed for that, text copy is handled by `pitui`: drag inside the messages panel, release, and the selected text is copied to the macOS clipboard. Use `PITUI_INTERNAL_VIEWPORT=0 pitui` only if you want native terminal scrollback instead.

The viewport keeps a bounded in-memory render cache for smoother scrolling and selection. It does not write cache data to disk. Defaults: up to `20,000` rendered lines or about `4,000,000` characters for the current terminal width only. Disable with `PITUI_RENDER_CACHE=0 pitui`, or tune with `PITUI_RENDER_CACHE_MAX_LINES` / `PITUI_RENDER_CACHE_MAX_CHARS`.

## Architecture

```text
pitui
  ├─ installNativeInteractivePatch()
  ├─ installMarkdownPatch()
  └─ native Pi main(args)
       └─ native InteractiveMode
            ├─ chatContainer replaced with ScrollableChatContainer
            ├─ native startup header moved into messages
            └─ Markdown rendering patched
```

Everything outside the chat viewport patch remains Pi-owned.

## Files

- `src/main.ts` installs the UI patch and calls native Pi `main(args)`.
- `src/native/install-native-interactive-patch.ts` patches native `InteractiveMode.init()`.
- `src/native/scrollable-chat-container.ts` implements the scrollable component contract and semantic selection/copy.
- `src/native/copy-metadata.ts` stores hidden per-line copy metadata for rendered lines.
- `src/native/markdown-patch.ts` patches native Pi Markdown rendering without changing Pi logic.
- `docs/DESIGN.md` explains the parity-first design and allowed change boundary.

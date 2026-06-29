# pi-newtui Design

## Principle

`pi-newtui` is not a new Pi client. It is a UI patch on top of native Pi interactive mode.

The user requirement is strict:

> All agent behavior and all operation logic must be identical to native Pi. Only the TUI presentation may change.

That means the following must remain native Pi-owned:

- CLI parsing and startup flow
- project trust decisions
- settings discovery and mutation
- model selection and cycling
- session creation, resume, fork, clone, tree navigation, import, export, share, copy
- slash command routing
- extension commands, shortcuts, widgets, dialogs, selectors, custom tools, custom renderers
- skills and prompt templates
- context file loading
- tool enable/disable logic
- user input hooks
- image handling
- compaction and auto-compaction
- auto-retry
- bash mode
- telemetry/update/startup notices
- shutdown and terminal cleanup

If a feature cannot stay on the native Pi path, it is not complete.

## Architecture Decision

The earlier SDK-client approach was rejected because it reimplemented operation logic:

```text
custom AgentSession creation
custom ChatStore
custom slash command handling
custom model/session lists
custom prompt submission
```

That can produce something that looks similar, but it cannot guarantee native parity.

The parity-first approach is now:

```text
pi-newtui src/main.ts
  installNativeInteractivePatch()
  installMarkdownPatch()
  await piMain(process.argv.slice(2))

Pi native main(args)
  parses native CLI args
  creates native runtime
  creates native InteractiveMode
  runs all native logic

Patch
  replaces InteractiveMode.chatContainer with ScrollableChatContainer by default
  moves native startup header into scrollable message history
  adds app-level message selection/copy
  patches native Markdown rendering presentation
```

## Current UI Patch

By default, `pitui` replaces `InteractiveMode.chatContainer` with `ScrollableChatContainer`. This keeps the editor/footer fixed while messages scroll internally.

The patch moves the fixed startup header into scrollable message history so redundant help text does not permanently consume top screen space. Native Pi's footer/status area still shows model, cwd, token, provider, and related live state.

`ScrollableChatContainer` implements the same component-facing methods as Pi's `Container`:

- `children`
- `addChild(component)`
- `removeChild(component)`
- `clear()`
- `invalidate()`
- `render(width)`

The container clips rendered output to `terminal rows - fixed native component rows`, keeping editor/footer fixed with mouse wheel, trackpad, `PageUp`, and `PageDown` navigation. While viewing history, it anchors the viewport by absolute top line so streaming appends do not shift the content under the user; only explicit bottom mode follows new output. It keeps a bounded in-memory render cache for the current terminal width so scroll/selection refreshes do not re-render the full chat history every frame. The cache never writes to disk, is skipped for very large histories, and can be disabled with `PITUI_RENDER_CACHE=0`.

Because terminal-native drag selection is not available when mouse tracking is enabled, `pitui` implements app-level selection for the message viewport: drag inside the messages panel to highlight text, release to copy semantic plain text to the macOS clipboard. Rendered lines may carry internal-only hidden copy metadata, so code blocks can display as boxes while copying their original code content; the metadata is stripped before terminal output and disabled for `PITUI_INTERNAL_VIEWPORT=0`. Optional fallback: `PITUI_INTERNAL_VIEWPORT=0 pitui` disables the internal viewport and returns to native terminal scrollback.

## Input Patch

The viewport adds only presentation-level input handling:

- Mouse wheel / trackpad: coalesced small-step scrolling in the chat viewport
- Mouse drag in messages: highlight selectable message text
- Mouse release after drag: copy selected semantic plain text to clipboard
- `PageUp`: scroll chat viewport up
- `PageDown`: scroll chat viewport down
- `Escape`: if history is scrolled, jump back to bottom

All other input continues through Pi's native input listeners and focused editor/overlay handling.

## Why This Preserves Logic

The patch does not call `AgentSession.prompt()`, does not parse slash commands, does not select models, does not switch sessions, and does not bind extensions.

Those operations happen only in native Pi `main()` / `InteractiveMode` / `AgentSessionRuntime`.

## Risks

This patch relies on private `InteractiveMode` property names such as `chatContainer`, `ui`, `headerContainer`, and `editorContainer`. In the compiled JavaScript these are normal properties, but they are not public API.

Mitigations:

- Pin `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` to the exact native version being targeted.
- Add a startup assertion/parity check before patching private fields.
- Keep the patch small and fail fast if Pi internals change.
- Keep render caching bounded and in-memory only; allow `PITUI_RENDER_CACHE=0` for diagnostics.
- Prefer upstreaming a public hook if this proves useful.

## Next UI Work

Current renderer patch:

- `src/native/markdown-patch.ts` patches Pi's native `Markdown.renderToken()`.
- Unordered list markers render as bullets (`•` / `◦`) instead of raw source `-` markers.
- Code fences render as boxed terminal code blocks instead of visible raw triple-backtick fences.
- `$$...$$` and `\\[...\\]` render as math blocks.
- `$...$` and `\\(...\\)` render as styled inline math.
- The patch changes presentation only; markdown parsing and message creation remain native Pi-owned.

Allowed next work:

- Add a small visual scroll indicator.
- Improve math rendering beyond terminal text styling if a safe terminal image/SVG path is available.
- Add tests that verify native CLI help/version and smoke-test interactive startup in a PTY.

Disallowed next work:

- Reimplement `/model`, `/resume`, `/settings`, `/login`, `/tree`, or any other Pi behavior in `pi-newtui`.
- Maintain separate session state outside native Pi.
- Create a custom prompt submission path.

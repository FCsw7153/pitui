#!/usr/bin/env node
import { main as piMain } from "@earendil-works/pi-coding-agent";
import { installMarkdownPatch } from "./native/markdown-patch.js";
import { installNativeInteractivePatch } from "./native/install-native-interactive-patch.js";

installNativeInteractivePatch();
await installMarkdownPatch();

piMain(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});

export type CopyLineMetadata = {
  text: string | null;
  startCol?: number;
};

const COPY_PREFIX = "\x1b_pi-copy:";
const COPY_SUFFIX = "\x07";
const COPY_PATTERN = /\x1b_pi-copy:([A-Za-z0-9+/=]+)\x07/g;
let captureDepth = 0;

export function captureCopyMetadata<T>(render: () => T): T {
  captureDepth += 1;
  try {
    return render();
  } finally {
    captureDepth -= 1;
  }
}

export function withCopyMetadata(line: string, metadata: CopyLineMetadata): string {
  if (!isCopyMetadataEnabled() || captureDepth === 0) return line;
  return encodeCopyMetadata(metadata) + line;
}

export function readCopyMetadata(line: string): CopyLineMetadata | undefined {
  COPY_PATTERN.lastIndex = 0;
  const match = COPY_PATTERN.exec(line);
  if (!match) return undefined;

  try {
    return JSON.parse(Buffer.from(match[1]!, "base64").toString("utf8")) as CopyLineMetadata;
  } catch {
    return undefined;
  }
}

export function stripCopyMetadata(line: string): string {
  COPY_PATTERN.lastIndex = 0;
  return line.replace(COPY_PATTERN, "");
}

function isCopyMetadataEnabled(): boolean {
  const value = process.env.PITUI_INTERNAL_VIEWPORT ?? "";
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function encodeCopyMetadata(metadata: CopyLineMetadata): string {
  return COPY_PREFIX + Buffer.from(JSON.stringify(metadata), "utf8").toString("base64") + COPY_SUFFIX;
}

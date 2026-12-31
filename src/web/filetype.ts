/** Which files Claude can read. The page checks a file before the upload, and the server checks it again. */

export const MAX_FILE_BYTES = 32 * 1024 * 1024;

/** The endings of each type that Claude Code does not read as text. The first one is for a file with a wrong ending. */
const ENDINGS: Record<string, string[]> = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
  "application/pdf": [".pdf"],
};
const TEXT = "text/plain";

/** Finds the type from the content, because the name can say anything. Returns undefined if Claude cannot read it. */
export function typeOf(content: Uint8Array): string | undefined {
  const start = String.fromCharCode(...content.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF....WEBP/s.test(start)) return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
  // The same rule as git: a text has no zero byte.
  return content.includes(0) ? undefined : TEXT;
}

/** Says why Claude cannot read a file, or returns undefined. */
export function refusalOf(name: string, content: Uint8Array): string | undefined {
  if (content.length === 0) return `${name} is empty`;
  if (content.length > MAX_FILE_BYTES) return tooLarge(name);
  const type = typeOf(content);
  // The first bytes of a video are similar, so the brand matters.
  if (/^....ftyp(hei|hev|mif1|msf1)/s.test(String.fromCharCode(...content.subarray(0, 12)))) {
    return `${name} is a HEIC image, which Claude cannot read. Save it as JPEG or PNG first.`;
  }
  if (type === undefined) return `Claude cannot read ${name}. It reads images (PNG, JPEG, GIF, WebP), PDFs and text files.`;
  // Claude Code would send it to the API as an image, and each later request of the conversation could fail.
  if (type === TEXT && Object.values(ENDINGS).flat().some((ending) => name.toLowerCase().endsWith(ending))) {
    return `${name} is damaged: its content does not fit its ending`;
  }
  return undefined;
}

export function tooLarge(name: string): string {
  return `${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`;
}

/** Returns the ending that a name needs, because Claude Code reads the type from the ending. */
export function missingEnding(name: string, type: string | undefined): string {
  const endings = ENDINGS[type ?? ""] ?? [""];
  return endings.some((ending) => name.toLowerCase().endsWith(ending)) ? "" : (endings[0] ?? "");
}

export function isImage(type: string | undefined): boolean {
  return type?.startsWith("image/") ?? false;
}

export function isImageName(name: string): boolean {
  return Object.entries(ENDINGS).some(([type, endings]) => isImage(type) && endings.some((ending) => name.toLowerCase().endsWith(ending)));
}

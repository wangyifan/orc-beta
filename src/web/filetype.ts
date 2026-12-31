/** Which files the user can add to a prompt. The page checks a file before the upload, and the server checks it again. */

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
const ZIP = "application/zip";
/** The container of the old Office files. Other programs use it too, for example for .msi and .msg. */
const OLE = "application/x-ole-storage";
/** Each of these endings promises a content. A new Office file is a ZIP archive, and with a password it is an OLE file. */
const PROMISES: Record<string, string[]> = {
  ".zip": [ZIP],
  ".docx": [ZIP, OLE],
  ".docm": [ZIP, OLE],
  ".xlsx": [ZIP, OLE],
  ".xlsm": [ZIP, OLE],
  ".pptx": [ZIP, OLE],
  ".pptm": [ZIP, OLE],
};
/** These endings promise nothing, because some programs write RTF or HTML with them. */
const OLD_OFFICE = [".doc", ".xls", ".ppt"];
/** The endings that a file dialog must offer in addition to images, PDFs and texts. */
export const ARCHIVE_AND_OFFICE_ENDINGS = [...Object.keys(PROMISES), ...OLD_OFFICE];

/** Finds the type from the content, because the name can say anything. Returns undefined if no agent can use it. */
export function typeOf(content: Uint8Array): string | undefined {
  const start = String.fromCharCode(...content.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF....WEBP/s.test(start)) return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
  // The second one is an archive without files. orc never looks into an archive.
  if (start.startsWith("PK\x03\x04") || start.startsWith("PK\x05\x06")) return ZIP;
  if (start.startsWith("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")) return OLE;
  // The same rule as git: a text has no zero byte.
  return !content.includes(0) || isUtf16(content) ? TEXT : undefined;
}

/** The Read tool of Claude Code knows UTF-16 only with this byte order mark. It shows big-endian as garbage. */
function isUtf16(content: Uint8Array): boolean {
  if (content[0] !== 0xff || content[1] !== 0xfe || content.length % 2 !== 0) return false;
  return !new TextDecoder("utf-16le").decode(content).includes("\0");
}

/** Says why the user cannot add a file, or returns undefined. */
export function refusalOf(name: string, content: Uint8Array): string | undefined {
  if (content.length === 0) return `${name} is empty`;
  if (content.length > MAX_FILE_BYTES) return tooLarge(name);
  const type = typeOf(content);
  // The first bytes of a video are similar, so the brand matters.
  if (/^....ftyp(hei|hev|mif1|msf1)/s.test(String.fromCharCode(...content.subarray(0, 12)))) {
    return `${name} is a HEIC image, which Claude cannot read. Save it as JPEG or PNG first.`;
  }
  const ending = endingOf(name);
  // Claude Code would send a false image or PDF to the API, and each later request of the conversation could fail.
  const isFalseImage = (type === TEXT || type === ZIP) && Object.values(ENDINGS).flat().includes(ending);
  if (isFalseImage || PROMISES[ending]?.includes(type ?? "") === false) return `${name} is damaged: its content does not fit its ending`;
  if (type === undefined || (type === OLE && !ARCHIVE_AND_OFFICE_ENDINGS.includes(ending))) {
    return `Claude cannot read ${name}. You can add images (PNG, JPEG, GIF, WebP), PDFs, and text, HTML, Office and ZIP files.`;
  }
  return undefined;
}

/** Returns the ending in small letters, with its dot, or "". */
function endingOf(name: string): string {
  return /\.[a-z0-9]{1,10}$/i.exec(name)?.[0].toLowerCase() ?? "";
}

export function tooLarge(name: string): string {
  return `${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`;
}

/** Returns the ending that a name needs, because Claude Code reads the type from the ending. */
export function missingEnding(name: string, type: string | undefined): string {
  // Many types are ZIP archives, for example .docx and .jar, so each ending can be right.
  if (type === ZIP) return endingOf(name) === "" ? ".zip" : "";
  const endings = ENDINGS[type ?? ""] ?? [""];
  return endings.some((ending) => name.toLowerCase().endsWith(ending)) ? "" : (endings[0] ?? "");
}

export function isImage(type: string | undefined): boolean {
  return type?.startsWith("image/") ?? false;
}

export function isImageName(name: string): boolean {
  return Object.entries(ENDINGS).some(([type, endings]) => isImage(type) && endings.some((ending) => name.toLowerCase().endsWith(ending)));
}

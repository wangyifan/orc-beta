import type { ChatFile } from "../web/api.ts";
import { ARCHIVE_AND_OFFICE_ENDINGS, isImage, isImageName, MAX_FILE_BYTES, refusalOf, tooLarge, typeOf } from "../web/filetype.ts";
import { showNotice, upload } from "./client.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";

/**
 * An iPhone turns a HEIC photo into a JPEG only if the list names the types. On a computer, a list would hide text files
 * with a rare ending. The list has types and endings: some versions of Safari ignore endings, and WebKit has no rule for
 * "text/*". The endings are for Android, where Chrome writes "macroEnabled" in small letters and the system does not.
 */
const PHONE_TYPES = [
  ...["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf", "text/*", "text/html", "application/json", "application/zip"],
  ...["application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"],
  ...["wordprocessingml.document", "spreadsheetml.sheet", "presentationml.presentation"].map((type) => `application/vnd.openxmlformats-officedocument.${type}`),
  ...["word.document", "excel.sheet", "powerpoint.presentation"].map((type) => `application/vnd.ms-${type}.macroEnabled.12`),
  ...[".html", ".htm", ...ARCHIVE_AND_OFFICE_ENDINGS],
].join();
/** The size of a thumbnail in pixels. The style sheet shows it smaller, for sharp screens. */
const THUMBNAIL_PX = 160;

export interface Attachment {
  file: File;
  type: string | undefined;
  /** The names on the server, by session: each one reads only its own files. After an error of the prompt, the next try does not upload the file again. */
  readonly stored: Map<string, string>;
}

/** The files of the next prompt. The upload starts when the user sends the prompt. */
export class Attachments {
  readonly element = h("ul", { class: "attachments" });
  readonly button = h("button", { type: "button", class: "round attach", "aria-label": "Add files", title: "Add images, PDFs, text, HTML, Office or ZIP files" }, icon("plus"));
  /** Opens the file dialog of the browser. */
  readonly input = h("input", { type: "file", multiple: true, hidden: true, accept: matchMedia("(hover: none)").matches && PHONE_TYPES });
  private readonly items: Attachment[] = [];

  constructor() {
    const { button, input } = this;
    button.onclick = () => input.click();
    input.onchange = () => {
      void this.add([...(input.files ?? [])]);
      // The same file can come again after its removal.
      input.value = "";
    };
  }

  get isEmpty(): boolean {
    return this.items.length === 0;
  }

  async add(files: File[]): Promise<void> {
    for (const file of files) {
      try {
        const item = { file, type: await checkFile(file), stored: new Map<string, string>() };
        this.items.push(item);
        this.element.append(this.chip(item));
      } catch (error) {
        showNotice((error as Error).message, true);
      }
    }
  }

  get all(): Attachment[] {
    return [...this.items];
  }

  /** Brings back the files of a prompt that did not go out, before those that the user has added since then. */
  putBack(items: Attachment[]): void {
    this.items.unshift(...items);
    this.element.prepend(...items.map((item) => this.chip(item)));
  }

  /** Uploads what the session does not have yet. Returns the names on the server. */
  async upload(session: string, items: Attachment[], onProgress: (text: string) => void): Promise<string[]> {
    const names: string[] = [];
    for (const [i, item] of items.entries()) {
      onProgress(`Uploading ${i + 1} of ${items.length}…`);
      const stored = item.stored.get(session) ?? (await upload(session, item.file));
      item.stored.set(session, stored);
      names.push(stored);
    }
    onProgress("");
    return names;
  }

  clear(): void {
    this.items.length = 0;
    this.element.replaceChildren();
  }

  private chip(item: Attachment): HTMLElement {
    const { name } = item.file;
    const remove = h("button", { type: "button", "aria-label": `Remove ${name}`, title: "Remove" }, icon("close"));
    const chip = h("li", { title: name }, h("span", {}, name), remove);
    remove.onclick = () => {
      this.items.splice(this.items.indexOf(item), 1);
      chip.remove();
    };
    if (isImage(item.type)) void thumbnail(item.file).then((canvas) => canvas && chip.prepend(canvas));
    return chip;
  }
}

/** Returns the file as the chat shows it. It has no address before the upload. */
export function chatFile(session: string, { file, stored: names }: Attachment): ChatFile {
  const stored = names.get(session);
  if (stored === undefined) return { name: file.name, url: "", isImage: false };
  // The server puts 8 random characters and a "-" before the name.
  return { name: stored.slice(9), url: `/files/${session}/${encodeURIComponent(stored)}`, isImage: isImageName(stored) };
}

/** Returns the type of a file, or throws the reason why the user cannot add it. */
async function checkFile(file: File): Promise<string | undefined> {
  // Before the read, because a video can have many gigabytes.
  if (file.size > MAX_FILE_BYTES) throw new Error(tooLarge(file.name));
  let content: Uint8Array;
  try {
    content = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error(`the browser cannot read ${file.name}, for example because it is a folder`);
  }
  const refusal = refusalOf(file.name, content);
  if (refusal !== undefined) throw new Error(refusal);
  return typeOf(content);
}

/** A canvas needs no address for the image, so the policy of the page stays as it is. */
async function thumbnail(file: File): Promise<HTMLCanvasElement | undefined> {
  try {
    const image = await createImageBitmap(file);
    const scale = THUMBNAIL_PX / Math.min(image.width, image.height);
    const canvas = h("canvas", { width: THUMBNAIL_PX, height: THUMBNAIL_PX });
    const [width, height] = [image.width * scale, image.height * scale];
    canvas.getContext("2d")?.drawImage(image, (THUMBNAIL_PX - width) / 2, (THUMBNAIL_PX - height) / 2, width, height);
    image.close();
    return canvas;
  } catch {
    // The name is enough.
    return undefined;
  }
}

/** Returns the files of a paste, for example a screenshot. */
export function pastedFiles(data: DataTransfer | null): File[] {
  // Excel and Word add a picture of the copied text. The user means the text.
  if (!data || (data.types.includes("text/plain") && data.types.includes("text/html"))) return [];
  return [...data.files];
}

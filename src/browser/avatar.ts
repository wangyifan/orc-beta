import { h } from "./dom.ts";
import { Picture } from "./picture.ts";

/**
 * The picture of a lead, or the first letters of its domain on a color that stays the same for the name. The element
 * stays the same too: a row that draws again takes it over, so the picture does not load or flash again.
 */
export class Avatar {
  readonly element: HTMLElement;
  private readonly picture: Picture<HTMLImageElement>;

  constructor(domain: string) {
    const words = domain.split(/[-_]/).map((word) => word.charAt(0));
    const letters = h("span", {}, words.join("").slice(0, 2));
    this.element = h("span", { class: "avatar", "aria-hidden": "true" }, letters, h("i", { class: "dot" }));
    let hash = 0;
    for (const letter of domain) hash = (hash * 31 + letter.charCodeAt(0)) % 360;
    this.element.style.setProperty("--hue", String(hash));
    this.picture = new Picture(
      (version) => loadImage(`/api/avatar?${new URLSearchParams({ domain, version })}`),
      (image) => this.element.firstElementChild?.replaceWith(image ?? letters),
    );
  }

  /** Both come from the overview. `version` is absent if the lead has no picture. Only a picture uses `color`. */
  update(version: string | undefined, color: string | undefined): void {
    if (color === undefined) this.element.style.removeProperty("--beside");
    else this.element.style.setProperty("--beside", color);
    this.picture.update(version);
  }
}

/** Returns the image itself if another avatar shows it already. A promise would show the letters for a moment. */
function loadImage(src: string): HTMLImageElement | Promise<HTMLImageElement> {
  // "sync": the picture and the rest of the row appear together.
  const image = h("img", { alt: "", decoding: "sync", src });
  const prepare = () => {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (height > width) {
      image.className = "tall";
      // The part of the avatar that the picture leaves free.
      image.style.setProperty("--free", `${100 * (1 - width / height)}%`);
    }
    return image;
  };
  return image.complete && image.naturalWidth > 0 ? prepare() : image.decode().then(prepare);
}

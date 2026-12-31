import { h } from "./dom.ts";
import { Hover, placePreview } from "./hover.ts";

/** A narrow page has no place next to the leads. The width is the one in style.css. */
const CAN_HOVER = matchMedia("(hover: hover) and (width > 760px)");

/** Shows the picture of a lead in large while the mouse is over it. Letters have no preview. */
export class Preview {
  readonly element = h("div", { class: "preview", "aria-hidden": "true", hidden: true });
  private readonly hover = new Hover<HTMLElement>((avatar) => this.show(avatar));
  /** The avatar with an open preview, or the one that waits for the delay. A row that draws again keeps its avatar. */
  private avatar: HTMLElement | undefined;
  private mouse = { x: NaN, y: NaN };

  /** `rows` has the leads, and it scrolls. */
  constructor(rows: HTMLElement) {
    rows.addEventListener("mousemove", ({ target, buttons, clientX: x, clientY: y }) => {
      // The browser also sends this event if the page moves under a mouse that rests. That must not open a preview.
      if (x === this.mouse.x && y === this.mouse.y) return;
      this.mouse = { x, y };
      // The link of the row is above the avatar and gets all events, so only the position tells where the mouse is.
      // Not during a drag.
      this.move(buttons !== 0 ? undefined : (target as Element).closest(".lead")?.querySelector<HTMLElement>(".avatar"));
    });
    rows.addEventListener("mouseleave", () => {
      this.mouse = { x: NaN, y: NaN };
      this.move(undefined);
    });
    // Not "click": the button of the mouse can also start a drag or open a menu.
    rows.addEventListener("mousedown", () => this.hover.close());
    rows.addEventListener("scroll", () => this.hover.close());
    addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || this.element.hidden) return;
      // Escape must not also stop the turn in the chat.
      event.preventDefault();
      this.hover.close();
    });
    addEventListener("resize", () => this.refresh());
    // A row can draw again, move or go away, and an avatar can get a new picture. This runs before the browser paints.
    new MutationObserver(() => this.refresh()).observe(rows, { childList: true, subtree: true });
  }

  private refresh(): void {
    this.move(this.avatar);
    if (!this.element.hidden) this.show(this.avatar);
  }

  private move(avatar: HTMLElement | null | undefined): void {
    this.avatar = avatar && CAN_HOVER.matches && avatar.querySelector("img") && this.isUnderMouse(avatar) ? avatar : undefined;
    this.hover.move(this.avatar);
  }

  /** False for an avatar that is not on the page any more. */
  private isUnderMouse(avatar: HTMLElement): boolean {
    const { left, right, top, bottom } = avatar.getBoundingClientRect();
    const { x, y } = this.mouse;
    return x >= left && x < right && y >= top && y < bottom;
  }

  private show(avatar: HTMLElement | undefined): void {
    const image = avatar?.querySelector("img");
    this.element.hidden = !image;
    if (!avatar || !image) return;
    const picture = { width: image.naturalWidth, height: image.naturalHeight };
    const place = placePreview(avatar.getBoundingClientRect(), picture, { width: innerWidth, height: innerHeight });
    for (const [name, value] of Object.entries(place)) this.element.style.setProperty(name, `${value}px`);
    // The avatar has loaded this picture, so the copy is there at once and needs no request.
    if (this.element.querySelector("img")?.src !== image.src) this.element.replaceChildren(image.cloneNode());
  }
}

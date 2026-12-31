import { h } from "./dom.ts";
import { icon } from "./icons.ts";

interface Picture {
  url: string;
  /** Stands below the picture. */
  text: string;
  /** The path or the name of the file, for the tooltip. */
  file: string;
}

/** A small image of the chat. A click opens the picture over the page, and with Ctrl, Cmd or the middle button in a new tab. */
export function imageLink(picture: Picture, image: HTMLImageElement): HTMLAnchorElement {
  const { url, file } = picture;
  const onclick = (event: MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openPicture(picture, link);
  };
  const link = h("a", { href: url, target: "_blank", rel: "noopener", title: file, onclick }, image);
  return link;
}

/** Shows the whole picture. A click on it changes to its full size, which scrolls. The popup does not depend on the row of the chat. */
function openPicture({ url, text, file }: Picture, link: HTMLElement): void {
  const name = text || file;
  const image = h("img", { alt: name });
  const zoom = h("button", { type: "button", class: "zoom", disabled: true }, image);
  const stage = h("div", { class: "stage" }, zoom);
  const tab = h("a", { href: url, target: "_blank", rel: "noopener" }, "Open in a new tab");
  const close = h("button", { type: "button", class: "quiet", "aria-label": "Close", title: "Close (Esc)", autofocus: true, onclick: () => dialog.close() }, icon("close"));
  const dialog = h("dialog", { class: "image-popup", "aria-label": name }, h("header", {}, tab, close), stage, text !== "" && h("p", {}, text));

  const showSize = (isFull: boolean) => {
    dialog.classList.toggle("full", isFull);
    zoom.title = isFull ? "Fit into the window" : "Show the full size";
  };
  showSize(false);
  // A picture that fits has no other size.
  const update = () => {
    const { paddingLeft, paddingTop } = getComputedStyle(stage);
    const [width, height] = [stage.offsetWidth - 2 * parseFloat(paddingLeft), stage.offsetHeight - 2 * parseFloat(paddingTop)];
    zoom.disabled = image.naturalWidth <= width && image.naturalHeight <= height;
  };
  const observer = new ResizeObserver(update);
  observer.observe(stage);
  image.onload = update;
  image.onerror = () => {
    tab.hidden = true;
    stage.replaceChildren(h("p", { role: "alert" }, "The picture is not available."));
  };
  image.src = url;

  zoom.onclick = ({ clientX, clientY, detail }) => {
    // The second click of a double click, also of one that has opened the popup.
    if (detail > 1) return;
    const before = image.getBoundingClientRect();
    const part = (place: number, start: number, size: number) => Math.min(1, Math.max(0, (place - start) / size));
    const [x, y] = [part(clientX, before.left, before.width), part(clientY, before.top, before.height)];
    showSize(!dialog.classList.contains("full"));
    // What was under the pointer stays there.
    const after = image.getBoundingClientRect();
    stage.scrollBy(after.left + x * after.width - clientX, after.top + y * after.height - clientY);
  };

  let pressed: EventTarget | null = null;
  dialog.onpointerdown = ({ target }) => (pressed = target);
  dialog.onclick = ({ target, detail }) => {
    // A drag that begins on the picture or in the text can end next to it. That is no click there.
    if (detail === 1 && target === pressed && !(target as Element).closest("a, button, p")) dialog.close();
  };

  const leave = () => dialog.close();
  addEventListener("hashchange", leave);
  dialog.onclose = () => {
    removeEventListener("hashchange", leave);
    observer.disconnect();
    dialog.remove();
    // The chat can have drawn the row again. Safari does not give the focus to a link that the user clicks.
    const present = link.isConnected ? link : [...document.querySelectorAll<HTMLElement>(".chat a")].find((other) => other.getAttribute("href") === url);
    present?.focus({ preventScroll: true });
  };
  document.body.append(dialog);
  dialog.showModal();
}

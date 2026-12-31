import { lexer, type Token, type Tokens, walkTokens } from "marked";
import type { Picture } from "../web/api.ts";
import { h } from "./dom.ts";
import { imageLink } from "./image-popup.ts";
import { withMore } from "./scroller.ts";

/** Letters that need no space between two words, so that a line can break after each of them. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
/** A shorter text stays in one line. A longer one has at least this many letters in a line, see `td.long` in the style sheet. */
const LINE = 10;
/**
 * An agent ends a line on purpose ("done: ...", "next: ..."), so a single line break stays, as in the terminal.
 * `gfm` must be here: options replace all defaults of `marked`, and without it there are no tables.
 */
const OPTIONS = { gfm: true, breaks: true };

/** The local pictures of the texts, by their place in the text. */
const shown = new WeakMap<Token, Picture>();

/**
 * Renders Markdown as elements. It writes no HTML: tags in the text stay visible as text. `pictures` has the local pictures
 * by their address. Without it, or without a picture for an address, the text stays as it is.
 */
export function markdown(text: string, pictures: Record<string, Picture> = {}): HTMLElement {
  const tokens = lexer(text, OPTIONS);
  walkTokens(tokens, (token) => {
    const picture = token.type === "image" && Object.hasOwn(pictures, token.href) ? pictures[token.href] : undefined;
    if (picture) shown.set(token, picture);
  });
  return h("div", { class: "markdown" }, ...blocks(tokens));
}

function blocks(tokens: Token[]): Node[] {
  return tokens.flatMap((token): Node[] => {
    switch (token.type) {
      case "space":
        return [];
      case "def":
        // Without this, a plan could have a text that the user approves and does not see.
        return [h("p", {}, token.raw.trim())];
      case "heading":
        return [h("p", { class: "heading" }, ...inline(token.tokens))];
      case "paragraph":
        return [h("p", {}, ...inline(token.tokens))];
      case "code":
        return [h("pre", {}, h("code", {}, token.text))];
      case "blockquote":
        return [h("blockquote", {}, ...blocks(token.tokens ?? []))];
      case "list": {
        const items = (token as Tokens.List).items.map((item) => h("li", {}, ...blocks(item.tokens)));
        return [token.ordered ? h("ol", { start: token.start || 1 }, ...items) : h("ul", {}, ...items)];
      }
      case "table": {
        const { header, rows } = token as Tokens.Table;
        const row = (tag: "th" | "td", cells: Tokens.TableCell[]) =>
          h("tr", {}, ...cells.map((cell) => h(tag, { class: widthOf(tag, cell.text) }, ...inline(cell.tokens))));
        const table = h("table", {}, row("th", header), ...rows.map((cells) => row("td", cells)));
        return [withMore(h("div", { class: "table" }, table), "More columns", "right")];
      }
      case "hr":
        return [h("hr")];
      default:
        // The text of a list item, and everything that this function does not know.
        return inline([token]);
    }
  });
}

/** The browser makes a column as narrow as its longest word. In Chinese that would be one letter. */
function widthOf(tag: "th" | "td", text: string): "short" | "long" | undefined {
  if (!UNSPACED.test(text)) return undefined;
  return tag === "th" || text.length <= LINE ? "short" : "long";
}

function inline(tokens: Token[] = []): Node[] {
  return tokens.flatMap((token): Node[] => {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
        return [h(token.type, {}, ...inline(token.tokens))];
      case "codespan":
        return [h("code", {}, token.text)];
      case "br":
        return [h("br")];
      case "link":
      case "image": {
        const picture = shown.get(token);
        if (picture) return [pictureElement(picture, token.text, token.href)];
        // Other protocols, such as javascript:, do not become links.
        if (!/^https?:\/\//.test(token.href)) return [document.createTextNode(token.raw)];
        return [h("a", { href: token.href, target: "_blank", rel: "noopener noreferrer" }, ...(token.type === "link" ? inline(token.tokens) : [token.text || token.href]))];
      }
      default:
        return "tokens" in token && token.tokens ? inline(token.tokens) : [document.createTextNode("text" in token ? token.text : token.raw)];
    }
  });
}

/** A picture with its text below. A click opens it in a popup. If there is none, the text and the path stay, with the reason. */
function pictureElement(picture: Picture, text: string, address: string): HTMLElement {
  const missing = (reason: string) => h("span", { class: "missing" }, text !== "" && `${text} `, h("code", {}, address), ` (${reason})`);
  if ("problem" in picture) return missing(picture.problem);
  const { url, width, height } = picture;
  const image = h("img", { loading: "lazy", alt: text || address, src: url });
  const link = imageLink({ url, text, file: address }, image);
  const element = h("span", { class: "picture" }, link, text !== "" && h("small", { "aria-hidden": "true" }, text));
  // The style sheet makes the place from the size, so a picture that loads late does not move the chat.
  element.style.setProperty("--width", String(width));
  element.style.setProperty("--height", String(height));
  // `orc` removes the pictures of a lead after 30 days.
  image.onerror = () => element.replaceWith(missing("not available"));
  return element;
}

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { markdown } from "../src/browser/markdown.ts";

/** As much of an element as `markdown` needs, without tables. */
class FakeElement {
  readonly children: (FakeElement | string)[] = [];
  readonly tag: string;
  readonly style = { setProperty() {} };
  constructor(tag: string) {
    this.tag = tag;
  }
  append(...children: (FakeElement | string)[]): void {
    this.children.push(...children);
  }
  setAttribute(): void {}
  /** The tags and the text. A line break in the text is a space on the page. */
  toString(): string {
    const show = (child: FakeElement | string) => (typeof child === "string" && this.tag !== "code" ? child.replaceAll("\n", " ") : String(child));
    return this.tag === "br" ? "<br>" : `<${this.tag}>${this.children.map(show).join("")}</${this.tag}>`;
  }
}

before(() => {
  const document = { createElement: (tag: string) => new FakeElement(tag), createTextNode: (text: string) => text };
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
});
after(() => void Reflect.deleteProperty(globalThis, "document"));

const render = (text: string) => String(markdown(text)).replace(/^<div>|<\/div>$/g, "");

test("a single line break stays", () => {
  assert.equal(render("done: a\nblocked: b\nnext: c"), "<p>done: a<br>blocked: b<br>next: c</p>");
  assert.equal(render("**done:** a\n**next:** b"), "<p><strong>done:</strong> a<br><strong>next:</strong> b</p>");
  assert.equal(render("- one\n  two\n- three"), "<ul><li>one<br>two</li><li>three</li></ul>");
  assert.equal(render("> a\n> b"), "<blockquote><p>a<br>b</p></blockquote>");
  assert.equal(render("see https://example.com/a\nnext"), "<p>see <a>https://example.com/a</a><br>next</p>");
  assert.equal(render("完成：甲。\n下一步：乙。"), "<p>完成：甲。<br>下一步：乙。</p>");
});

test("a line that ends with two spaces or a backslash has one break", () => {
  assert.equal(render("a  \nb\\\nc"), "<p>a<br>b<br>c</p>");
});

test("headings, code and nested lists do not change", () => {
  assert.equal(render("# a\nb\n\nc\n"), "<p>a</p><p>b</p><p>c</p>");
  assert.equal(render("```\na\nb\n```"), "<pre><code>a\nb</code></pre>");
  assert.equal(render("- a\n  - b\n- c"), "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>");
});

test("shows a picture that orc has, and the reason for one that it does not have", () => {
  const pictures = { "/a.png": { url: "/files/web/t/1-a.png", width: 2, height: 1 }, "/b.png": { problem: "the file does not exist" } };
  const show = (text: string) => String(markdown(text, pictures)).replace(/^<div>|<\/div>$/g, "");
  assert.equal(show("![The page](/a.png)"), "<p><span><a><img></img></a><small>The page</small></span></p>");
  assert.equal(show("![](/a.png)"), "<p><span><a><img></img></a></span></p>");
  assert.equal(show("- x ![B](/b.png)"), "<ul><li>x <span>B <code>/b.png</code> (the file does not exist)</span></li></ul>");
  assert.equal(show("`![A](/a.png)` ![c](/c.png) ![d](toString)"), "<p><code>![A](/a.png)</code> ![c](/c.png) ![d](toString)</p>");
});

test("a picture stays a text or a link without a list of pictures", () => {
  assert.equal(render("![a](/a.png)"), "<p>![a](/a.png)</p>");
  assert.equal(render("![a](https://example.com/a.png)"), "<p><a>a</a></p>");
});

test("a definition of a link stays visible", () => {
  assert.equal(render("[a]: https://example.com/a\n\ntext"), "<p>[a]: https://example.com/a</p><p>text</p>");
});

/**
 * The texts of a row that the page shows, from the first to the last, and the elements that match `whole`. It leaves out
 * the hidden part of a closed tool call: Chromium would make a layout for it, and tell its size.
 */
export function* shownParts(parent: Node, whole: string): Generator<Text | Element> {
  for (const node of parent.childNodes) {
    if (node instanceof Text) yield node;
    else if (!(node instanceof Element) || (parent instanceof Element && parent.matches("details:not([open])") && !node.matches("summary"))) continue;
    else if (node.matches(whole)) yield node;
    else yield* shownParts(node, whole);
  }
}

/** Keeps the first visible line of a part that scrolls at its place while the lines break in another way. */
export class ReadingPlace {
  private readonly scroller: HTMLElement;
  private readonly rows: () => Iterable<{ element: HTMLElement }>;
  /** The end of it is the first letter of the line. */
  private line: Range | undefined;
  /** Where the line belongs, and where it was after the last change. They differ if the part cannot scroll so far. */
  private place = 0;
  private last = 0;

  constructor(scroller: HTMLElement, rows: () => Iterable<{ element: HTMLElement }>) {
    [this.scroller, this.rows] = [scroller, rows];
  }

  keep(change: () => void): void {
    // The letter is seldom the first one of its new line. So without a scroll in between, the old letter counts,
    // or the chat would creep up with each click. Its old place counts too, because the browser rounds each scroll,
    // and a drag has hundreds of them. The range is empty if its row is gone.
    if (!this.line || this.line.collapsed || this.placeOf(this.line) !== this.last) {
      this.line = this.findLine();
      if (this.line) this.place = this.placeOf(this.line);
    }
    const { line } = this;
    change();
    if (!line) return;
    this.scroller.scrollTop += this.placeOf(line) - this.place;
    this.last = this.placeOf(line);
  }

  /** From the top of the part that scrolls, because the change can also move that part. */
  private placeOf(line: Range): number {
    return bottomOf(line) - this.scroller.getBoundingClientRect().top;
  }

  private findLine(): Range | undefined {
    const { top } = this.scroller.getBoundingClientRect();
    const range = document.createRange();
    const isVisible = () => bottomOf(range) > top + 1;
    for (const { element } of this.rows()) {
      if (element.getBoundingClientRect().bottom <= top) continue;
      for (const part of shownParts(element, "img")) {
        range.selectNode(part);
        if (!isVisible()) continue;
        if (!(part instanceof Text)) return range;
        // The shortest start of the text that reaches a visible line.
        let [hidden, visible] = [0, part.length];
        range.setStart(part, 0);
        while (visible - hidden > 1) {
          const middle = (hidden + visible) >> 1;
          range.setEnd(part, middle);
          if (isVisible()) visible = middle;
          else hidden = middle;
        }
        range.setEnd(part, visible);
        return range;
      }
    }
    return undefined;
  }
}

function bottomOf(range: Range): number {
  return range.getBoundingClientRect().bottom;
}

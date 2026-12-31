import type { BoardSummaryView, BoardView, DomainView, SessionView } from "../web/api.ts";
import { query } from "./client.ts";
import { h, List } from "./dom.ts";
import { splitLinks } from "./links.ts";
import type { Tab } from "./session.ts";
import { boardsOf, dayText, timeText } from "./board-texts.ts";
import { count } from "./status.ts";

const NEAR_END_PX = 40;

/** A post with its place on the board. */
type Row = BoardView["posts"][number] & {
  id: number;
  /** Above the first post of another day. */
  day?: string | undefined;
};

/** The posts of the board of a worker, or of one of the boards of a lead. The user can only read them here. */
export class BoardTab implements Tab {
  readonly element: HTMLElement;
  private readonly name = h("h2");
  private readonly choice = h("select", { "aria-label": "Board", hidden: true });
  private readonly workers = h("span");
  private readonly head = h("div", { class: "board-head" }, this.name, this.choice, this.workers);
  private readonly hint = h("p", { class: "hint", hidden: true });
  private readonly list: List<Row>;
  private readonly scroll: HTMLElement;
  private readonly observer: ResizeObserver;
  private domain = "";
  private boards: BoardSummaryView[] = [];
  /** The board on the page. A newer post on another board does not change it. */
  private open: string | undefined;
  /** What the page shows or loads now. */
  private loaded = "";
  /** The user reads the newest posts, so the page follows. */
  private isAtEnd = true;

  constructor() {
    const posts = h("div", { class: "posts" });
    this.list = new List(posts, ({ id }) => String(id), postElement);
    this.scroll = h("div", { class: "scroll" }, this.hint, posts);
    this.element = h("div", { class: "tab board" }, this.head, this.scroll);
    this.choice.onchange = () => {
      this.open = this.choice.value;
      this.isAtEnd = true;
      this.show();
    };
    this.scroll.addEventListener("scroll", () => (this.isAtEnd = isNearEnd(this.scroll)), { passive: true });
    this.observer = new ResizeObserver(() => this.follow());
    this.observer.observe(this.scroll);
  }

  update(session: SessionView, domain: DomainView): void {
    this.domain = domain.name;
    this.boards = boardsOf(session, domain);
    this.show();
  }

  close(): void {
    this.observer.disconnect();
  }

  private show(): void {
    const board = this.boards.find(({ name }) => name === this.open) ?? this.boards[0];
    this.open = board?.name;
    this.head.hidden = !board;
    if (!board) {
      this.loaded = "";
      this.list.update([]);
      return this.say("There is no board here.");
    }
    const hasChoice = this.boards.length > 1;
    this.name.hidden = hasChoice;
    this.choice.hidden = !hasChoice;
    this.name.textContent = this.name.title = board.name;
    const options = this.boards.map(({ name, posts }) => [name, `${name} (${count(posts, "post")})`] as const);
    // An open list closes when its options change.
    if (JSON.stringify(options) !== JSON.stringify([...this.choice.options].map(({ value, text }) => [value, text]))) {
      this.choice.replaceChildren(...options.map(([value, text]) => h("option", { value }, text)));
    }
    this.choice.value = board.name;
    this.workers.textContent = board.workers > 0 ? count(board.workers, "worker") : "no workers any more";
    const version = JSON.stringify([board.name, board.posts, board.last]);
    if (version !== this.loaded) void this.load(board.name, version);
  }

  private async load(name: string, version: string): Promise<void> {
    this.loaded = version;
    let posts: BoardView["posts"];
    try {
      ({ posts } = await query<BoardView>("board", { domain: this.domain, board: name }));
    } catch (error) {
      if (this.loaded !== version) return;
      // The next overview tries again.
      this.loaded = "";
      return this.say((error as Error).message);
    }
    // The user has chosen another board, or a newer answer is on its way.
    if (this.loaded !== version) return;
    this.say(posts.length === 0 ? "No posts yet. The workers write here what helps the others." : "");
    const now = new Date();
    this.list.update(
      posts.map((post, id) => {
        const day = dayText(post.time, now);
        const before = posts[id - 1];
        return { ...post, id, day: day !== (before ? dayText(before.time, now) : "Today") ? day : undefined };
      }),
    );
    this.follow();
  }

  private follow(): void {
    if (this.isAtEnd) this.scroll.scrollTop = this.scroll.scrollHeight;
  }

  private say(text: string): void {
    this.hint.textContent = text;
    this.hint.hidden = text === "";
  }
}

function isNearEnd({ scrollHeight, scrollTop, clientHeight }: HTMLElement): boolean {
  return scrollHeight - scrollTop - clientHeight < NEAR_END_PX;
}

function postElement({ time, from, text, day }: Row): HTMLElement {
  // Not a <time>: the page writes the age into those.
  const clock = h("span", { class: "clock", title: new Date(time).toLocaleString() }, timeText(time));
  const parts = splitLinks(text).map(({ text, url }) => (url === undefined ? text : h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text)));
  return h("article", {}, day !== undefined && h("h3", {}, day), clock, h("strong", {}, from), h("p", {}, ...parts));
}

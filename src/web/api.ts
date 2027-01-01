/** The JSON that the server sends to the browser. Types only, because both sides import this file. */

export interface Overview {
  /** False if nobody delivers messages or starts queued tasks. */
  daemon: boolean;
  /** Global memory proposals that wait for the user. */
  proposals: number;
  /** In the order that the user gave to the leads. */
  domains: DomainView[];
}

export interface DomainView {
  /** The id. Commands and addresses need it. */
  name: string;
  /** What the page calls the lead and its domain. Absent if it is the name. */
  displayName?: string | undefined;
  maxWorkers: number;
  /** The version of the picture of the lead. Absent if there is no picture that the page can show. */
  avatar?: string | undefined;
  /** The color next to a high picture: "#" and six hex digits. Absent if the config has none. */
  avatarColor?: string | undefined;
  /** Messages in the inbox of the lead. */
  mail: number;
  /** Present if there is a handoff to a new lead, or a request for one. */
  handoff?: Omit<HandoffView, "text"> | undefined;
  lead?: SessionView | undefined;
  workers: SessionView[];
  /** The one with the newest post first. Absent if there are none. */
  boards?: BoardSummaryView[] | undefined;
}

/** A board that several workers share. */
export interface BoardSummaryView {
  name: string;
  /** The number of posts. */
  posts: number;
  /** The number of workers that are on it now. */
  workers: number;
  /** ISO 8601 time of the last post. */
  last?: string | undefined;
}

export interface BoardView {
  /** The oldest first. `from` is "lead", "user" or the name of a worker, and `text` is plain text on one line. */
  posts: { time: string; from: string; text: string }[];
}

export interface SessionView {
  /** <domain>/<session> */
  id: string;
  name: string;
  /** The name that the user gave to a worker with /rename. Only for display, and two workers can have the same. */
  title?: string | undefined;
  /** Absent for a tmux session that orc did not create. */
  role?: "lead" | "worker" | undefined;
  status: "queued" | "starting" | "working" | "waiting" | "done" | "exited" | "running";
  reason?: "permission" | "input" | "error" | "idle" | undefined;
  tool?: string | undefined;
  message?: string | undefined;
  /** The number of background tasks in the conversation that still run, although the turn is over. Absent if there are none. */
  backgroundTasks?: number | undefined;
  repo?: string | undefined;
  branch?: string | undefined;
  /** The name of the board of a worker. Absent if it has none. */
  board?: string | undefined;
  /** ISO 8601 time of the last change of the status. Absent if no hook told orc of the question that is open. */
  changed?: string | undefined;
  /** The answer of the last turn, until the next turn begins. `time` is ISO 8601. */
  result?: { time: string; message?: string | undefined } | undefined;
  /** True while the user controls the worker. */
  user: boolean;
  /** Messages that wait for the session. */
  held: number;
  /** The question on the screen of a session that waits for the user. Absent if orc cannot read it. */
  dialog?: DialogView | undefined;
}

/** How full the context window of the open session was at its last answer, in tokens. */
export interface ContextView {
  used: number;
  /** The size of the window. Absent if orc does not know it for sure. */
  size?: number | undefined;
}

/** The claude.ai account that Claude Code uses now, and how much of its limits is used. */
export interface UsageView {
  /** Private: only for a browser with a login. */
  email: string;
  /** As Claude Code names it, for example "max_20x". */
  plan?: string | undefined;
  /** A window is absent if orc does not know its number. */
  windows: { five_hour?: UsedWindowView; seven_day?: UsedWindowView };
}

export interface UsedWindowView {
  /** In percent, from 0 to 100. */
  used: number;
  /** Epoch seconds. */
  resets: number;
  /** ISO 8601 time of the first report with this number. */
  time: string;
}

export interface DialogView {
  id: string;
  /** The same for each size of the window. */
  topic: string;
  text: string;
  /** The start and the end of the command, the change or the plan in the text. Absent if orc does not know the layout. */
  code?: [start: number, end: number] | undefined;
  /** True if that part is Markdown: the full text of a plan. */
  isMarkdown?: boolean | undefined;
  /** True if the start does not fit on the screen. */
  cut: boolean;
  /** The number of an option for `orc approve` is its position, starting at 1. */
  options: { label: string; detail?: string | undefined; typed?: boolean | undefined }[];
}

export interface MailView {
  id: string;
  from: string;
  subject?: string | undefined;
  body: string;
  ts: string;
}

/** The handoff of a lead to the next one. */
export interface HandoffView {
  /** Absent if there is no handoff. */
  text?: string | undefined;
  /** ISO 8601 time of the last change of the text. The start of a new lead names this version. */
  written?: string | undefined;
  /** ISO 8601 time of the request, as long as there is no handoff. */
  asked?: string | undefined;
}

export interface ProposalView {
  id: string;
  description: string;
  text: string;
}

/**
 * "question" is for a session that cannot go on without the user, and "done" for a lead that ended its turn.
 * Both are also keys of `web.sounds` in config.yaml.
 */
export type Sound = "question" | "done";

/** The answer to an action: what the orc command printed. */
export interface ActionResult {
  output: string[];
}

/** The answer to an upload. */
export interface UploadResult {
  /** The name that the next prompt gives for the file. */
  file: string;
}

export interface ErrorResult {
  error: string;
}

/** If the page and the server are from the same build. "old server": `orc web` needs a restart. */
export type BuildState = "same" | "old page" | "old server";

/** The conversation of a session, as far as the page does not have it yet. */
export interface ChatUpdate {
  /** True if the rows replace all rows of the page, for example at the start and after /clear. */
  reset: boolean;
  /** The number of older rows that the server left out. */
  earlier: number;
  /** New rows, and rows that changed because the result of a tool came. */
  rows: ChatRow[];
  /** All prompts that Claude has not read yet, the oldest first. */
  queued: QueuedView[];
}

/** A prompt in the queue of Claude Code. It gets a row at the place where Claude reads it. */
export interface QueuedView {
  /** Not the number of a row. */
  id: number;
  /** ISO 8601 */
  time: string;
  /** Absent during a compaction, because Claude Code does not tell the text then. */
  prompt?: PromptRow | undefined;
}

export type ChatRow = { id: number; time?: string | undefined } & (PromptRow | AnswerRow | ToolRow | EventRow);

export interface PromptRow {
  kind: "prompt";
  from: "user" | "lead" | "orc";
  text: string;
  /** Absent if the user added no files. */
  files?: ChatFile[] | undefined;
  /** The earlier messages that the user refers to, each with a short text. Absent if there are none. */
  quotes?: ChatQuote[] | undefined;
  /** Present for a message of the user that came as mail, and not as a prompt in this session. */
  mail?: { chat?: string | undefined; subject?: string | undefined } | undefined;
  /** True if the session ended before Claude read the prompt. */
  isUnread?: boolean | undefined;
}

/** An earlier message in a prompt. It is from the same conversation, or from the one of `mail.chat`. */
export interface ChatQuote {
  /** "agent" is an answer of the session. */
  from: PromptRow["from"] | "agent";
  /** The ISO 8601 time of the message. The page finds the message with it. */
  time: string;
  /** "start" is a long message without its end, and "part" is a text that the user selected in it. */
  extent: "all" | "start" | "part";
  text: string;
}

export interface ChatFile {
  name: string;
  url: string;
  /** The page shows an image, and only the name of other files. */
  isImage: boolean;
}

export interface AnswerRow {
  kind: "answer";
  /** Markdown */
  text: string;
  /** The local pictures in the text, by their address there. Absent if there are none. */
  pictures?: Record<string, Picture> | undefined;
}

/** A picture with its size in pixels, or the reason why there is none. */
export type Picture = { url: string; width: number; height: number } | { problem: string };

export interface ToolRow {
  kind: "tool";
  name: string;
  summary: string;
  input: string;
  /** Absent while the tool runs. */
  result?: string | undefined;
  failed?: boolean | undefined;
}

export interface EventRow {
  kind: "event";
  text: string;
  detail?: string | undefined;
  failed?: boolean | undefined;
}

/** What the terminal page sends. The answer is the output of tmux as plain text. */
export type TerminalInput = { input: string; cols?: undefined; rows?: undefined } | { cols: number; rows: number; input?: undefined };

/** What tmux has of a session: the rows of its history, and then those of its screen. */
export interface RowsView {
  /** The first row in `rows`. The rows before it are the same as in the last answer, which the request names. */
  from: number;
  /** Each row starts with the style of the one before it, so it does not need that one. */
  rows: string[];
  /** The number of rows of the history. They change only if the history loses rows, or if the size of the window changes. */
  size: number;
  /** Stands for the content of the history. The page sends it back with `size`. */
  mark: string;
}

/** The changes of a worker against the default branch. */
export interface DiffView {
  base: string;
  files: DiffFile[];
}

export interface DiffFile {
  path: string;
  /** Only for a renamed file. */
  oldPath?: string | undefined;
  status: "added" | "deleted" | "changed" | "renamed";
  added: number;
  removed: number;
  /** True if at least a part of the change is not in a commit. */
  uncommitted: boolean;
  /** Says why there are no lines. */
  note?: string | undefined;
  hunks: DiffHunk[];
}

export interface DiffHunk {
  /** The function or the section that git found above the hunk. */
  heading: string;
  lines: DiffLine[];
}

export interface DiffLine {
  kind: "same" | "added" | "removed";
  /** The number in the new file, or in the old file for a removed line. */
  line: number;
  text: string;
}

/** A draft of the config of orc, which only the user can approve. */
export interface ConfigDraftView {
  /** `orc config approve <id>` approves only this version. */
  id: string;
  /** One line: what changes and why. Empty if the lead has not written it yet. */
  message: string;
  /** Empty if the draft has no change yet. */
  files: ConfigFileView[];
  /** Why the draft is wrong. The user cannot approve it before this list is empty. */
  problems: string[];
  /** The live files that somebody else has changed since the start of the draft. The user cannot approve it then. */
  conflicts: string[];
  /** What the user has to do after the approval. Absent if the draft is wrong. */
  effects?: ConfigEffects | undefined;
}

export interface ConfigFileView extends DiffFile {
  /** The whole new text. Absent for a file that the draft removes. */
  text?: string | undefined;
}

export interface ConfigEffects {
  /** Domains whose lead runs and needs a restart. */
  restartLeads: string[];
  /** New domains. */
  startLeads: string[];
  /** The command that restarts `orc web`. Absent if it needs no restart. */
  restartWeb?: string | undefined;
}

/** For the page of the lead that drafts the config: what is still open after an approval or a change by hand. */
export interface ConfigNews extends ConfigEffects {
  /** Another text if the draft can look different now. Absent if there is no draft. */
  draft?: string | undefined;
}

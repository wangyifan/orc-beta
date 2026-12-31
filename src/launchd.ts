import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Context } from "./commands.ts";
import type { Config } from "./config.ts";
import { DAEMON_LOCK } from "./daemon-status.ts";
import { OrcError } from "./errors.ts";
import { isLocked } from "./lock.ts";
import { realPath, serviceLog } from "./macos.ts";
import type { runProcess } from "./process.ts";

const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));
const WRAPPER = fileURLToPath(new URL("../scripts/service-macos.sh", import.meta.url));

/** The orc commands that run as LaunchAgents. The daemon is first, because its lock decides if the others start. */
const COMMANDS = ["daemon", "web"];

/** launchd kills a service that does not stop after 20 s. */
const STOP_TIMEOUT_MS = 30_000;
const POLL_MS = 200;
const START_TRIES = 5;

/** macOS asks the user before a program reads these directories. A service often gets a refusal without a question. */
const PROTECTED = ["Desktop", "Documents", "Downloads", "Library/Mobile Documents"];

type Run = typeof runProcess;

/** The trial on a Mac and the tests set these. */
export interface AgentOptions {
  /** The labels are "<prefix>-daemon" and "<prefix>-web". */
  prefix?: string;
  directory?: string;
  /** The login shell of the user. */
  shell?: string;
  /** More variables for the services. */
  env?: Record<string, string>;
}

/** Writes the LaunchAgents, and starts them again if they run, so that they load the new code. */
export async function installAgents({ config, print, warn }: Context, run: Run, options: AgentOptions = {}): Promise<void> {
  const { prefix, directory, shell, env } = withDefaults(options);
  if (!["bash", "zsh"].includes(basename(shell))) throw new OrcError(`the services need bash or zsh as your login shell, not ${shell}`);
  const domain = userDomain();
  if (!(await isKnown(run, domain))) {
    throw new OrcError("macOS starts these services only for a user who is logged in at the screen of this Mac. Log in there, then run this command again");
  }

  for (const command of COMMANDS) {
    await stop(run, `${domain}/${prefix}-${command}`);
    // The daemon of the service has ended, so this one is another.
    if (command === "daemon" && (await isLocked(config.home, DAEMON_LOCK))) {
      throw new OrcError('a daemon runs outside of the service. Stop it and "orc web" first, then run this command again');
    }
  }

  mkdirSync(directory, { recursive: true });
  mkdirSync(dirname(serviceLog(config.home, "daemon")), { recursive: true });
  for (const command of COMMANDS) {
    const label = `${prefix}-${command}`;
    const file = join(directory, `${label}.plist`);
    const program = [WRAPPER, serviceLog(config.home, command), process.execPath, CLI, command];
    // launchd refuses a file that others can write.
    writeFileSync(file, agentText(label, { ORC_HOME: config.home, SHELL: shell, ...env }, program), { mode: 0o644 });
    // The user, or an older `launchctl unload -w`, can have switched it off.
    await launchctl(run, ["enable", `${domain}/${label}`]);
    await start(run, domain, file);
  }
  print(`started ${COMMANDS.map((command) => `${prefix}-${command}`).join(" and ")} (files in ${directory})`);
  print(`  logs  tail -F ${COMMANDS.map((command) => serviceLog(config.home, command)).join(" ")}`);
  print("  They start at your login at the screen, not at boot. While the Mac sleeps, the agents stop.");
  for (const path of protectedPaths(config)) {
    warn(`${path} is in a directory that macOS protects, so the agents of the services can fail to read it. Move it, for example to ~/projects`);
  }
}

/** The agents of orc run on, because launchd stops only the main process of each service. */
export async function removeAgents({ print }: Context, run: Run, options: AgentOptions = {}): Promise<void> {
  const { prefix, directory } = withDefaults(options);
  const labels = COMMANDS.map((command) => `${prefix}-${command}`).filter((label) => existsSync(join(directory, `${label}.plist`)));
  if (labels.length === 0) throw new OrcError("the services are not installed");
  for (const label of labels) {
    await stop(run, `${userDomain()}/${label}`);
    rmSync(join(directory, `${label}.plist`));
  }
  print(`removed ${labels.join(" and ")}`);
}

export function agentText(label: string, env: Record<string, string>, program: string[]): string {
  const variables = Object.entries(env).map(([name, value]) => `    <key>${escape(name)}</key>\n    <string>${escape(value)}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by "orc service install". Run it again after an update of orc or Node. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((word) => `    <string>${escape(word)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${variables.join("\n")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <!-- Start again after a crash, for as long as it takes. launchd waits 10 s between two starts. -->
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <!-- The tmux servers with the agents can be children of this service. Only the main process stops with it. -->
  <key>AbandonProcessGroup</key>
  <true/>
  <!-- Without this, macOS slows down the CPU and the disk of the service and of these agents. -->
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

/** Returns the repos and the home of orc that are in a protected directory. */
export function protectedPaths({ home, domains }: Pick<Config, "home" | "domains">, userHome = realPath(homedir())): string[] {
  const paths = [home, ...Object.values(domains).flatMap(({ repos }) => Object.values(repos))];
  return [...new Set(paths)].filter((path) => PROTECTED.some((name) => path.startsWith(join(userHome, name) + sep)));
}

function withDefaults(options: AgentOptions): Required<AgentOptions> {
  return { prefix: "orc", directory: join(homedir(), "Library/LaunchAgents"), shell: userInfo().shell ?? "", env: {}, ...options };
}

/** The services of a login at the screen. Only there, Claude Code can read its login from the Keychain. */
function userDomain(): string {
  return `gui/${process.getuid?.()}`;
}

/** The output of `print` is not for programs, but its exit code says if launchd knows the service or the domain. */
async function isKnown(run: Run, target: string): Promise<boolean> {
  return (await run("launchctl", ["print", target])).code === 0;
}

/** `bootout` can return before the service has ended, and a start before the end fails. */
async function stop(run: Run, target: string): Promise<void> {
  if (!(await isKnown(run, target))) return;
  const { stderr } = await run("launchctl", ["bootout", target]);
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (await isKnown(run, target)) {
    if (Date.now() > deadline) throw new OrcError(`launchctl bootout failed for ${target}: ${stderr.trim() || "the service still runs"}`);
    await sleep(POLL_MS);
  }
}

/** launchd can refuse a start with "Input/output error" for a moment after the end of the same service. */
async function start(run: Run, domain: string, file: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await launchctl(run, ["bootstrap", domain, file]);
    } catch (error) {
      if (i === START_TRIES) throw error;
      await sleep(POLL_MS);
    }
  }
}

async function launchctl(run: Run, args: string[]): Promise<void> {
  const { code, stderr } = await run("launchctl", args);
  if (code !== 0) throw new OrcError(`launchctl ${args[0]} failed: ${stderr.trim()}`);
}

/** Quotes a text for XML. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

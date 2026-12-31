import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { DAEMON_LOCK } from "./daemon-status.ts";
import { OrcError, UsageError } from "./errors.ts";
import { installAgents, removeAgents } from "./launchd.ts";
import { isLocked } from "./lock.ts";
import { runProcess } from "./process.ts";

const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));
const WRAPPER = fileURLToPath(new URL("../scripts/service.sh", import.meta.url));

/** The systemd user services by name. The value is the orc command. */
const SERVICES: Record<string, { command: string; description: string }> = {
  "orc-daemon.service": { command: "daemon", description: "orc daemon: messages, queue and restart of leads" },
  "orc-web.service": { command: "web", description: "orc web UI" },
};

/** Runs systemctl or loginctl. Tests pass a fake one. */
type Run = typeof runProcess;

/** orc service install|remove. Linux has systemd, and macOS has launchd. */
export async function runService(args: string[], context: Context, run: Run = runProcess, platform = process.platform): Promise<void> {
  const [action, ...rest] = parseArgs({ args, allowPositionals: true }).positionals;
  if ((action !== "install" && action !== "remove") || rest.length > 0) throw new UsageError("expected install or remove");
  if (context.config.scope !== undefined) throw new OrcError("only the user can change the services");
  if (action === "install") {
    // Loaded here, because no other command than "web" needs it.
    const { readToken } = await import("./web/auth.ts");
    readToken(context.config.web.tokenFile, context.config.home); // Without it, the web service would fail again and again.
  }
  if (platform === "darwin") await (action === "install" ? installAgents : removeAgents)(context, run);
  else await (action === "install" ? install : remove)(context, run);
}

async function install({ config, env, print, warn }: Context, run: Run): Promise<void> {
  const isActive = (await run("systemctl", ["--user", "is-active", "--quiet", "orc-daemon.service"])).code === 0;
  if (!isActive && (await isLocked(config.home, DAEMON_LOCK))) {
    throw new OrcError('a daemon runs outside of the service. Stop it and "orc web" first, then run this command again');
  }

  const directory = unitDirectory(env);
  mkdirSync(directory, { recursive: true });
  for (const [name, { command, description }] of Object.entries(SERVICES)) {
    writeFileSync(join(directory, name), unitText(description, config.home, [WRAPPER, process.execPath, CLI, command]));
  }
  const names = Object.keys(SERVICES);
  await systemctl(run, ["daemon-reload"]);
  await systemctl(run, ["enable", ...names]);
  // Not "enable --now": after an update, the services must load the new code.
  await systemctl(run, ["restart", ...names]);
  print(`started ${names.join(" and ")} (files in ${directory})`);
  print("  logs  journalctl --user -u orc-daemon -u orc-web -f");
  const linger = await run("loginctl", ["show-user", String(process.getuid?.()), "--property=Linger"]);
  if (!linger.stdout.includes("Linger=yes")) {
    warn('the services start at your first login, not at boot. At your last logout they stop, and the agents that they started too (run "loginctl enable-linger")');
  }
}

/** The agents run on, because the services do not stop the tmux servers. */
async function remove({ env, print }: Context, run: Run): Promise<void> {
  const directory = unitDirectory(env);
  const names = Object.keys(SERVICES).filter((name) => existsSync(join(directory, name)));
  if (names.length === 0) throw new OrcError("the services are not installed");
  await systemctl(run, ["disable", "--now", ...names]);
  for (const name of names) rmSync(join(directory, name));
  await systemctl(run, ["daemon-reload"]);
  print(`removed ${names.join(" and ")}`);
}

export function unitText(description: string, home: string, command: string[]): string {
  return `# Written by "orc service install". Run it again after an update of orc or Node.
[Unit]
Description=${description}
# Try again for as long as it takes, for example until Tailscale has its address after a boot.
StartLimitIntervalSec=0

[Service]
Environment=${quote(`ORC_HOME=${home}`)}
ExecStart=${command.map((part) => quote(part).replaceAll("$", "$$$$")).join(" ")}
Restart=on-failure
RestartSec=5
# The tmux servers with the agents can be children of this service. Only the main process stops with it.
KillMode=process
OOMPolicy=continue

[Install]
WantedBy=default.target
`;
}

/** Quotes a word for a unit file. */
function quote(text: string): string {
  return `"${text.replace(/["\\]/g, "\\$&").replaceAll("%", "%%")}"`;
}

function unitDirectory(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd/user");
}

async function systemctl(run: Run, args: string[]): Promise<void> {
  const { code, stderr } = await run("systemctl", ["--user", ...args]);
  if (code !== 0) throw new OrcError(`systemctl ${args[0]} failed: ${stderr.trim()}`);
}

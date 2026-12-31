import { spawn } from "node:child_process";
import { OrcError } from "./errors.ts";

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ProcessOptions {
  input?: string | undefined;
  env?: NodeJS.ProcessEnv;
  /** Gives the terminal to the program. The result has no output then. */
  interactive?: boolean | undefined;
  /** Kills a program that takes longer. */
  timeoutMs?: number;
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Runs a program without a shell. A non-zero exit is a result, not an error. */
export function runProcess(command: string, args: string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const stdio = options.interactive ? "inherit" : "pipe";
    const { timeoutMs } = options;
    const child = spawn(command, args, { env: options.env ?? process.env, stdio, ...(timeoutMs && { timeout: timeoutMs, killSignal: "SIGKILL" }) });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => reject(new OrcError(`cannot start ${command}: ${error.message}`)));
    child.on("exit", () => {
      // A child of the killed program can hold the pipes open.
      if (timeoutMs && child.killed) for (const pipe of [child.stdout, child.stderr]) pipe?.destroy();
    });
    child.on("close", (code) => {
      if (timeoutMs && child.killed) stderr += `no answer within ${timeoutMs / 1000} s`;
      resolve({ code: code ?? 1, stdout, stderr });
    });
    // The program can exit before it reads stdin. The exit code reports that failure.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

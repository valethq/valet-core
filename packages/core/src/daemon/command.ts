import { resolve } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import { defaultValetHome } from "../config";
import { expandHome } from "../paths";
import { detachDaemon, showDaemonStatus, stopDaemon } from "./process";
import { runDaemon } from "./run";

function help(write: (text: string) => void): void {
  write(`${pc.bold("Usage:")} valet daemon <command>

  ${pc.cyan("start")}   [--home <dir>] [--detach]  Run Valet in this terminal
  ${pc.cyan("status")}  [--home <dir>]             Check the daemon
  ${pc.cyan("stop")}    [--home <dir>]             Shut the daemon down`);
}

const homeFlag = { type: "string" } as const;

function readHome(value: string | undefined): string {
  if (value === "") throw new Error("--home requires a directory");
  return resolve(expandHome(value ?? defaultValetHome()));
}

function usageError(error: unknown): number {
  console.error(`${pc.red("Valet:")} ${error instanceof Error ? error.message : String(error)}`);
  return 2;
}

export async function daemonCommand(args: string[], cli: string): Promise<number> {
  const [action, ...flags] = args;
  try {
    if (action === "--help" || action === "-h" || flags.includes("--help") || flags.includes("-h")) {
      help(console.log);
      return 0;
    }
    if (action !== "start" && action !== "status" && action !== "stop") {
      help(console.error);
      return 2;
    }
    let home: string;
    let detach: boolean | undefined;
    try {
      const options = { home: homeFlag, detach: { type: "boolean" } as const };
      const { values } = parseArgs({ args: flags, options });
      if (values.detach && action !== "start") throw new Error("--detach is only available for daemon start");
      home = readHome(values.home);
      detach = values.detach;
    } catch (error) {
      return usageError(error);
    }
    if (action === "status") return showDaemonStatus(home);
    if (action === "stop") await stopDaemon(home);
    else if (detach) await detachDaemon(home, cli);
    else await runDaemon(home);
    return 0;
  } catch (error) {
    console.error(`${pc.red("Valet daemon:")} ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

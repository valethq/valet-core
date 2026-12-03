import { resolve } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import { defaultValetHome } from "../config";
import { expandHome } from "../paths";
import { detachDaemon, showDaemonStatus, stopDaemon } from "./process";
import { runDaemon } from "./run";
import { launchdService } from "./service/launchd";
import { systemdService } from "./service/systemd";
import { windowsService } from "./service/windows";

function help(write: (text: string) => void): void {
  write(`${pc.bold("Usage:")} valet daemon <command>

  ${pc.cyan("start")}   [--home <dir>] [--detach]  Run Valet in this terminal
  ${pc.cyan("status")}  [--home <dir>]             Check the daemon
  ${pc.cyan("stop")}    [--home <dir>]             Shut the daemon down
  ${pc.cyan("service")} <command>                 Manage the startup service`);
}

function serviceHelp(write: (text: string) => void): void {
  write(`${pc.bold("Usage:")} valet daemon service <command>

  ${pc.cyan("install")} [--home <dir>]  Register and start the startup service
  ${pc.cyan("start")}                   Start the installed service
  ${pc.cyan("stop")}                    Stop the service
  ${pc.cyan("restart")}                 Restart the service
  ${pc.cyan("uninstall")}               Stop and remove the service`);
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

function serviceCommand(args: string[], cli: string): number {
  const [action, ...flags] = args;
  if (action === "--help" || action === "-h" || flags.includes("--help") || flags.includes("-h")) {
    serviceHelp(console.log);
    return 0;
  }
  if (
    action !== "install" &&
    action !== "uninstall" &&
    action !== "start" &&
    action !== "stop" &&
    action !== "restart"
  ) {
    serviceHelp(console.error);
    return 2;
  }

  let home: string;
  try {
    if (action === "install") {
      home = readHome(parseArgs({ args: flags, options: { home: homeFlag } }).values.home);
    } else {
      parseArgs({ args: flags });
      home = readHome(undefined);
    }
  } catch (error) {
    return usageError(error);
  }

  const options = { home, cli };
  switch (process.platform) {
    case "linux":
      systemdService(action, options);
      break;
    case "darwin":
      launchdService(action, options);
      break;
    case "win32":
      windowsService(action, options);
      break;
    default:
      throw new Error("Service management is available on Linux, macOS, and Windows");
  }
  console.log(
    pc.green(
      `Valet service ${{ install: "installed", uninstall: "uninstalled", start: "started", stop: "stopped", restart: "restarted" }[action]}.`,
    ),
  );
  return 0;
}

export async function daemonCommand(args: string[], cli: string): Promise<number> {
  const [action, ...flags] = args;
  try {
    if (action === "service") return serviceCommand(flags, cli);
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

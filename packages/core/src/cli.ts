#!/usr/bin/env bun
import pc from "picocolors";
import { defaultValetHome, loadConfig } from "./config";
import { daemonCommand } from "./daemon/command";
import { discoverPlugins, resolvePlugins } from "./loader";
import { createLogger } from "./log";
import { pluginInstallCommand } from "./plugin-install";
import { buildModel, loadOverlay, withEnabled } from "./settings/index";
import { updateCommand } from "./update";

function flagValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reports plugin discovery results without starting the server or activating plugins. */
function checkPlugins(args: string[], command: "doctor" | "plugin list"): number {
  const valetHome = flagValue(args, "--home") ?? defaultValetHome();
  let failures = 0;
  try {
    const { configPath, config: fileConfig } = loadConfig(valetHome);
    if (command === "doctor") {
      console.log(`${pc.bold("config:")} ${configPath}`);
      console.log(`${pc.bold("valet home:")} ${valetHome}`);
    }
    const silent = createLogger({ out: () => {} });
    const config = withEnabled(fileConfig, loadOverlay(valetHome));
    const records = discoverPlugins(config, silent);
    resolvePlugins(records, config, silent, (rec) => {
      try {
        if (rec.manifest) buildModel(rec.manifest);
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    });
    if (records.length === 0) {
      console.log(`${pc.bold("plugins:")} ${pc.dim("none discovered")}`);
      return 0;
    }
    console.log(pc.bold("plugins:"));
    const sorted = records
      .slice()
      .sort(
        (a, b) =>
          (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
          a.id.localeCompare(b.id),
      );
    for (const rec of sorted) {
      const version = rec.manifest?.version ?? "?";
      if (rec.state === "failed") {
        failures += 1;
        console.log(`  ${pc.red("failed")}   ${pc.bold(rec.id)}@${pc.dim(version)}  ${rec.error}`);
      } else if (rec.state === "disabled") {
        console.log(`  ${pc.yellow("disabled")} ${pc.bold(rec.id)}@${pc.dim(version)}`);
      } else {
        console.log(
          `  ${pc.green("ok")}       ${pc.bold(rec.id)}@${pc.dim(version)}  load order ${rec.order}`,
        );
      }
    }
  } catch (error) {
    console.error(`${pc.red(`valet ${command} failed:`)} ${errorMessage(error)}`);
    return 1;
  }
  return failures > 0 ? 1 : 0;
}

function help(write: (text: string) => void): void {
  write(`${pc.bold("Usage:")} valet <command> [--home <dir>]

${pc.bold("Commands:")}
  ${pc.cyan("daemon")}           Start, stop, and manage the Valet daemon
  ${pc.cyan("doctor")}           Check config and plugin discovery
  ${pc.cyan("plugin list")}      List plugins and their discovery status
  ${pc.cyan("plugin install")}   Install a plugin from Git or a local folder
  ${pc.cyan("update")}           Pull updates for core and plugins
  ${pc.cyan("import-openclaw")}  Reserved for OpenClaw import`);
}

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "daemon":
      return daemonCommand(args, import.meta.path);
    case "start":
      return daemonCommand(["start", ...args], import.meta.path);
    case "doctor":
      return checkPlugins(args, "doctor");
    case "plugin": {
      // spec-gap: the CLI exposes offline plugin discovery as a dedicated command.
      const [subcommand, ...options] = args;
      if (subcommand === "install") return pluginInstallCommand(options);
      if (
        subcommand === "list" &&
        (options.length === 0 || (options.length === 2 && options[0] === "--home" && options[1]))
      ) {
        return checkPlugins(options, "plugin list");
      }
      const showHelp =
        (subcommand === "--help" && options.length === 0) ||
        (subcommand === "list" && options.length === 1 && options[0] === "--help");
      const write = showHelp ? console.log : console.error;
      if (subcommand === "list") write(`${pc.bold("Usage:")} valet plugin list [--home <dir>]`);
      else write(`${pc.bold("Usage:")} valet plugin <list|install> [options]`);
      return showHelp ? 0 : 2;
    }
    case "update":
      return updateCommand(args);
    case "import-openclaw":
      console.log("not implemented in M0");
      return 2;
    case "--help":
    case "-h":
      help(console.log);
      return 0;
    default:
      help(console.error);
      return 2;
  }
}

if (import.meta.main) {
  process.exit(await main());
}

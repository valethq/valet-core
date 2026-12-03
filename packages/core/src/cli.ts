#!/usr/bin/env bun
import { CORE_API_VERSION } from "@valethq/sdk";
import pc from "picocolors";
import { defaultValetHome, loadConfig } from "./config";
import { createControlServer } from "./control/index";
import { boot } from "./kernel";
import { discoverPlugins, resolvePlugins } from "./loader";
import { createLogger } from "./log";
import { buildModel, loadOverlay, withEnabled } from "./settings/index";

function flagValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function start(args: string[]): Promise<number> {
  const valetHome = flagValue(args, "--home") ?? defaultValetHome();
  try {
    const kernel = await boot({ valetHome });
    // 5.2 step 6: the control plane starts only after core.ready, and stops first on shutdown.
    // spec-gap: the built-in listener serves only when no transport@1 plugin (valet-http) is active.
    const control = createControlServer(kernel);
    const builtIn = kernel.scopes.providers("transport").length === 0;
    if (builtIn) control.start();
    const active = kernel.plugins().filter((p) => p.state === "active").length;
    const failed = kernel.plugins().filter((p) => p.state === "failed").length;
    kernel.log.info(`valet ${CORE_API_VERSION} ready: ${active} plugins active, ${failed} failed`, {
      valetHome,
      controlPlane: builtIn ? control.baseUrl() : "transport@1",
      plugins: kernel.plugins(),
    });
    await new Promise<void>((resolve) => {
      let stopping = false;
      const stop = (): void => {
        if (stopping) return;
        stopping = true;
        control.stop();
        void kernel.shutdown().then(resolve);
      };
      process.on("SIGHUP", () => {
        void kernel.reload().then((r) => {
          if (r.ok)
            kernel.log.info("config reloaded (SIGHUP)", {
              changed: r.changed,
              restartRequired: r.restartRequired,
            });
          else kernel.log.error("config reload rejected (SIGHUP)", { errors: r.errors });
        });
      });
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
    return 0;
  } catch (error) {
    console.error(`${pc.red("valet start failed:")} ${errorMessage(error)}`);
    return 1;
  }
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
  ${pc.cyan("start")}            Start Valet
  ${pc.cyan("doctor")}           Check config and plugin discovery
  ${pc.cyan("plugin list")}      List plugins and their discovery status
  ${pc.cyan("import-openclaw")}  Reserved for OpenClaw import`);
}

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "start":
      return start(args);
    case "doctor":
      return checkPlugins(args, "doctor");
    case "plugin": {
      // spec-gap: the CLI exposes offline plugin discovery as a dedicated command.
      const [subcommand, ...options] = args;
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
      write(`${pc.bold("Usage:")} valet plugin list [--home <dir>]`);
      return showHelp ? 0 : 2;
    }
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

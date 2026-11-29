#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { CORE_API_VERSION } from "@valethq/sdk";
import { defaultValetHome, loadConfig } from "./config";
import { createControlServer } from "./control/index";
import { boot } from "./kernel";
import { discoverPlugins, resolvePlugins } from "./loader";
import { createLogger } from "./log";
import { SettingsService, withEnabled } from "./settings/index";
import { createPluginStorage, defaultDbPath } from "./store";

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
    console.error(`valet start failed: ${errorMessage(error)}`);
    return 1;
  }
}

/** Prints config path and plugin discovery results without starting the server. */
function doctor(args: string[]): number {
  const valetHome = flagValue(args, "--home") ?? defaultValetHome();
  let failures = 0;
  let db: Database | undefined;
  try {
    const { configPath, config: fileConfig } = loadConfig(valetHome);
    console.log(`config: ${configPath}`);
    console.log(`valet home: ${valetHome}`);
    const silent = createLogger({ out: () => {} });
    // Prepare in memory like boot. Only finishBoot writes migrations and starts watchers.
    const dbPath = defaultDbPath(valetHome);
    const settings = new SettingsService(
      {
        home: valetHome,
        configPath,
        log: silent,
        kv: {
          get(plugin, key) {
            if (!existsSync(dbPath)) return undefined;
            db ??= new Database(dbPath, { readonly: true });
            if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'plugin_kv'").get()) {
              return undefined;
            }
            return createPluginStorage(db, plugin).kv.get(key);
          },
          delete() {},
        },
        projectExists: () => false,
        onLayerFileChange: async () => {},
        onChanged() {},
      },
      fileConfig,
    );
    const config = withEnabled(fileConfig, settings.userOverlay);
    const records = discoverPlugins(config, silent);
    resolvePlugins(records, config, silent, (rec) => settings.prepare(rec));
    if (records.length === 0) {
      console.log("plugins: none discovered");
      return 0;
    }
    console.log("plugins:");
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
        console.log(`  failed   ${rec.id}@${version}  ${rec.error}`);
      } else if (rec.state === "disabled") {
        console.log(`  disabled ${rec.id}@${version}`);
      } else {
        console.log(`  ok       ${rec.id}@${version}  load order ${rec.order}`);
      }
    }
  } catch (error) {
    console.error(`valet doctor failed: ${errorMessage(error)}`);
    return 1;
  } finally {
    db?.close();
  }
  return failures > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "start":
      return start(args);
    case "doctor":
      return doctor(args);
    case "import-openclaw":
      console.log("not implemented in M0");
      return 2;
    default:
      console.error("usage: valet <start|doctor|import-openclaw> [--home <dir>]");
      return 2;
  }
}

if (import.meta.main) {
  process.exit(await main());
}

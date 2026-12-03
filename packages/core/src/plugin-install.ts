import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { PluginManifest } from "@valethq/sdk";
import pc from "picocolors";
import { type ValetConfig, defaultValetHome, loadConfig } from "./config";
import { discoverPlugins } from "./loader";
import { createLogger } from "./log";
import { validateManifest } from "./manifest";
import { expandHome } from "./paths";

type Source = { kind: "git" | "local"; value: string };
type Mode = "symlink" | "copy";

class InstallCancelled extends Error {}
class InstallUsageError extends Error {}

function help(write: (message: string) => void): void {
  write(`${pc.bold("Usage:")} valet plugin install [--git <remote> | --local <dir>] [--path <dir>]
                            [--symlink | --copy] [--home <dir>]

Missing selections are prompted in a terminal. Use --symlink or --copy for a local folder.`);
}

async function prompt<T>(ask: (clack: typeof import("@clack/prompts")) => Promise<T | symbol>): Promise<T> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new InstallUsageError(
      "A terminal is needed for missing selections. Supply the install flags to continue.",
    );
  }
  const clack = await import("@clack/prompts");
  const value = await ask(clack);
  if (clack.isCancel(value)) throw new InstallCancelled();
  return value as T;
}

function manifestAt(dir: string): PluginManifest {
  const path = join(dir, "manifest.json");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = (error as NodeJS.ErrnoException).code === "ENOENT" ? "file is missing" : String(error);
    throw new Error(`${path}: ${detail}`);
  }
  const errors = validateManifest(raw);
  if (errors.length) throw new Error(`${path}: ${errors.join("; ")}`);
  const manifest = raw as PluginManifest;
  const entry = join(dir, manifest.main);
  if (!statSync(entry, { throwIfNoEntry: false })?.isFile())
    throw new Error(`Plugin entry file is missing: ${entry}`);
  return manifest;
}

function run(command: string[], cwd?: string): void {
  const child = Bun.spawnSync(command, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (child.exitCode !== 0)
    throw new Error(`${basename(command[0] ?? "Command")} exited with status ${child.exitCode}`);
}

function installedPlugins(config: ValetConfig) {
  return discoverPlugins(config, createLogger({ out: () => {} }));
}

function checkDestination(config: ValetConfig, base: string, id: string): string {
  const installed = installedPlugins(config).find((item) => item.id === id);
  if (installed) throw new Error(`Plugin ${id} is already installed at ${installed.dir}`);
  const destination = join(base, id);
  if (lstatSync(destination, { throwIfNoEntry: false }))
    throw new Error(`Install destination already exists: ${destination}`);
  return destination;
}

function publish(source: string, destination: string): void {
  const entries = readdirSync(source).filter((name) => name !== "manifest.json");
  mkdirSync(destination);
  try {
    for (const entry of [...entries, "manifest.json"])
      renameSync(join(source, entry), join(destination, entry));
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}

function verifyPublication(config: ValetConfig, destination: string): string {
  try {
    installedPlugins(config);
    return destination;
  } catch (error) {
    // Another installer may have published the same ID to a different plugin path.
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}

// spec-gap: installation places a plugin in a configured discovery path without loading its entry module.
function installPlugin(config: ValetConfig, base: string, source: Source, mode?: Mode): string {
  const local = source.kind === "local" ? realpathSync(resolve(expandHome(source.value))) : undefined;
  if (local && !statSync(local).isDirectory())
    throw new Error(`Local plugin path is not a directory: ${local}`);
  const localManifest = local ? manifestAt(local) : undefined;
  if (localManifest) checkDestination(config, base, localManifest.id);
  mkdirSync(base, { recursive: true });

  if (local && localManifest && mode === "symlink") {
    const destination = join(base, localManifest.id);
    symlinkSync(local, destination, process.platform === "win32" ? "junction" : "dir");
    return verifyPublication(config, destination);
  }

  const staging = mkdtempSync(join(base, ".valet-install-"));
  const candidate = join(staging, "plugin");
  try {
    if (local) {
      cpSync(local, candidate, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (path) => ![".git", "node_modules"].includes(basename(path)),
      });
    } else {
      run(["git", "clone", "--", source.value, candidate]);
    }

    const manifest = manifestAt(candidate);
    checkDestination(config, base, manifest.id);
    if (existsSync(join(candidate, "package.json"))) {
      run([process.execPath, "install", "--production", "--ignore-scripts"], candidate);
    }
    // Publish the manifest last so discovery sees only complete installs.
    const destination = checkDestination(config, base, manifest.id);
    publish(candidate, destination);
    return verifyPublication(config, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function pluginInstallCommand(args: string[]): Promise<number> {
  try {
    const { values } = parseArgs({
      args,
      options: {
        git: { type: "string" },
        local: { type: "string" },
        path: { type: "string" },
        symlink: { type: "boolean" },
        copy: { type: "boolean" },
        home: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      help(console.log);
      return 0;
    }
    if (values.git !== undefined && values.local !== undefined)
      throw new InstallUsageError("Use either --git or --local.");
    if (values.symlink && values.copy) throw new InstallUsageError("Use either --symlink or --copy.");
    if (values.git !== undefined && (values.symlink || values.copy))
      throw new InstallUsageError("--symlink and --copy are for local folders.");
    if ([values.git, values.local, values.path, values.home].some((value) => value?.trim() === ""))
      throw new InstallUsageError("A flag value is empty.");

    const { config } = loadConfig(resolve(expandHome(values.home ?? defaultValetHome())));
    const paths = [...new Set(config.pluginPaths)];
    const [firstPath] = paths;
    if (firstPath === undefined) throw new Error("Valet has no configured plugin paths.");
    const requestedPath = values.path === undefined ? undefined : resolve(expandHome(values.path));
    if (requestedPath !== undefined && !paths.includes(requestedPath))
      throw new InstallUsageError(`${requestedPath} is not a configured plugin path.`);

    let source: Source;
    let mode: Mode | undefined = values.symlink ? "symlink" : values.copy ? "copy" : undefined;
    if (values.git !== undefined) source = { kind: "git", value: values.git };
    else if (values.local !== undefined) source = { kind: "local", value: values.local };
    else {
      const kind = mode
        ? "local"
        : await prompt<Source["kind"]>((clack) =>
            clack.select({
              message: "Where is the plugin?",
              options: [
                { value: "git", label: "Git remote" },
                { value: "local", label: "Local folder" },
              ],
            }),
          );
      const value = await prompt<string>((clack) =>
        clack.text({
          message: kind === "git" ? "Git remote URL" : "Local plugin folder",
          validate: (input) => (input?.trim() ? undefined : "Enter a source."),
        }),
      );
      source = { kind, value: value.trim() };
    }

    const destination =
      requestedPath ??
      (paths.length === 1
        ? firstPath
        : await prompt<string>((clack) =>
            clack.select({
              message: "Which plugin path should we install to?",
              options: paths.map((path) => ({ value: path })),
            }),
          ));
    if (source.kind === "local" && !mode) {
      mode = await prompt<Mode>((clack) =>
        clack.select({
          message: "How should we install the local folder?",
          options: [
            { value: "symlink", label: "Symlink", hint: "use the existing folder" },
            { value: "copy", label: "Copy", hint: "make an independent copy" },
          ],
        }),
      );
    }

    const path = installPlugin(config, destination, source, mode);
    console.log(`${pc.green("Installed")} ${pc.bold(basename(path))} at ${path}`);
    return 0;
  } catch (error) {
    if (error instanceof InstallCancelled) {
      console.error("Plugin installation cancelled.");
      return 130;
    }
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`${pc.red("Plugin install failed:")} ${detail}`);
    if (
      error instanceof InstallUsageError ||
      (error as NodeJS.ErrnoException).code?.startsWith("ERR_PARSE_ARGS")
    ) {
      help(console.error);
      return 2;
    }
    return 1;
  }
}

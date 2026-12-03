import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import { defaultValetHome, loadConfig } from "./config";
import { pluginDirectories } from "./loader";
import { createLogger } from "./log";
import { expandHome } from "./paths";

function git(dir: string, ...args: string[]) {
  return Bun.spawnSync(["git", "-C", dir, ...args], { stdin: "inherit", stdout: "pipe", stderr: "pipe" });
}

function runGit(dir: string, ...args: string[]): string {
  const result = git(dir, ...args);
  if (result.exitCode !== 0) {
    throw new Error(
      result.stderr.toString().trim() || `git ${args[0]} exited with status ${result.exitCode}`,
    );
  }
  return result.stdout.toString().trim();
}

function checkoutRoot(dir: string): string | undefined {
  const result = git(dir, "rev-parse", "--show-toplevel");
  if (result.exitCode !== 0) {
    if (!existsSync(join(dir, ".git"))) return undefined;
    throw new Error(result.stderr.toString().trim() || "Could not resolve the Git checkout");
  }
  return realpathSync(result.stdout.toString().replace(/\r?\n$/, ""));
}

function assertUpdateable(dir: string): void {
  const head = git(dir, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (head.exitCode !== 0) throw new Error("HEAD is detached");
  const branch = head.stdout.toString().trim();
  if (
    git(dir, "config", "--get", `branch.${branch}.remote`).exitCode !== 0 ||
    git(dir, "config", "--get", `branch.${branch}.merge`).exitCode !== 0
  )
    throw new Error("The current branch has no upstream");

  const operations = [
    "MERGE_HEAD",
    "rebase-apply",
    "rebase-merge",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
    "BISECT_START",
  ];
  const paths = runGit(dir, "rev-parse", ...operations.flatMap((name) => ["--git-path", name]));
  if (paths.split(/\r?\n/).some((path) => existsSync(resolve(dir, path))))
    throw new Error("Another Git operation is in progress");
}

function dirty(dir: string): boolean {
  return runGit(dir, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none") !== "";
}

function updateCheckout(dir: string): void {
  assertUpdateable(dir);
  if (dirty(dir)) {
    const message = `valet-update ${new Date().toISOString()} ${randomUUID()}`;
    const result = git(dir, "stash", "push", "--include-untracked", "--message", message);
    const list = runGit(dir, "stash", "list", "--format=%H%x09%gd%x09%gs");
    const entry = list.split("\n").find((line) => line.endsWith(`: ${message}`));
    if (entry) {
      const [hash, selector] = entry.split("\t");
      console.log(`  ${pc.yellow("Stashed")} in ${dir}: ${selector} (${hash})`);
    }
    if (result.exitCode !== 0)
      throw new Error(result.stderr.toString().trim() || "Could not stash local changes");
    if (dirty(dir)) throw new Error("Local changes remain after stashing");
  }

  const previous = runGit(dir, "rev-parse", "HEAD");
  runGit(dir, "pull", "--ff-only", "--no-rebase", "--no-autostash", "--recurse-submodules=no");
  const current = runGit(dir, "rev-parse", "HEAD");
  console.log(
    previous === current
      ? `  ${pc.green("Up to date")}`
      : `  ${pc.green("Updated")} ${previous.slice(0, 12)} → ${current.slice(0, 12)}`,
  );
}

// spec-gap: updates operate on the core checkout and the Git repos that provide discovered plugins.
export function updateRepositories(home: string, coreDir: string): number {
  if (!Bun.which("git")) throw new Error("Git is required to update Valet checkouts");
  const { config } = loadConfig(home);
  const paths = new Set(pluginDirectories(config.pluginPaths, createLogger({ out: () => {} })));
  const core = realpathSync(coreDir);
  const updated = new Set<string>();
  let failed = false;

  for (const path of [core, ...paths]) {
    try {
      const dir = realpathSync(path);
      const root = checkoutRoot(dir);
      if (path === core && root !== core) {
        throw new Error("Core is installed as a copy. Use the updater from a Git checkout to update core.");
      }
      if (
        root === undefined ||
        (root !== dir &&
          git(root, "ls-files", "--error-unmatch", "--", relative(root, join(dir, "manifest.json")))
            .exitCode !== 0)
      ) {
        console.log(`${pc.yellow("Skipped")} ${dir} (no Git checkout)`);
        continue;
      }
      if (updated.has(root)) continue;
      updated.add(root);
      console.log(`${pc.bold(basename(root))} ${pc.dim(root)}`);
      updateCheckout(root);
    } catch (error) {
      failed = true;
      console.error(
        `${pc.red("Update failed")} ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return failed ? 1 : 0;
}

export function updateCommand(args: string[], name = "valet update"): number {
  const usage = `Usage: ${name} [--home <dir>]`;
  let home: string;
  try {
    const { values } = parseArgs({
      args,
      options: { home: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
      console.log(
        `${usage}\n\nPull upstream changes for core and configured plugins. Save local changes in Git stashes.`,
      );
      return 0;
    }
    if (values.home === "") throw new Error("--home requires a directory");
    home = expandHome(values.home ?? defaultValetHome());
  } catch (error) {
    console.error(`${usage}\n${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  try {
    return updateRepositories(home, resolve(import.meta.dir, "../../.."));
  } catch (error) {
    console.error(`${pc.red("Update failed:")} ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

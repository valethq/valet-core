import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import pc from "picocolors";
import { defaultValetHome, loadConfig } from "./config";
import { pluginDirectories } from "./loader";
import { createLogger } from "./log";
import { expandHome } from "./paths";
import { type PullOptions, gitError, pullCheckout } from "./update-git";
import { type UpdateRow, isUpdateTerminal, updateView } from "./update-view";

const DEFAULT_JOBS = 4;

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

function skipReason(dir: string): string | undefined {
  if (!runGit(dir, "remote")) return "No Git remote";
  const head = git(dir, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (head.exitCode !== 0) throw new Error("HEAD is detached");
  const branch = head.stdout.toString().trim();
  if (
    git(dir, "config", "--get", `branch.${branch}.remote`).exitCode !== 0 ||
    git(dir, "config", "--get", `branch.${branch}.merge`).exitCode !== 0
  )
    return "The current branch has no upstream";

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

async function localGit(dir: string, ...args: string[]) {
  const child = Bun.spawn(["git", "-C", dir, ...args], {
    detached: true,
    windowsHide: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  return { code, stdout: stdout.trim(), stderr };
}

async function localOutput(dir: string, ...args: string[]): Promise<string> {
  const result = await localGit(dir, ...args);
  if (result.code !== 0) throw gitError(result.stderr, args[0] ?? "checkout", result.code);
  return result.stdout;
}

async function dirty(dir: string): Promise<boolean> {
  return (
    (await localOutput(
      dir,
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    )) !== ""
  );
}

async function updateCheckout(row: UpdateRow, pull: PullOptions): Promise<void> {
  const { dir } = row;
  row.state = "Updating";
  const reason = skipReason(dir);
  if (reason) {
    row.state = "Skipped";
    row.detail = reason;
    return;
  }
  if (await dirty(dir)) {
    pull.signal.throwIfAborted();
    const message = `valet-update ${new Date().toISOString()} ${randomUUID()}`;
    const result = await localGit(dir, "stash", "push", "--include-untracked", "--message", message);
    const list = await localOutput(dir, "stash", "list", "--format=%H%x09%gd%x09%gs");
    const entry = list.split("\n").find((line) => line.endsWith(`: ${message}`));
    const [hash, selector] = entry?.split("\t") ?? [];
    if (hash && selector) row.stash = { hash, selector };
    if (result.code !== 0) throw gitError(result.stderr, "stash", result.code);
    if (await dirty(dir)) throw new Error("Local changes remain after stashing");
  }

  const previous = await localOutput(dir, "rev-parse", "HEAD");
  row.state = "Pulling";
  try {
    await pullCheckout(dir, pull);
  } catch (error) {
    if (!(error instanceof Error) || !/not possible to fast-forward/i.test(error.message)) throw error;
    const divergence = await localGit(dir, "rev-list", "--left-right", "--count", "HEAD...@{upstream}");
    const [ahead, behind] = divergence.stdout.split(/\s+/);
    throw new Error(
      divergence.code === 0 && ahead && behind
        ? `Cannot fast-forward (${ahead} ahead, ${behind} behind)`
        : "Cannot fast-forward",
    );
  }

  row.state = "Verifying";
  delete row.detail;
  const current = await localOutput(dir, "rev-parse", "HEAD");
  row.state = "Finished";
  row.detail =
    previous === current ? "Already up to date" : `${previous.slice(0, 12)} → ${current.slice(0, 12)}`;
}

interface UpdateOptions {
  jobs?: number;
  plain?: boolean;
}

// spec-gap: updates operate on the core checkout and the Git repos that provide discovered plugins.
export async function updateRepositories(
  home: string,
  coreDir: string,
  options: UpdateOptions = {},
): Promise<number> {
  if (!Bun.which("git")) throw new Error("Git is required to update Valet checkouts");
  const { config } = loadConfig(home);
  const paths = new Set(pluginDirectories(config.pluginPaths, createLogger({ out: () => {} })));
  const core = realpathSync(coreDir);
  const seen = new Set<string>();
  const rows: UpdateRow[] = [];
  const groups = new Map<string, UpdateRow[]>();

  for (const path of [core, ...paths]) {
    try {
      const dir = realpathSync(path);
      const root = checkoutRoot(dir);
      if (path === core && root !== core)
        throw new Error("Core is installed as a copy. Use the updater from a Git checkout to update core.");
      if (
        root === undefined ||
        (root !== dir &&
          git(root, "ls-files", "--error-unmatch", "--", relative(root, join(dir, "manifest.json")))
            .exitCode !== 0)
      ) {
        rows.push({ dir, state: "Skipped", detail: "No Git checkout" });
        continue;
      }
      if (seen.has(root)) continue;
      seen.add(root);
      const commonDir = resolve(root, runGit(root, "rev-parse", "--git-common-dir"));
      const row: UpdateRow = { dir: root, state: "Queued" };
      rows.push(row);
      const group = groups.get(commonDir);
      if (group) group.push(row);
      else groups.set(commonDir, [row]);
    } catch (error) {
      rows.push({
        dir: path,
        state: "Failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const jobs = options.jobs ?? DEFAULT_JOBS;
  const interactive = !options.plain && isUpdateTerminal();
  const controller = new AbortController();
  let exitSignal: number | undefined;
  const interrupt = () => {
    exitSignal = 130;
    controller.abort();
  };
  const terminate = () => {
    exitSignal = 143;
    controller.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  const finish = updateView(rows, interactive);
  const queue = groups.values();
  const worker = async () => {
    for (const group of queue) {
      for (const row of group) {
        if (controller.signal.aborted) {
          row.state = "Cancelled";
          continue;
        }
        try {
          await updateCheckout(row, {
            prompt: !interactive && jobs === 1 && Boolean(process.stdin.isTTY),
            signal: controller.signal,
            progress: interactive
              ? (detail) => {
                  row.detail = detail;
                }
              : undefined,
          });
        } catch (error) {
          row.state = controller.signal.aborted ? "Cancelled" : "Failed";
          row.detail = controller.signal.aborted
            ? undefined
            : error instanceof Error
              ? error.message
              : String(error);
        }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(jobs, groups.size) }, worker));
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    finish();
  }
  return exitSignal ?? (rows.some((row) => row.state === "Failed") ? 1 : 0);
}

export async function updateCommand(args: string[], name = "valet update"): Promise<number> {
  const usage = `Usage: ${name} [--home <dir>] [--jobs <count>] [--plain]`;
  let home: string;
  let jobs: number;
  let plain: boolean;
  try {
    const { values } = parseArgs({
      args,
      options: {
        home: { type: "string" },
        jobs: { type: "string" },
        plain: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(
        `${usage}\n\nPull upstream changes for core and configured plugins. Save local changes in Git stashes.\nUse --plain --jobs 1 if Git needs to ask for credentials.`,
      );
      return 0;
    }
    if (values.home === "") throw new Error("--home requires a directory");
    home = expandHome(values.home ?? defaultValetHome());
    plain = values.plain ?? false;
    jobs = values.jobs === undefined ? DEFAULT_JOBS : Number(values.jobs);
    if (!Number.isInteger(jobs) || jobs < 1 || jobs > 32)
      throw new Error("--jobs must be an integer from 1 to 32");
  } catch (error) {
    console.error(`${usage}\n${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  try {
    return await updateRepositories(home, resolve(import.meta.dir, "../../.."), { jobs, plain });
  } catch (error) {
    console.error(`${pc.red("Update failed:")} ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const updater = join(import.meta.dir, "../packages/core/src/update.ts");
const cli = join(import.meta.dir, "../packages/core/src/cli.ts");

test.skipIf(!Bun.which("git"))(
  "updater pulls independent checkouts concurrently and leaves recoverable stashes",
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-update-"));
    try {
      const gitConfig = join(root, "empty.gitconfig");
      writeFileSync(gitConfig, "");
      const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: gitConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Valet fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Valet fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
        LC_ALL: "C",
        NO_COLOR: "1",
      };
      function git(dir: string, ...args: string[]): string {
        const result = Bun.spawnSync(["git", "-C", dir, ...args], { env });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return result.stdout.toString().trim();
      }

      const plugins = join(root, "plugins");
      mkdirSync(plugins);
      function checkout(name: string, parent: string) {
        const upstream = join(root, `${name}-upstream`);
        const dir = join(parent, name);
        mkdirSync(upstream);
        git(upstream, "init", "-b", "main");
        writeFileSync(join(upstream, "local.txt"), "initial");
        if (parent === plugins) writeFileSync(join(upstream, "manifest.json"), `{"id":"${name}"}`);
        git(upstream, "add", ".");
        git(upstream, "commit", "-m", "Initial checkout");
        git(root, "clone", "--", upstream, dir);
        writeFileSync(join(upstream, "remote.txt"), "upstream change");
        git(upstream, "add", ".");
        git(upstream, "commit", "-m", "Advance upstream");
        return { dir, remoteHead: git(upstream, "rev-parse", "HEAD") };
      }

      const core = checkout("valet-core", root);
      const blocked = checkout("a-blocked", plugins);
      const healthy = checkout("z-healthy", plugins);
      const local = checkout("local-only", plugins);
      git(local.dir, "remote", "remove", "origin");
      const localDraft = join(local.dir, "draft.txt");
      writeFileSync(localDraft, "keep in place");
      const noUpstream = checkout("no-upstream", plugins);
      git(noUpstream.dir, "checkout", "-b", "work");
      const untracked = join(core.dir, "draft.txt");
      writeFileSync(untracked, "local draft");
      writeFileSync(join(core.dir, "local.txt"), "local staged edit");
      git(core.dir, "add", "local.txt");
      writeFileSync(join(blocked.dir, "local.txt"), "local commit");
      git(blocked.dir, "add", "local.txt");
      git(blocked.dir, "commit", "-m", "Diverge from upstream");
      const blockedHead = git(blocked.dir, "rev-parse", "HEAD");
      writeFileSync(join(blocked.dir, "local.txt"), "local unstaged edit");

      const home = join(root, "valet-home");
      mkdirSync(home);
      writeFileSync(join(home, "config.json"), JSON.stringify({ pluginPaths: [plugins, plugins] }));
      const script = `import { updateRepositories } from ${JSON.stringify(updater)}; process.exit(await updateRepositories(process.argv[1], process.argv[2], { jobs: 2 }));`;
      const command = [process.execPath, "-e", script, home, core.dir];
      let updateEnv: Record<string, string | undefined> = env;
      const calls = join(root, "pull-calls");
      if (process.platform !== "win32") {
        const bin = join(root, "bin");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "git"),
          `#!/bin/sh
if [ "$3" = pull ]; then
  printf 'start\\n' >> "$TEST_PULL_CALLS"
  printf 'remote: Counting objects: 17%% (1/6)\\r' >&2
  sleep "\${TEST_PULL_PAUSE:-0.4}"
  printf 'end\\n' >> "$TEST_PULL_CALLS"
fi
exec "$TEST_REAL_GIT" "$@"
`,
          { mode: 0o700 },
        );
        updateEnv = {
          ...env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          TEST_PULL_CALLS: calls,
          TEST_REAL_GIT: Bun.which("git") ?? undefined,
        };
      }
      const result = Bun.spawnSync(command, { env: updateEnv });
      const output = result.stdout.toString();
      expect(result.exitCode).toBe(1);
      const displayRows = output.split("\n").filter((line) => line.includes("•"));
      expect(displayRows).toHaveLength(5);
      expect(new Set(displayRows.map((line) => line.indexOf("•"))).size).toBe(1);
      expect(new Set(displayRows.map((line) => line.lastIndexOf("•"))).size).toBe(1);
      const normalizedOutput = output.replace(/ +/g, " ");
      expect(normalizedOutput).toContain("a-blocked • Failed • Cannot fast-forward (1 ahead, 1 behind)");
      expect(output).not.toContain("\x1b");
      expect(normalizedOutput).toContain("local-only • Skipped • No Git remote");
      expect(normalizedOutput).toContain("no-upstream • Skipped • The current branch has no upstream");
      expect(readFileSync(localDraft, "utf8")).toBe("keep in place");
      expect(git(core.dir, "rev-parse", "HEAD")).toBe(core.remoteHead);
      expect(git(healthy.dir, "rev-parse", "HEAD")).toBe(healthy.remoteHead);
      expect(git(blocked.dir, "rev-parse", "HEAD")).toBe(blockedHead);
      expect(normalizedOutput.split("z-healthy • Finished")).toHaveLength(2);
      if (process.platform !== "win32") {
        let running = 0;
        let peak = 0;
        for (const call of readFileSync(calls, "utf8").trim().split("\n")) {
          running += call === "start" ? 1 : -1;
          peak = Math.max(peak, running);
        }
        expect(peak).toBe(2);
        const usesFullScreen = (output: string) =>
          output
            .split("\x1b[")
            .slice(1)
            .some((sequence) => /^(?:\?1049|[0-3]?J|H)/.test(sequence));
        let screen = "";
        const interactive = Bun.spawn(command, {
          env: { ...updateEnv, TERM: "xterm-256color", NO_COLOR: "", FORCE_COLOR: "1" },
          terminal: {
            cols: 100,
            rows: 24,
            data: (_terminal, data) => {
              screen += Buffer.from(data).toString();
            },
          },
        });
        try {
          expect(await interactive.exited).toBe(1);
          const plainScreen = Bun.stripANSI(screen).replace(/ +/g, " ");
          expect(plainScreen).toContain("valet-core • Queued");
          expect(screen).toContain("Counting objects 17%");
          expect(plainScreen).toContain("Finished • Already up to date");
          expect(screen).toContain("\x1b[1m\x1b[32mFinished");
          expect(screen).toContain("\x1b[1m\x1b[31mFailed");
          expect(screen).toContain("\x1b[5A");
          expect(usesFullScreen(screen)).toBe(false);
        } finally {
          interactive.terminal?.close();
        }
        let cancelledScreen = "";
        const cancelling = Bun.spawn(command, {
          env: { ...updateEnv, TERM: "xterm-256color", TEST_PULL_PAUSE: "5" },
          terminal: {
            cols: 100,
            rows: 24,
            data: (_terminal, data) => {
              cancelledScreen += Buffer.from(data).toString();
            },
          },
        });
        try {
          const deadline = Date.now() + 3_000;
          while (!cancelledScreen.includes("Counting objects 17%") && Date.now() < deadline)
            await Bun.sleep(25);
          expect(cancelledScreen).toContain("Counting objects 17%");
          cancelling.kill("SIGINT");
          expect(await cancelling.exited).toBe(130);
          expect(cancelledScreen).toContain("Cancelled");
          expect(usesFullScreen(cancelledScreen)).toBe(false);
        } finally {
          if (cancelling.exitCode === null && cancelling.signalCode === null) cancelling.kill("SIGINT");
          await cancelling.exited;
          cancelling.terminal?.close();
        }
      }

      const coreStash = git(core.dir, "rev-parse", "refs/stash");
      const blockedStash = git(blocked.dir, "rev-parse", "refs/stash");
      expect(output).toContain(`Stashed in ${core.dir}: stash@{0} (${coreStash})`);
      expect(output).toContain(`Stashed in ${blocked.dir}: stash@{0} (${blockedStash})`);
      expect(existsSync(untracked)).toBe(false);
      git(core.dir, "stash", "apply", "--index", coreStash);
      git(blocked.dir, "stash", "apply", "--index", blockedStash);
      expect(readFileSync(untracked, "utf8")).toBe("local draft");
      expect(git(core.dir, "diff", "--cached", "--name-only")).toBe("local.txt");
      expect(readFileSync(join(blocked.dir, "local.txt"), "utf8")).toBe("local unstaged edit");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  15_000,
);

test("valet update is available through the main CLI", () => {
  const help = Bun.spawnSync([process.execPath, cli, "update", "--help"]);
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toContain("Usage: valet update");
});

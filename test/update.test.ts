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
  "updater pulls all checkouts and leaves recoverable stashes",
  () => {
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
      const script = `import { updateRepositories } from ${JSON.stringify(updater)}; process.exit(updateRepositories(process.argv[1], process.argv[2]));`;
      const result = Bun.spawnSync([process.execPath, "-e", script, home, core.dir], { env });
      const output = result.stdout.toString();
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(`Update failed ${blocked.dir}`);
      expect(git(core.dir, "rev-parse", "HEAD")).toBe(core.remoteHead);
      expect(git(healthy.dir, "rev-parse", "HEAD")).toBe(healthy.remoteHead);
      expect(git(blocked.dir, "rev-parse", "HEAD")).toBe(blockedHead);
      expect(output.split(`z-healthy ${healthy.dir}`)).toHaveLength(2);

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

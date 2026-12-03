import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");

const skipInstaller = !["linux", "darwin"].includes(process.platform) || !existsSync(join(repo, ".git"));

test.skipIf(skipInstaller)(
  "installer links a working CLI and preserves an existing install",
  () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-install-"));
    try {
      const installDir =
        process.platform === "darwin"
          ? join(root, "Library", "Application Support", "valet", "valet-core")
          : join(root, "opt", "valet core");
      const binDir = join(root, "local bin");
      const env = {
        ...process.env,
        HOME: root,
        BUN_INSTALL_CACHE_DIR:
          process.env.BUN_INSTALL_CACHE_DIR ?? join(process.env.HOME ?? root, ".bun", "install", "cache"),
        VALET_INSTALL_DIR: process.platform === "darwin" ? "" : installDir,
        VALET_BIN_DIR: binDir,
        NO_COLOR: "1",
      };
      const installer = join(repo, "install.sh");
      const installed = Bun.spawnSync([installer], { cwd: root, env });
      expect(installed.exitCode, installed.stderr.toString()).toBe(0);

      const valet = join(binDir, "valet");
      const target = join(installDir, "packages/core/src/cli.ts");
      expect(readlinkSync(valet)).toBe(target);
      const updater = join(binDir, "valet-update");
      expect(readlinkSync(updater)).toBe(join(installDir, "packages/core/src/valet-update.ts"));
      const updateHelp = Bun.spawnSync([updater, "--help"], { cwd: root, env });
      expect(updateHelp.exitCode, updateHelp.stderr.toString()).toBe(0);
      expect(updateHelp.stdout.toString()).toContain("Usage: valet-update");
      expect(existsSync(join(installDir, ".git"))).toBe(false);

      const listed = Bun.spawnSync([valet, "plugin", "list", "--home", join(root, "home")], {
        cwd: root,
        env,
      });
      expect(listed.exitCode).toBe(0);
      expect(listed.stdout.toString()).toContain("ok       valet-http@");

      for (const plugin of ["http", "policy"]) {
        const resolved = Bun.spawnSync([process.execPath, "-e", 'await import("@valethq/sdk")'], {
          cwd: join(installDir, "plugins", plugin),
          env,
        });
        expect(resolved.exitCode, resolved.stderr.toString()).toBe(0);
      }

      const repeated = Bun.spawnSync([installer], { cwd: root, env });
      expect(repeated.exitCode).toBe(1);
      expect(repeated.stderr.toString()).toContain("already exists");
      expect(readlinkSync(valet)).toBe(target);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);

test.skipIf(skipInstaller)(
  "installer asks before downloading Bun and uses it after approval",
  () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-bootstrap-"));
    try {
      const tools = join(root, "tools");
      mkdirSync(tools);
      for (const name of [
        "bash",
        "uname",
        "basename",
        "dirname",
        "mkdir",
        "mktemp",
        "git",
        "tar",
        "mv",
        "ln",
        "rm",
        "cp",
      ]) {
        const tool = Bun.which(name);
        if (!tool) throw new Error(`Missing test executable ${name}`);
        symlinkSync(tool, join(tools, name));
      }

      const downloaded = join(root, "downloaded");
      const installerScript = join(root, "bun-install.sh");
      writeFileSync(
        installerScript,
        `mkdir -p "$BUN_INSTALL/bin"
ln -s "$TEST_BUN" "$BUN_INSTALL/bin/bun"
`,
      );
      writeFileSync(
        join(tools, "curl"),
        `#!/usr/bin/env bash
set -eu
[[ "$6" == https://bun.com/install && "$7" == -o ]]
printf '%s' "$6" > "$TEST_DOWNLOADED"
cp "$TEST_INSTALLER_SCRIPT" "$8"
`,
        { mode: 0o755 },
      );
      const bunInstall = join(root, "bun runtime");
      const installDir = join(root, "valet-core");
      const env = {
        ...process.env,
        PATH: tools,
        HOME: root,
        NO_COLOR: "1",
        BUN_INSTALL: bunInstall,
        BUN_INSTALL_CACHE_DIR:
          process.env.BUN_INSTALL_CACHE_DIR ?? join(process.env.HOME ?? root, ".bun", "install", "cache"),
        VALET_INSTALL_DIR: installDir,
        VALET_BIN_DIR: join(root, "bin"),
        TEST_BUN: process.execPath,
        TEST_INSTALLER_SCRIPT: installerScript,
        TEST_DOWNLOADED: downloaded,
      };
      const installer = join(repo, "install.sh");
      const declined = Bun.spawnSync([installer], { cwd: root, env, stdin: Buffer.from("\n") });
      expect(declined.exitCode).toBe(1);
      expect(declined.stderr.toString()).toContain("Can we install Bun? (valet needs it to run!)");
      expect(existsSync(downloaded)).toBe(false);
      expect(existsSync(installDir)).toBe(false);

      const accepted = Bun.spawnSync([installer], { cwd: root, env, stdin: Buffer.from("yes\n") });
      expect(accepted.exitCode, accepted.stderr.toString()).toBe(0);
      expect(existsSync(downloaded)).toBe(true);
      expect(existsSync(join(bunInstall, "bin/bun"))).toBe(true);
      expect(accepted.stdout.toString()).toContain("valet --help");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);

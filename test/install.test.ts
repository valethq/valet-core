import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");

test.skipIf(!["linux", "darwin"].includes(process.platform) || !existsSync(join(repo, ".git")))(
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
      expect(existsSync(join(installDir, ".git"))).toBe(false);

      const listed = Bun.spawnSync([valet, "plugin", "list", "--home", join(root, "home")], {
        cwd: root,
        env,
      });
      expect(listed.exitCode).toBe(0);
      expect(listed.stdout.toString()).toContain("ok       valet-http@");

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

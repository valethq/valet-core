import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");

test.skipIf(process.platform !== "linux" || !existsSync(join(repo, ".git")))(
  "Linux installer links a working CLI and preserves an existing install",
  () => {
    const root = mkdtempSync(join(tmpdir(), "valet-install-"));
    try {
      const installDir = join(root, "opt", "valet core");
      const binDir = join(root, "local bin");
      const env = { ...process.env, VALET_INSTALL_DIR: installDir, VALET_BIN_DIR: binDir, NO_COLOR: "1" };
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

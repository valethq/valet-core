import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
const skipInstaller = process.platform !== "win32" || !existsSync(join(repo, ".git"));

test.skipIf(skipInstaller)(
  "Windows installer writes working command shims and preserves an existing install",
  () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-install-win-"));
    try {
      const installDir = join(root, "programs", "valet coré");
      const binDir = join(installDir, "bin");
      const env = {
        ...process.env,
        VALET_INSTALL_DIR: join("programs", "valet coré"),
        VALET_BIN_DIR: join("programs", "valet coré", "bin"),
        NO_COLOR: "1",
      };
      const installer = join(repo, "install.ps1");
      const installArgs = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer];
      const installed = Bun.spawnSync(installArgs, { cwd: root, env });
      expect(installed.exitCode, installed.stderr.toString()).toBe(0);

      const valet = join(binDir, "valet.cmd");
      expect(readFileSync(join(binDir, "valet.launch.ps1"), "utf8")).toContain("packages\\core\\src\\cli.ts");
      expect(readFileSync(join(binDir, "valet-update.launch.ps1"), "utf8")).toContain(
        "packages\\core\\src\\valet-update.ts",
      );
      expect(existsSync(join(installDir, ".git"))).toBe(false);

      const home = join(root, "home");
      const command = `& '${valet.replaceAll("'", "''")}' plugin list --home '${home.replaceAll("'", "''")}'`;
      const listed = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", command], {
        cwd: root,
        env,
      });
      expect(listed.exitCode, listed.stderr.toString()).toBe(0);
      expect(listed.stdout.toString()).toContain("ok       valet-http@");

      const repeated = Bun.spawnSync(installArgs, { cwd: root, env });
      expect(repeated.exitCode).toBe(1);
      expect(repeated.stderr.toString()).toContain("already exists");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);

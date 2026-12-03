import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../packages/core/src/cli.ts");

test.skipIf(process.platform !== "linux")("daemon service manages its systemd user unit", () => {
  const root = mkdtempSync(join(tmpdir(), "valet-systemd-"));
  try {
    const bin = join(root, "bin");
    const calls = join(root, "calls");
    const home = join(root, "valet home % with $PATH");
    const unit = join(root, "systemd", "user", "valet.service");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "systemctl"),
      '#!/bin/sh\nprintf "systemctl %s\\n" "$*" >> "$VALET_TEST_CALLS"\n',
      { mode: 0o700 },
    );
    writeFileSync(join(bin, "loginctl"), '#!/bin/sh\nprintf "loginctl %s\\n" "$*" >> "$VALET_TEST_CALLS"\n', {
      mode: 0o700,
    });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      XDG_CONFIG_HOME: root,
      VALET_TEST_CALLS: calls,
    };
    const service = (...args: string[]) =>
      Bun.spawnSync([process.execPath, cli, "daemon", "service", ...args], { env });
    const installed = service("install", "--home", home);
    expect(installed.exitCode, installed.stderr.toString()).toBe(0);
    const definition = readFileSync(unit, "utf8");
    expect(definition).toContain("Restart=on-failure");
    expect(definition).toContain(`"daemon" "start" "--home" "${home.replace("%", "%%")}"`);
    expect(service("stop").exitCode).toBe(0);
    expect(service("start").exitCode).toBe(0);
    expect(service("restart").exitCode).toBe(0);
    expect(service("uninstall").exitCode).toBe(0);
    expect(Bun.file(unit).size).toBe(0);
    expect(readFileSync(calls, "utf8")).toContain("systemctl --user enable --now valet.service\n");
    expect(readFileSync(calls, "utf8")).toContain("loginctl enable-linger ");
    expect(readFileSync(calls, "utf8")).toContain("systemctl --user restart valet.service\n");
    writeFileSync(unit, "# user-maintained service");
    expect(service("uninstall").exitCode).toBe(1);
    expect(readFileSync(unit, "utf8")).toBe("# user-maintained service");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

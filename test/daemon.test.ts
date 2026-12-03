import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../packages/core/src/cli.ts");

function daemon(home: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, cli, "daemon", ...args, "--home", home], {
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 12_000,
  });
}

async function waitForDaemon(home: string, pid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (daemon(home, "status").stdout.toString().includes(`running (PID ${pid})`)) return;
    await Bun.sleep(50);
  }
  throw new Error(`Daemon ${pid} did not become ready`);
}

test("daemon runs inline by default, rejects concurrent starts, and stops gracefully", async () => {
  const home = mkdtempSync(join(tmpdir(), "valet-daemon-"));
  const port = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  writeFileSync(join(home, "config.json"), JSON.stringify({ server: { port: port.port }, pluginPaths: [] }));
  await port.stop();
  expect(daemon(home, "status").exitCode).toBe(1);

  const foreground = Bun.spawn([process.execPath, cli, "daemon", "start", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    await waitForDaemon(home, foreground.pid);
    expect(foreground.exitCode).toBeNull();
    const duplicate = daemon(home, "start", "--detach");
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr.toString()).toContain("already running");

    expect(daemon(home, "stop").exitCode).toBe(0);
    expect(await foreground.exited).toBe(0);
    expect(daemon(home, "status").stdout.toString()).toContain("stopped");
    expect(daemon(home, "stop").stdout.toString()).toContain("already stopped");
  } finally {
    if (foreground.exitCode === null) foreground.kill("SIGKILL");
    await foreground.exited;
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

test("daemon --detach survives the CLI and replaces stale state after a crash", async () => {
  const home = mkdtempSync(join(tmpdir(), "valet-daemon-detached-"));
  const port = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  writeFileSync(join(home, "config.json"), JSON.stringify({ server: { port: port.port }, pluginPaths: [] }));
  await port.stop();

  const crashing = Bun.spawn([process.execPath, cli, "daemon", "start", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    await waitForDaemon(home, crashing.pid);
    crashing.kill("SIGKILL");
    await crashing.exited;
    expect(daemon(home, "status").exitCode).toBe(1);

    const start = daemon(home, "start", "--detach");
    expect(start.exitCode, start.stderr.toString()).toBe(0);
    expect(start.stdout.toString()).toContain("Valet started");
    expect(daemon(home, "status").stdout.toString()).toContain("running");
    expect(readFileSync(join(home, "logs", "daemon.log"), "utf8")).toContain("ready:");
    expect(daemon(home, "stop").exitCode).toBe(0);
  } finally {
    if (crashing.exitCode === null && crashing.signalCode === null) crashing.kill("SIGKILL");
    await crashing.exited;
    daemon(home, "stop");
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import { withSpinner } from "../spinner";
import { daemonState, requestDaemonStop } from "./instance";

const WAIT_MS = 30_000;

export function showDaemonStatus(home: string): number {
  const state = daemonState(home);
  if (!state) {
    console.log(pc.yellow("Valet is stopped."));
    return 1;
  }
  console.log(`Valet is ${pc.green(state.phase)} (PID ${state.pid}).`);
  return 0;
}

export async function stopDaemon(home: string): Promise<void> {
  const state = daemonState(home);
  if (!state) {
    console.log("Valet is already stopped.");
    return;
  }
  requestDaemonStop(home, state);
  await withSpinner("Stopping Valet", async () => {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      if (daemonState(home)?.id !== state.id) return;
      await Bun.sleep(100);
    }
    throw new Error(`Valet (PID ${state.pid}) is still stopping`);
  });
  console.log(pc.green("Valet stopped."));
}

export async function detachDaemon(home: string, cli: string): Promise<void> {
  if (daemonState(home)) throw new Error(`Valet is already running for ${home}`);
  const logDir = join(home, "logs");
  const logPath = join(logDir, "daemon.log");
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const output = openSync(logPath, "a", 0o600);
  const child = (() => {
    try {
      return Bun.spawn([process.execPath, cli, "daemon", "start", "--home", home], {
        detached: true,
        windowsHide: true,
        stdin: "ignore",
        stdout: output,
        stderr: output,
      });
    } finally {
      closeSync(output);
    }
  })();

  try {
    await withSpinner("Starting Valet", async () => {
      const deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error(`Valet exited during startup. See ${logPath}`);
        const state = daemonState(home);
        if (state?.pid === child.pid && state.phase === "running") return;
        await Bun.sleep(100);
      }
      throw new Error(`Valet startup has not completed (PID ${child.pid}). See ${logPath}`);
    });
  } finally {
    child.unref();
  }
  console.log(`${pc.green("Valet started")} (PID ${child.pid}). Logs: ${logPath}`);
}

import { Database, SQLiteError } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Phase = "starting" | "running" | "stopping";

export interface DaemonState {
  id: string;
  pid: number;
  phase: Phase;
}

// spec-gap: CLI instances coordinate per Valet home, including when no HTTP transport is enabled.
function acquire(home: string): Database | undefined {
  const lock = new Database(join(home, "daemon-lock.sqlite"));
  try {
    lock.run("PRAGMA busy_timeout = 0");
    lock.run("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return undefined;
    throw error;
  }
}

function readState(home: string): DaemonState | undefined {
  try {
    const state = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")) as DaemonState;
    if (
      typeof state.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(state.id) ||
      !Number.isSafeInteger(state.pid) ||
      state.pid < 1 ||
      !["starting", "running", "stopping"].includes(state.phase)
    )
      throw new Error("Invalid daemon state");
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function daemonState(home: string): DaemonState | undefined {
  if (!existsSync(join(home, "daemon-lock.sqlite"))) return undefined;
  const lock = acquire(home);
  if (!lock) return readState(home);
  lock.close();
  return undefined;
}

export function requestDaemonStop(home: string, state: DaemonState): void {
  try {
    writeFileSync(join(home, `daemon-stop-${state.id}`), "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export function ownDaemon(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = acquire(home);
  if (!lock) throw new Error(`Valet is already running for ${home}`);

  const statePath = join(home, "daemon.json");
  const id = randomUUID();
  const pendingPath = join(home, `daemon-${id}.tmp`);
  const stopPath = join(home, `daemon-stop-${id}`);
  const setPhase = (phase: Phase): void => {
    const state: DaemonState = { id, pid: process.pid, phase };
    writeFileSync(pendingPath, JSON.stringify(state), { mode: 0o600 });
    renameSync(pendingPath, statePath);
  };

  try {
    const previous = readState(home);
    if (previous) {
      rmSync(join(home, `daemon-stop-${previous.id}`), { force: true });
      rmSync(join(home, `daemon-${previous.id}.tmp`), { force: true });
    }
    setPhase("starting");
  } catch (error) {
    lock.close();
    throw error;
  }

  return {
    setPhase,
    stopRequested: () => existsSync(stopPath),
    release() {
      try {
        rmSync(statePath, { force: true });
        rmSync(stopPath, { force: true });
        rmSync(pendingPath, { force: true });
      } finally {
        lock.close();
      }
    },
  };
}

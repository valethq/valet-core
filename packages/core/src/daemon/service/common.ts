import { readFileSync } from "node:fs";

export type ServiceAction = "start" | "stop" | "restart" | "install" | "uninstall";

export interface ServiceOptions {
  home: string;
  cli: string;
}

export const SERVICE_MARKER = "Managed by the Valet CLI";

export function native(args: string[]): void {
  const result = Bun.spawnSync(args, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${args[0]} exited with status ${result.exitCode}`);
}

export function query(args: string[]) {
  return Bun.spawnSync(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
}

export function readDefinition(path: string, marker: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8");
    if (!text.split(/\r?\n/).includes(marker))
      throw new Error(`Refusing to change an unmanaged service at ${path}`);
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function serviceArgs({ home, cli }: ServiceOptions): [string, ...string[]] {
  return [process.execPath, cli, "daemon", "start", "--home", home];
}

export function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

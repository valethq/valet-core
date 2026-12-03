import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  type ServiceAction,
  type ServiceOptions,
  SERVICE_MARKER,
  native,
  query,
  readDefinition,
  serviceArgs,
} from "./common";

const UNIT = "valet.service";

function systemctl(...args: string[]): void {
  native(["systemctl", "--user", ...args]);
}

function unitValue(value: string): string {
  return JSON.stringify(value.replaceAll("%", "%%"));
}

export function systemdService(action: ServiceAction, options: ServiceOptions): void {
  const xdg = process.env.XDG_CONFIG_HOME;
  const configDir = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
  const path = join(configDir, "systemd", "user", UNIT);
  const marker = `# ${SERVICE_MARKER}`;
  const current = readDefinition(path, marker);

  if (action === "install") {
    const command = serviceArgs(options).map(unitValue).join(" ");
    const environment = process.env.PATH ?? "/usr/bin:/bin";
    const definition = `${marker}
[Unit]
Description=Valet daemon

[Service]
Type=simple
ExecStart=:${command}
Environment=${unitValue(`PATH=${environment}`)}
Restart=on-failure

[Install]
WantedBy=default.target
`;
    if (current !== undefined && current !== definition)
      throw new Error(
        `Service already installed at ${path}. Uninstall it before changing its configuration.`,
      );
    if (current === undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, definition, { flag: "wx", mode: 0o644 });
    }
    systemctl("daemon-reload");
    systemctl("enable", "--now", UNIT);
    const user = userInfo().username;
    const linger = query(["loginctl", "show-user", user, "--property=Linger", "--value"]);
    if (linger.stdout.toString().trim() !== "yes") {
      try {
        native(["loginctl", "enable-linger", user]);
      } catch {
        throw new Error(
          `Valet service is enabled for login. Run loginctl enable-linger ${user} to start it at boot.`,
        );
      }
    }
    return;
  }

  if (current === undefined) {
    if (action === "uninstall") return;
    throw new Error("Valet service is not installed");
  }
  if (action === "uninstall") {
    systemctl("disable", "--now", UNIT);
    rmSync(path);
    systemctl("daemon-reload");
    return;
  }
  systemctl(action, UNIT);
}

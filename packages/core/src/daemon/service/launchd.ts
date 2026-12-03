import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  type ServiceAction,
  type ServiceOptions,
  SERVICE_MARKER,
  native,
  query,
  readDefinition,
  serviceArgs,
  xml,
} from "./common";

export function launchdService(action: ServiceAction, options: ServiceOptions): void {
  const user = userInfo();
  if (user.uid === 0)
    throw new Error("Run as the user who should own the Valet daemon; this command invokes sudo.");
  const label = `hq.valet.daemon.${user.uid}`;
  const path = `/Library/LaunchDaemons/${label}.plist`;
  const target = `system/${label}`;
  const marker = `<!-- ${SERVICE_MARKER} -->`;
  const current = readDefinition(path, marker);
  const loaded = () => query(["launchctl", "print", target]).exitCode === 0;

  if (action === "install") {
    const args = serviceArgs(options)
      .map((arg) => `    <string>${xml(arg)}</string>`)
      .join("\n");
    const definition = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
${marker}
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>UserName</key><string>${xml(user.username)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key><string>${xml(user.homedir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>${xml(user.homedir)}</string>
    <key>PATH</key><string>${xml(process.env.PATH ?? "/usr/bin:/bin")}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
`;
    if (current !== undefined && current !== definition)
      throw new Error(
        `Service already installed at ${path}. Uninstall it before changing its configuration.`,
      );
    if (current === undefined) {
      const tmp = mkdtempSync(join(tmpdir(), "valet-launchd-"));
      try {
        const file = join(tmp, `${label}.plist`);
        writeFileSync(file, definition, { mode: 0o600 });
        native(["sudo", "/usr/bin/install", "-m", "0644", "-o", "root", "-g", "wheel", file, path]);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    if (!loaded()) native(["sudo", "/bin/launchctl", "bootstrap", "system", path]);
    return;
  }

  if (current === undefined) {
    if (action === "uninstall") return;
    throw new Error("Valet service is not installed");
  }
  if (action === "start") {
    if (loaded()) native(["sudo", "/bin/launchctl", "kickstart", target]);
    else native(["sudo", "/bin/launchctl", "bootstrap", "system", path]);
    return;
  }
  if (loaded()) native(["sudo", "/bin/launchctl", "bootout", target]);
  if (action === "restart") native(["sudo", "/bin/launchctl", "bootstrap", "system", path]);
  if (action === "uninstall") native(["sudo", "/bin/rm", path]);
}

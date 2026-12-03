import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ServiceAction,
  type ServiceOptions,
  SERVICE_MARKER,
  native,
  query,
  serviceArgs,
  xml,
} from "./common";

function quoteArgument(arg: string): string {
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;
}

export function windowsService(action: ServiceAction, options: ServiceOptions): void {
  const whoami = query(["whoami.exe", "/user", "/fo", "csv", "/nh"]);
  const sid = whoami.stdout.toString().match(/S-1-(?:\d+-)*\d+/)?.[0];
  if (whoami.exitCode !== 0 || !sid) throw new Error("Could not determine the current Windows account");
  const task = `Valet-${sid}`;
  const current = query(["schtasks.exe", "/query", "/xml", "/tn", task]);
  if (current.exitCode === 0) {
    const output = current.stdout;
    const definition =
      output[0] === 0xff || output[1] === 0 ? new TextDecoder("utf-16le").decode(output) : output.toString();
    if (!definition.includes(`<Description>${SERVICE_MARKER}</Description>`))
      throw new Error(`Refusing to change unmanaged task ${task}`);
  }

  if (action === "install") {
    if (current.exitCode === 0) throw new Error(`Task ${task} is already installed`);
    const [command, ...args] = serviceArgs(options);
    const definition = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${SERVICE_MARKER}</Description></RegistrationInfo>
  <Triggers><LogonTrigger><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Valet"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Valet">
    <Exec><Command>${xml(command)}</Command><Arguments>${xml(args.map(quoteArgument).join(" "))}</Arguments><WorkingDirectory>${xml(homedir())}</WorkingDirectory></Exec>
  </Actions>
</Task>
`;
    const tmp = mkdtempSync(join(tmpdir(), "valet-task-"));
    try {
      const path = join(tmp, "valet.xml");
      writeFileSync(path, `\ufeff${definition}`, "utf16le");
      native(["schtasks.exe", "/create", "/xml", path, "/tn", task]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    native(["schtasks.exe", "/run", "/tn", task]);
    console.log("The Valet task starts at Windows sign-in.");
    return;
  }

  if (current.exitCode !== 0) {
    if (action === "uninstall") return;
    throw new Error("Valet task is not installed or cannot be accessed");
  }
  if (action !== "start") native(["schtasks.exe", "/end", "/tn", task]);
  if (action === "start" || action === "restart") native(["schtasks.exe", "/run", "/tn", task]);
  if (action === "uninstall") native(["schtasks.exe", "/delete", "/tn", task, "/f"]);
}

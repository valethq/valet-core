import { expect, test } from "bun:test";
import { join } from "node:path";

const modulePath = join(import.meta.dir, "../packages/core/src/spinner.ts");
const script = `import { withSpinner } from ${JSON.stringify(modulePath)};
await withSpinner("Waiting for Valet", () => Bun.sleep(600));
console.log("Finished");`;
const command = [process.execPath, "-e", script];
const env = { ...process.env, TERM: "xterm-256color", NO_COLOR: "", CI: "" };

test("spinner output stays out of pipes", async () => {
  const child = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  expect(code).toBe(0);
  expect(stdout).toBe("Finished\n");
  expect(stderr).toBe("");
});

test.skipIf(process.platform === "win32")("spinner animates and clears the terminal", async () => {
  let output = "";
  const child = Bun.spawn(command, {
    env,
    terminal: {
      cols: 80,
      rows: 24,
      data: (_terminal, data) => {
        output += Buffer.from(data).toString();
      },
    },
  });
  try {
    expect(await child.exited).toBe(0);
    expect(output).toContain("Waiting for Valet");
    expect(output).toContain("\x1b[?25h");
    expect(output).toContain("Finished");
  } finally {
    child.terminal?.close();
  }
});

test.skipIf(process.platform === "win32")("interrupting a spinner preserves Ctrl+C", async () => {
  let output = "";
  const child = Bun.spawn([process.execPath, "-e", script.replace("sleep(600)", "sleep(3000)")], {
    env,
    terminal: {
      data: (_terminal, data) => {
        output += Buffer.from(data).toString();
      },
    },
  });
  try {
    const deadline = Date.now() + 2_000;
    while (!output.includes("Waiting for Valet") && Date.now() < deadline) await Bun.sleep(25);
    expect(output).toContain("Waiting for Valet");
    child.kill("SIGINT");
    await child.exited;
    expect(child.signalCode).toBe("SIGINT");
    expect(output).toContain("\x1b[?25h");
    expect(output).not.toContain("Finished");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
    child.terminal?.close();
  }
});

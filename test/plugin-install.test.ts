import { expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../packages/core/src/cli.ts");

function source(root: string, id: string): string {
  const dir = join(root, id);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      schema: 1,
      id,
      name: id,
      version: "0.1.0",
      valet: ">=0.0.0",
      main: "index.ts",
    }),
  );
  writeFileSync(join(dir, "index.ts"), "export default {};");
  return dir;
}

function homeWithPaths(root: string, pluginPaths: string[]): string {
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ pluginPaths }));
  return home;
}

function command(home: string, ...args: string[]): string[] {
  return [process.execPath, cli, "plugin", "install", "--home", home, ...args];
}

test("installs a local copy into the only configured path and rejects duplicates", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-plugin-install-"));
  try {
    const plugins = join(root, "my plugins");
    const home = homeWithPaths(root, [plugins]);
    const dir = source(root, "valet-test");
    const installed = Bun.spawnSync(command(home, "--local", dir, "--copy"));
    expect(installed.exitCode, installed.stderr.toString()).toBe(0);
    const destination = join(plugins, "valet-test");
    expect(lstatSync(destination).isDirectory()).toBe(true);
    expect(readFileSync(join(destination, "index.ts"), "utf8")).toBe("export default {};");
    const duplicate = Bun.spawnSync(command(home, "--local", dir, "--copy"));
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr.toString()).toContain("is already installed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!Bun.which("git"))("clones a plugin into the selected path and installs its dependencies", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-plugin-clone-"));
  try {
    const first = join(root, "first");
    const second = join(root, "second");
    const home = homeWithPaths(root, [first, second]);
    const dir = source(root, "valet-remote");
    const dependency = join(dir, "fixture-dep");
    mkdirSync(dependency);
    writeFileSync(
      join(dependency, "package.json"),
      JSON.stringify({ name: "fixture-dep", version: "0.1.0", main: "index.js" }),
    );
    writeFileSync(join(dependency, "index.js"), "export default 'fixture';");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "valet-remote", dependencies: { "fixture-dep": "file:./fixture-dep" } }),
    );
    writeFileSync(join(dir, "index.ts"), "import dep from 'fixture-dep'; console.log(dep);");
    for (const args of [
      ["init"],
      ["add", "."],
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-m",
        "Plugin fixture",
      ],
    ]) {
      const git = Bun.spawnSync(["git", ...args], { cwd: dir });
      expect(git.exitCode, git.stderr.toString()).toBe(0);
    }

    const install = Bun.spawnSync(command(home, "--git", dir, "--path", second));
    expect(install.exitCode, install.stderr.toString()).toBe(0);
    const destination = join(second, "valet-remote");
    expect(existsSync(join(destination, ".git"))).toBe(true);
    expect(existsSync(first)).toBe(false);
    const loaded = Bun.spawnSync([process.execPath, join(destination, "index.ts")], { cwd: destination });
    expect(loaded.exitCode, loaded.stderr.toString()).toBe(0);
    expect(loaded.stdout.toString().trim()).toBe("fixture");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "prompts for source, destination and local install mode",
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "valet-plugin-prompt-"));
    const first = join(root, "first");
    const second = join(root, "second");
    const home = homeWithPaths(root, [first, second]);
    const dir = source(root, "valet-linked");
    let output = "";
    const child = Bun.spawn(command(home), {
      env: { ...process.env, TERM: "xterm-256color", NO_COLOR: "1" },
      terminal: {
        cols: 120,
        rows: 30,
        data: (_terminal, data) => {
          output += Buffer.from(data).toString();
        },
      },
    });
    async function answer(question: string, response: string): Promise<void> {
      const deadline = Date.now() + 2_000;
      while (!output.includes(question) && Date.now() < deadline) await Bun.sleep(20);
      expect(output).toContain(question);
      child.terminal?.write(response);
    }
    try {
      await answer("Where is the plugin?", "\x1b[B\r");
      await answer("Local plugin folder", `${dir}\r`);
      await answer("Which plugin path should we install to?", "\x1b[B\r");
      await answer("How should we install the local folder?", "\r");
      expect(await child.exited).toBe(0);
      expect(realpathSync(join(second, "valet-linked"))).toBe(dir);
      expect(lstatSync(join(second, "valet-linked")).isSymbolicLink()).toBe(true);
      expect(existsSync(first)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
      child.terminal?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  12_000,
);

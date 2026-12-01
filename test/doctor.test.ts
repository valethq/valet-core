import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fxRoot } from "./helpers";

const cli = join(import.meta.dir, "../packages/core/src/cli.ts");
const homes: string[] = [];
function homeFor(pluginPaths: string[], plugins = {}) {
  const home = mkdtempSync(join(tmpdir(), "valet-doctor-"));
  homes.push(home);
  writeFileSync(join(home, "config.json"), JSON.stringify({ pluginPaths, plugins }));
  return home;
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function doctor(home: string) {
  const result = Bun.spawnSync([process.execPath, cli, "doctor", "--home", home]);
  expect(result.stderr.toString()).toBe("");
  return { code: result.exitCode, output: result.stdout.toString() };
}

test("doctor reports invalid effective config and accepts a valid user override", () => {
  const home = homeFor([fxRoot("badconfig")], {
    "valet-needs-config": { config: { count: "invalid" } },
  });
  const invalid = doctor(home);
  expect(invalid.code).toBe(1);
  expect(invalid.output).toMatch(/failed\s+valet-needs-config@[^\n]*invalid plugin config/);
  expect(invalid.output).toContain('missing required "token"');
  expect(invalid.output).toMatch(/ok\s+valet-sibling/);
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ plugins: { "valet-needs-config": { config: { token: "present", count: 3 } } } }),
  );
  expect(doctor(home).code).toBe(0);
  expect(readdirSync(home).sort()).toEqual(["config.json", "settings.json"]);
});

test("doctor reports a malformed raw pattern and continues checking sibling plugins", () => {
  const home = homeFor([fxRoot("badconfig")], {});
  const plugins = join(home, "plugins");
  const broken = join(plugins, "fx-broken-pattern");
  mkdirSync(broken, { recursive: true });
  writeFileSync(
    join(broken, "manifest.json"),
    JSON.stringify({
      schema: 1,
      id: "fx-broken-pattern",
      name: "Broken pattern",
      version: "0.1.0",
      main: "./index.ts",
      valet: "^0.1.0",
      configSchema: {
        type: "object",
        properties: { token: { type: "string", pattern: "[" } },
      },
    }),
  );
  writeFileSync(join(broken, "index.ts"), "export default {};");
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      pluginPaths: [plugins, fxRoot("badconfig")],
      plugins: {
        "fx-broken-pattern": { config: { token: "present" } },
        "valet-needs-config": { config: { token: "present" } },
      },
    }),
  );
  const result = doctor(home);
  expect(result.code).toBe(1);
  expect(result.output).toMatch(/failed\s+fx-broken-pattern@[^\n]*configSchema\.properties\.token\.pattern/);
  expect(result.output).toMatch(/ok\s+valet-sibling/);
  expect(result.output).toMatch(/ok\s+valet-needs-config/);
});

test("doctor reads uncheckpointed legacy KV values without moving them", () => {
  const home = homeFor([fxRoot("settings-v3")]);
  expect(doctor(home).code).toBe(0);
  expect(readdirSync(home)).toEqual(["config.json"]);
  const db = new Database(join(home, "valet.sqlite"), { create: true });
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    db.exec("CREATE TABLE plugin_kv (plugin TEXT, key TEXT, value TEXT)");
    db.query("INSERT INTO plugin_kv VALUES (?, ?, ?)").run("fx-v3", "note", "123");
    const files = readdirSync(home).sort();
    expect(files).toContain("valet.sqlite-wal");
    const invalid = doctor(home);
    expect(invalid.code).toBe(1);
    expect(invalid.output).toContain("note: expected string");
    db.query("UPDATE plugin_kv SET value = ?").run(JSON.stringify("old"));
    expect(doctor(home).code).toBe(0);
    expect(db.query("SELECT value FROM plugin_kv").get()).toEqual({ value: JSON.stringify("old") });
    expect(readdirSync(home).sort()).toEqual(files);
  } finally {
    db.close();
  }
});

test("doctor reports unresolved stored refs without printing resolved contents", () => {
  const key = "fx_doctor_missing_secret";
  const home = homeFor([fxRoot("settings-v3")], { "fx-v3": { config: { apiKey: `\${secret:${key}}` } } });
  const invalid = doctor(home);
  expect(invalid.code).toBe(1);
  expect(invalid.output).toContain(`\${secret:${key}} not found`);
  mkdirSync(join(home, "secrets"));
  writeFileSync(join(home, "secrets", key), "doctor-test-value", { mode: 0o600 });
  const valid = doctor(home);
  expect(valid.code).toBe(0);
  expect(valid.output).not.toContain("doctor-test-value");
});

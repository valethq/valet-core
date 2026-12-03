# valet-core

valet-core is a Bun/TypeScript plugin-based assistant platform: a headless valet process that
loads plugins from disk and orchestrates them. It provides the kernel (event bus, SQLite store,
scopes, lifecycle) and a JSON-only HTTP/WebSocket control plane. It serves no UI.

## Getting started

```sh
bun install
bun test
bun packages/core/src/cli.ts daemon start
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the normative specification.

## Install the CLI on Linux or macOS

From a Git checkout, run `./install.sh` as your user. The installer copies
the tracked checkout files to `/opt/valet/valet-core` on Linux or
`~/Library/Application Support/valet/valet-core` on macOS. It installs runtime dependencies there
and links the executable to `~/.local/bin/valet`. Add `~/.local/bin` to your `PATH` to run
`valet` by name.

On Linux, your user needs write access to `/opt/valet`. If that directory does not exist yet, create it first:

```sh
sudo install -d -o "$(id -u)" -g "$(id -g)" /opt/valet
```

If Bun is missing, the installer asks before running the [official Bun installer](https://bun.com/install).
On Linux, Bun's installer requires `unzip`. After installation, follow the printed `PATH` instructions
and reload your shell if needed.

On either system, run:

```sh
./install.sh
valet --help
valet plugin list
```

Set `VALET_INSTALL_DIR` and `VALET_BIN_DIR` to use different paths. The installer leaves an existing
installation or binary alone.

`valet plugin list [--home <dir>]` checks local plugin discovery and load order without activating
plugins. It reports failed plugins and exits with status 1 if any plugin failed those checks.

## Manage the daemon

```sh
valet daemon start
valet daemon start --detach
valet daemon status
valet daemon stop
```

`start` runs in the terminal by default. Use Ctrl+C to stop it, or run `valet daemon stop` from
another terminal. Detached output goes to `logs/daemon.log` under the Valet home. These commands
accept `--home <dir>` and default to `VALET_HOME` or `~/.valet`. Status refers to the daemon for
that home and exits with status 1 when it is stopped. The old `valet start` spelling still works.

## Rules

- **Caller identity is stamped by core.** Every emit, hook event, store write and scope call
  carries a `Caller` whose `plugin` is set by core from the plugin's own `ctx` — a plugin can
  never forge it. Any before hook may `deny(reason)`; the denial is reported with
  `by` = the denying plugin id.
- **The control plane port is for control only.** `Bun.serve` (default `127.0.0.1:7417`)
  serves JSON/MCP/webhooks: `/` returns a JSON status doc, `/api/core/*` the core REST API,
  `/ws` the multiplexed WebSocket, `/plugins/<id>/*` plugin routes. No static files, no HTML
  (plugin `text/html` responses become 500), and every response carries
  `Content-Security-Policy: default-src 'none'`.

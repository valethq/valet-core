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

## Install the CLI

From a Git checkout on Linux or macOS, run `./install.sh` as your user. On Windows, run
`powershell -ExecutionPolicy Bypass -File .\install.ps1` from the checkout. The installer copies
the tracked checkout files to `/opt/valet/valet-core` on Linux,
`~/Library/Application Support/valet/valet-core` on macOS, or
`%LOCALAPPDATA%\Programs\valet\valet-core` on Windows. It installs runtime dependencies there
and links the commands to `~/.local/bin/valet` and `~/.local/bin/valet-update` on Linux and macOS.
On Windows it writes `valet.cmd` and `valet-update.cmd` to `%LOCALAPPDATA%\Programs\valet\bin`.
Add the printed bin directory to your `PATH` to run `valet` by name.

On Linux, your user needs write access to `/opt/valet`. If that directory does not exist yet, create it first:

```sh
sudo install -d -o "$(id -u)" -g "$(id -g)" /opt/valet
```

If Bun is missing, the installer asks before running the [official Bun installer](https://bun.com/install).
On Linux, Bun's installer requires `unzip`. After installation, follow the printed `PATH` instructions
and reload your shell if needed.

Run the installer for your platform, then check the CLI:

```sh
./install.sh                                             # Linux or macOS
powershell -ExecutionPolicy Bypass -File .\install.ps1  # Windows
valet --help
valet plugin list
```

Set `VALET_INSTALL_DIR` and `VALET_BIN_DIR` to use different paths. The installer leaves an existing
installation or binary alone.

`valet plugin list [--home <dir>]` checks local plugin discovery and load order without activating
plugins. It reports failed plugins and exits with status 1 if any plugin failed those checks.

## Install plugins

`valet plugin install` prompts for a Git remote or a local folder. When Valet has more than one
configured plugin path, it asks which one to use. Local installs can link to the original folder
or make an independent copy.

```sh
valet plugin install --git https://github.com/valethq/valet-exec.git --path ~/.valet/plugins
valet plugin install --local ./valet-exec --symlink --path ~/.valet/plugins
valet plugin install --local ./valet-exec --copy --path ~/.valet/plugins
```

Use `--home <dir>` to read another Valet home's configuration. Git clones retain their repository
metadata for `valet update`. Clones and copies install production dependencies from `package.json`
with Bun and lifecycle scripts disabled. Symlinks use the original folder's dependencies. Valet
discovers the plugin the next time it starts.

## Update core and plugins

Run `valet update` or `valet-update` to pull from the current branch's upstream in the core
checkout and in each Git repository found through the configured plugin paths. Use
`--home <dir>` to read another Valet home's plugin configuration. Core updates require the CLI to
run from a Git checkout, including through a symlink to one. A copied install has no Git metadata.

The updater runs up to four pulls at once and shows each checkout in a live terminal list. Use
`--jobs <count>` to set the limit and `--plain --jobs 1` if Git needs to prompt for credentials.

Updates use fast-forward-only pulls. Before pulling a dirty checkout, the updater saves tracked and
untracked changes in a Git stash and prints the repository path and stash hash. To restore the edits,
run `git -C <repo> stash apply --index <hash>`. The updater keeps going if a checkout fails and exits
with status 1 if any update failed.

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

```sh
valet daemon service install
valet daemon service stop
valet daemon service start
valet daemon service restart
valet daemon service uninstall
```

`install` registers and starts the service using the current Bun and Valet paths. Use
`install --home <dir>` to select a different Valet home. Uninstall removes the registration and
keeps the Valet home and its data.

- **Linux** uses the `valet.service` systemd user unit. Installation enables lingering for startup
  before login. Lingering applies to the account and stays enabled after uninstall.
- **macOS** uses a system LaunchDaemon that runs as your user at boot. Service management may
  prompt for administrator access.
- **Windows** uses a Scheduled Task under your account. It starts at Windows sign-in.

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

#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'valet install: %s\n' "$1" >&2
  exit 1
}

[[ $(uname -s) == Linux ]] || fail "This installer requires Linux."
command -v bun >/dev/null || fail "Install Bun and add it to PATH first."

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
install_dir=$(realpath -ms -- "${VALET_INSTALL_DIR:-/opt/valet/valet-core}")
bin_dir=$(realpath -ms -- "${VALET_BIN_DIR:-$HOME/.local/bin}")
link="$bin_dir/valet"

[[ ! -e "$install_dir" && ! -L "$install_dir" ]] || fail "$install_dir already exists."
[[ ! -e "$link" && ! -L "$link" ]] || fail "$link already exists."

install_parent=$(dirname -- "$install_dir")
mkdir -p -- "$install_parent" "$bin_dir" || fail "The install and bin directories must be writable."
[[ -w "$bin_dir" ]] || fail "$bin_dir must be writable."
staging=$(mktemp -d -- "$install_parent/.valet-install.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT

git -C "$source_dir" ls-files -z |
  tar -C "$source_dir" --no-recursion --null -T - -cf - |
  tar -C "$staging" -xf -

(cd -- "$staging" && bun install --production --frozen-lockfile)

mv -nT -- "$staging" "$install_dir"
[[ ! -d "$staging" ]] || fail "$install_dir already exists."
ln -sT -- "$install_dir/packages/core/src/cli.ts" "$link"
printf 'Installed %s\n' "$link"

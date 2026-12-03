#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'valet install: %s\n' "$1" >&2
  exit 1
}

case $(uname -s) in
  Linux)
    default_install_dir=/opt/valet/valet-core
    link_flags=-sT
    ;;
  Darwin)
    default_install_dir="$HOME/Library/Application Support/valet/valet-core"
    link_flags=-sh
    ;;
  *) fail "This installer requires Linux or macOS." ;;
esac
command -v bun >/dev/null || fail "Install Bun and add it to PATH first."

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
install_dir=${VALET_INSTALL_DIR:-$default_install_dir}
bin_dir=${VALET_BIN_DIR:-$HOME/.local/bin}
install_name=$(basename -- "$install_dir")
install_parent=$(dirname -- "$install_dir")

mkdir -p -- "$install_parent" "$bin_dir" || fail "The install and bin directories must be writable."
install_parent=$(cd -- "$install_parent" && pwd -P)
bin_dir=$(cd -- "$bin_dir" && pwd -P)
install_dir="$install_parent/$install_name"
link="$bin_dir/valet"

[[ ! -e "$install_dir" && ! -L "$install_dir" ]] || fail "$install_dir already exists."
[[ ! -e "$link" && ! -L "$link" ]] || fail "$link already exists."
[[ -w "$bin_dir" ]] || fail "$bin_dir must be writable."
staging=$(mktemp -d "$install_parent/.valet-install.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT
checkout="$staging/$install_name"
mkdir -- "$checkout"

git -C "$source_dir" ls-files -z |
  tar -cf - -C "$source_dir" --no-recursion --null -T - |
  tar -C "$checkout" -xf -

(cd -- "$checkout" && bun install --production --frozen-lockfile)

mv -n -- "$checkout" "$install_parent/"
[[ ! -d "$checkout" ]] || fail "$install_dir already exists."
ln "$link_flags" -- "$install_dir/packages/core/src/cli.ts" "$link"
printf 'Installed %s\n' "$link"

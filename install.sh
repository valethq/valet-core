#!/usr/bin/env bash
set -euo pipefail

bold=''
cyan=''
green=''
reset=''
if [[ -t 1 && -z ${NO_COLOR:-} && ${TERM:-} != dumb ]]; then
  bold=$'\033[1m'
  cyan=$'\033[36m'
  green=$'\033[32m'
  reset=$'\033[0m'
fi

fail() {
  printf 'valet install: %s\n' "$1" >&2
  exit 1
}

step() {
  printf '  %s>%s %s\n' "$cyan" "$reset" "$1"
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
update_link="$bin_dir/valet-update"

[[ ! -e "$install_dir" && ! -L "$install_dir" ]] || fail "$install_dir already exists."
[[ ! -e "$link" && ! -L "$link" ]] || fail "$link already exists."
[[ ! -e "$update_link" && ! -L "$update_link" ]] || fail "$update_link already exists."
[[ -w "$bin_dir" ]] || fail "$bin_dir must be writable."
staging=$(mktemp -d "$install_parent/.valet-install.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT
printf '%sValet installer%s\n\n' "$bold" "$reset"
printf '  Install directory  %s\n  Command links      %s\n                     %s\n\n' "$install_dir" "$link" "$update_link"

bun_bin_dir=''
if ! command -v bun >/dev/null; then
  bun_bin_dir="${BUN_INSTALL:-$HOME/.bun}/bin"
  if [[ "$bun_bin_dir" != /* ]]; then
    bun_bin_dir="$PWD/$bun_bin_dir"
  fi
  if [[ ! -x "$bun_bin_dir/bun" ]]; then
    printf 'Can we install Bun? (valet needs it to run!) [y/N] ' >&2
    IFS= read -r answer || answer=''
    case "$answer" in
      [yY]|[yY][eE][sS]) ;;
      *) fail "Bun is required. Install it from https://bun.com/install and run this installer again." ;;
    esac
    command -v curl >/dev/null || fail "curl is required to download the Bun installer."
    step "Installing Bun"
    curl --proto '=https' --proto-redir '=https' -fsSL https://bun.com/install -o "$staging/install-bun.sh" ||
      fail "Could not download the Bun installer."
    bash "$staging/install-bun.sh" </dev/null || fail "The Bun installer failed."
    [[ -x "$bun_bin_dir/bun" ]] || fail "Bun was not found at $bun_bin_dir/bun."
  fi
  export PATH="$bun_bin_dir:$PATH"
fi

step "Copying checkout"
checkout="$staging/checkout/$install_name"
mkdir -p -- "$checkout"

git -C "$source_dir" ls-files -z |
  tar -cf - -C "$source_dir" --no-recursion --null -T - |
  tar -C "$checkout" -xf -

step "Installing Valet dependencies"
(cd -- "$checkout" && bun install --production --frozen-lockfile)

mv -n -- "$checkout" "$install_parent/"
[[ ! -d "$checkout" ]] || fail "$install_dir already exists."
ln "$link_flags" -- "$install_dir/packages/core/src/cli.ts" "$link"
ln "$link_flags" -- "$install_dir/packages/core/src/valet-update.ts" "$update_link"
printf '\n%sInstalled%s %s and %s\n' "$green" "$reset" "$link" "$update_link"
path_additions=$bun_bin_dir
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) path_additions="$bin_dir${path_additions:+:$path_additions}" ;;
esac
if [[ -n "$path_additions" ]]; then
  printf '  Add to your shell profile  export PATH=%q:"$PATH"\n' "$path_additions"
fi
printf '  Try                       valet --help\n'

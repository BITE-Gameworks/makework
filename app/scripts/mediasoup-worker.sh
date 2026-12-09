#!/usr/bin/env bash
# Builds mediasoup's call worker for the node's Linux archives (scripts/pack-node.mjs): the version in
# package-lock.json, compiled in a manylinux_2_28 container (AlmaLinux 8, glibc 2.28) so it runs on every Linux the
# bundled Node.js runs on. mediasoup's own prebuilt needs glibc 2.38 (decision 0043).
#   scripts/mediasoup-worker.sh <x64|arm64> <output file>
# Uses podman, else docker (CONTAINER picks one). Builds for the machine's own architecture only.
set -euo pipefail

arch="${1:-}"
out="${2:-}"
case "$arch" in
  x64) platform=x86_64 ;;
  arm64) platform=aarch64 ;;
  *) echo "Usage: $0 <x64|arm64> <output file>" >&2; exit 2 ;;
esac
if [ -z "$out" ]; then echo "Usage: $0 <x64|arm64> <output file>" >&2; exit 2; fi
if [ "$(uname -m)" != "$platform" ]; then
  echo "This machine is $(uname -m): build the $arch worker on a $platform machine." >&2
  exit 2
fi

# The highest glibc symbol version the worker may need: manylinux_2_28's own.
max_glibc=2.28
# The worker run without its MEDIASOUP_VERSION exits with this code when it can run at all (mediasoup's main.cpp).
runs_exit_code=41

app="$(cd "$(dirname "$0")/.." && pwd)"
engine="${CONTAINER:-$(command -v podman || command -v docker || true)}"
if [ -z "$engine" ]; then echo "Needs podman or docker." >&2; exit 1; fi

read -r version resolved integrity < <(node -e '
  const lock = require(process.argv[1]);
  const m = lock.packages["node_modules/mediasoup"];
  console.log(m.version, m.resolved, m.integrity);
' "$app/package-lock.json")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "mediasoup $version for linux-$arch"
curl -fsSL "$resolved" -o "$work/mediasoup.tgz"
expected="${integrity#sha512-}"
actual="$(openssl dgst -sha512 -binary "$work/mediasoup.tgz" | base64 -w0)"
if [ "$actual" != "$expected" ]; then
  echo "The mediasoup download doesn't match package-lock.json's integrity." >&2
  exit 1
fi
tar -xzf "$work/mediasoup.tgz" -C "$work"

# Docker runs the container as root, which would leave files the cleanup can't delete; rootless podman's root is
# already this user.
as_user=()
if [ "$(basename "$engine")" = docker ]; then as_user=(--user "$(id -u):$(id -g)" -e HOME=/tmp); fi

# The build fetches its pinned dependencies (meson wraps) and invoke, meson and ninja through pip, as mediasoup's
# own npm-scripts.mjs does.
"$engine" run --rm "${as_user[@]}" -v "$work/package:/mediasoup:Z" -w /mediasoup \
  -e PYTHON=/opt/python/cp312-cp312/bin/python3 -e PYTHONPATH=/mediasoup/worker/pip_invoke \
  "quay.io/pypa/manylinux_2_28_$platform" \
  bash -c '"$PYTHON" -m pip install --no-user --target worker/pip_invoke invoke &&
    "$PYTHON" -m invoke -r worker mediasoup-worker && strip worker/out/Release/mediasoup-worker'

worker="$work/package/worker/out/Release/mediasoup-worker"
needed="$(objdump -T "$worker" | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -Vu | tail -1)"
if [ "$(printf '%s\n%s\n' "$needed" "$max_glibc" | sort -V | tail -1)" != "$max_glibc" ]; then
  echo "The worker needs glibc $needed, more than $max_glibc." >&2
  exit 1
fi
status=0
"$worker" >/dev/null 2>&1 || status=$?
if [ "$status" != "$runs_exit_code" ]; then
  echo "The worker doesn't run here (exit code $status, expected $runs_exit_code)." >&2
  exit 1
fi

mkdir -p "$(dirname "$out")"
install -m 755 "$worker" "$out"
echo "$out (needs glibc $needed)"

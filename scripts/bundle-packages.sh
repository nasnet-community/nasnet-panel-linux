#!/usr/bin/env bash
# bundle-packages.sh ARCH OUT.tar - the Ubuntu 24.04 packages a router install
# needs, as a flat apt repo, for the offline bundle. Needs Docker; nothing of
# the target architecture runs, so amd64 can build arm64's.
#
# One tar and not a folder: panels up to v1.4.0 refuse a bundle of over 64 files.
set -euo pipefail

ARCH="${1:-}"
OUT="${2:-}"
case "$ARCH" in
    amd64) MIRROR=http://archive.ubuntu.com/ubuntu ;;
    arm64) MIRROR=http://ports.ubuntu.com/ubuntu-ports ;;
    *) echo "usage: $0 amd64|arm64 OUT.tar" >&2; exit 2 ;;
esac
[[ -n "$OUT" ]] || { echo "usage: $0 amd64|arm64 OUT.tar" >&2; exit 2; }

# What nasnet-tool.sh installs for a router, and libxml2 for the bundle's own
# PostgreSQL. Not git: only installs from source use it.
PACKAGES=(openssl apache2-utils ca-certificates wget curl unzip sqlite3
    nftables dnsmasq hostapd iw ethtool conntrack iwd libxml2)

# Dependencies are worked out against 24.04 as first released, so a machine
# that was never updated finds everything it lacks in the bundle.
BASE_IMAGE=ubuntu:noble-20240423
BUILD_IMAGE=ubuntu:24.04

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/repo"

base=$(docker create --platform "linux/$ARCH" "$BASE_IMAGE")
docker cp -q "$base:/var/lib/dpkg/status" "$work/status"
docker rm "$base" >/dev/null

cat > "$work/collect.sh" <<'COLLECT'
set -euo pipefail
arch=$1 mirror=$2; shift 2
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends apt-utils >/dev/null

root=/work/apt
mkdir -p "$root"/{lists/partial,archives/partial}
for suite in noble noble-updates noble-security; do
    echo "deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] $mirror $suite main universe"
done > "$root/sources.list"
apt=(apt-get -y -q
    -o APT::Architecture="$arch" -o APT::Architectures::="$arch"
    -o APT::Sandbox::User=root
    -o Dir::Etc::SourceList="$root/sources.list" -o Dir::Etc::SourceParts=/dev/null
    -o Dir::State::Lists="$root/lists" -o Dir::State::status=/work/status
    -o Dir::Cache::Archives="$root/archives" -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache=
    -o Acquire::Retries=3)
"${apt[@]}" update
"${apt[@]}" install --download-only "$@"

# apt writes 1%3a2.10 for 1:2.10, and a file: source would unescape it
for deb in "$root"/archives/*.deb; do
    name=${deb##*/}
    mv "$deb" "/work/repo/${name//%3a/_}"
done
cd /work/repo
apt-ftparchive packages . > Packages
tar --owner=0 --group=0 --sort=name -cf /work/packages.tar .
COLLECT

docker run --rm -v "$work:/work" "$BUILD_IMAGE" \
    bash -c 'bash /work/collect.sh "$@"; s=$?; chmod -R a+rwX /work; exit $s' _ "$ARCH" "$MIRROR" "${PACKAGES[@]}"

for pkg in "${PACKAGES[@]}"; do
    # already on every 24.04, or in the repo
    grep -qx "Package: $pkg" "$work/repo/Packages" "$work/status" \
        || { echo "$pkg is missing from the bundle's packages" >&2; exit 1; }
done

mv "$work/packages.tar" "$OUT"
echo "$OUT: $(grep -c '^Package: ' "$work/repo/Packages") packages for $ARCH, $(( $(wc -c < "$OUT") / 1048576 )) MB"

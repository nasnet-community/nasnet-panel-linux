#!/usr/bin/env bash
# Builds the app for one system into dist/, the same way the release does.
#   ./build.sh macos|windows|linux [version]
# macos needs a Mac, linux needs Linux with GTK 3 and WebKitGTK 4.1, windows builds anywhere.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

system="${1:-}"
version="${2:-v0.0.0-dev}"
name=nasnet-panel-linux-installer
title="NasNet Panel Linux Installer"
ldflags="-s -w -X $name/internal/buildinfo.Version=$version"

# macOS and Windows only take plain numbers
numbers="${version#v}"
numbers="${numbers%%-*}"
[[ $numbers =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || numbers=0.0.0

mkdir -p dist
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case "$system" in
macos)
    # Go's own oldest macOS. Without this the app only opens on the version it was built on.
    oldest=-mmacosx-version-min=13.0
    # Wails uses UTType without linking its framework
    export CGO_ENABLED=1 GOOS=darwin CGO_CFLAGS="-O2 $oldest" CGO_LDFLAGS="$oldest -framework UniformTypeIdentifiers"
    for arch in arm64 amd64; do
        GOARCH=$arch go build -trimpath -tags desktop,production -ldflags "$ldflags" -o "$work/$arch" .
    done
    app="$work/dmg/$title.app"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/appicon.iconset"
    lipo -create -output "$app/Contents/MacOS/$name" "$work/arm64" "$work/amd64"
    cp LICENSE "$app/Contents/Resources/"
    cp darwin/Info.plist "$app/Contents/Info.plist"
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $numbers" \
        -c "Set :CFBundleVersion $numbers" "$app/Contents/Info.plist"
    for size in 16 32 128; do
        sips -z $size $size frontend/dist/logo.png --out "$work/appicon.iconset/icon_${size}x${size}.png" >/dev/null
    done
    iconutil -c icns "$work/appicon.iconset" -o "$app/Contents/Resources/appicon.icns"
    # not a developer's signature, but without one macOS calls a downloaded app damaged
    codesign --force --sign - "$app"
    ln -s /Applications "$work/dmg/Applications"
    out="dist/$name-macos.dmg"
    hdiutil create -quiet -volname "$title" -srcfolder "$work/dmg" -ov -format UDZO "$out"
    ;;
windows)
    IFS=. read -r major minor patch <<<"$numbers"
    # go build links the .syso in, which gives the .exe its name and version
    trap 'rm -rf "$work" resource_windows_amd64.syso' EXIT
    go run github.com/josephspurrier/goversioninfo/cmd/goversioninfo@v1.7.0 \
        -o resource_windows_amd64.syso \
        -ver-major "$major" -ver-minor "$minor" -ver-patch "$patch" \
        -product-ver-major "$major" -product-ver-minor "$minor" -product-ver-patch "$patch" \
        -file-version "$numbers.0" -product-version "$version" versioninfo.json
    out="dist/$name-windows.exe"
    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 \
        go build -trimpath -tags desktop,production -ldflags "$ldflags -H windowsgui" -o "$out" .
    ;;
linux)
    mkdir "$work/$name"
    CGO_ENABLED=1 go build -trimpath -tags desktop,production,webkit2_41 -ldflags "$ldflags" -o "$work/$name/$name" .
    cp LICENSE "$work/$name/"
    out="dist/$name-linux.tar.gz"
    tar -czf "$out" -C "$work" "$name"
    ;;
*)
    echo "usage: ./build.sh macos|windows|linux [version]" >&2
    exit 1
    ;;
esac
echo "graphical-installer/$out"

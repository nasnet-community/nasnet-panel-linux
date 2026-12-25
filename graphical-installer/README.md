# NasNet Panel Linux Installer

A desktop app for macOS, Windows and Linux that sets up NasNet Panel as a router on an Ubuntu 24.04 machine. It works over SSH: it installs, resumes an unfinished install, updates and uninstalls. How to get and use it is in [Installation](../docs/installation.md#from-your-computer).

Built with [Wails v2](https://wails.io): Go, and a plain web page in `frontend/dist` that is edited by hand.

## How it works

The install logic stays in [`nasnet-tool.sh`](../nasnet-tool.sh). The app puts that script in a private folder under `/var/tmp` on the machine, runs it as root and shows the `@nasnet {...}` lines it prints with `--progress`. All of that is in `internal/linux`; `app.go` connects it to the page.

- **Login:** a password or an OpenSSH key, as root or as a user with sudo. The machine's SSH key is remembered, and a changed key stops the login until you accept the new one.
- **Release:** the newest one on GitHub, v1.5.0 or later. `release.json` is checked against the release key and the script against its checksum.
- **Offline bundle:** when the machine can't reach GitHub or its package mirror, this computer downloads the signed bundle and uploads it. **Advanced options** can force that, or take a bundle file you already have.
- **Panel link:** the script only knows the machine's own addresses. The app tries the address you typed first, then the script's, and shows the first one that opens from this computer.
- **Uninstall:** the script keeps the data on the machine, in `/var/backups/nasnet-panel`. The app can save the database and settings to this computer first. If either fails, nothing is removed.
- **Cancel** works until the script starts changing the machine, because stopping apt halfway breaks its packages.

What the app keeps is in a folder called `nasnet-panel-linux-installer`:

| | macOS | Windows | Linux |
|---|-------|---------|-------|
| SSH keys of machines | `~/Library/Application Support` | `%AppData%` | `~/.config` |
| Unfinished downloads | `~/Library/Caches` | `%LocalAppData%` | `~/.cache` |

It never saves passwords.

## Build

```bash
./build.sh macos|windows|linux [version]
```

The file lands in `dist/`. The macOS app needs a Mac to build, the Windows one builds anywhere, and the Linux one needs Linux with `libgtk-3-dev` and `libwebkit2gtk-4.1-dev`. CI and the release run the same script, see [`installer-app.yml`](../.github/workflows/installer-app.yml).

To try a change without packaging it, on a Mac:

```bash
CGO_LDFLAGS="-framework UniformTypeIdentifiers" go run -tags desktop,production .
```

## Test

```bash
gofmt -l . && go vet ./... && go test ./...
```

The tests use a small SSH server of their own. `TestLive` in `internal/linux/live_test.go` runs against a real machine; its comment lists the `NASNET_LIVE_*` variables. Without them it is skipped.

## License

MIT, see [LICENSE](./LICENSE). The app began as the installer of [nasnet-panel](https://github.com/nasnet-community/nasnet-panel) by the NASNET Community.

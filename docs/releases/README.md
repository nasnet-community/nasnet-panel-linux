# Releasing

1. Choose the next version. Use a major version for incompatible API or database changes. A tag with a hyphen, such as `v1.2.0-rc.1`, is a prerelease: only panels with the beta channel on offer it.
2. Update `web-panel/package.json` and write concise notes in `docs/releases/vX.Y.Z.md`, including upgrade requirements. Preview the notes before publishing. Panels show these notes before they update.
3. Run the checks in `.github/workflows/ci.yml`, commit the release changes, push `main`, and wait for CI to pass on that commit.
4. Tag that commit with `git tag -a vX.Y.Z -m 'Release vX.Y.Z'`, then push the tag with `git push origin vX.Y.Z`.
5. Wait for the jobs in `.github/workflows/release.yml`. They build the installer app for macOS, Windows and Linux, then the Linux amd64/arm64 binaries and offline bundles, sign them all, create a draft GitHub release using the saved notes, and publish Docker images to GHCR.
6. Verify the assets, checksums, image architectures, and embedded version, and check the signature with `go run ./cmd/release-sign verify release.json` (with `release.json.sig` next to it). Publish the draft with `gh release edit vX.Y.Z --draft=false --latest`, or without `--latest` for a prerelease. Panels see a release only once it is published.

The Git tag supplies the panel binary and Docker version through build flags. Keep `cmd.Version` as `dev` for unversioned development builds. Do not move an already published tag; use a new version for a correction. Panels compare tags, so a rebuilt tag is never offered.

## Signing

Every release is signed with an Ed25519 key, and panels refuse files no trusted key signed. The workflow stops before building the panel if the `RELEASE_SIGNING_KEY` secret is missing or isn't trusted by the code being released.

- **Set up once:** run `go run ./cmd/release-sign keygen`. Put the private key in the repository secret `RELEASE_SIGNING_KEY` and keep an offline copy: losing it means every panel needs a manual `sudo nasnet` update to trust a new key. Add the printed `mustKey(…)` line to `PublicKeys` in `pkg/signing/keys.go`, and the quoted line under it to `RELEASE_KEYS` in `nasnet-tool.sh`, which checks releases with OpenSSL before the panel can, and to `releaseKeys` in `graphical-installer/internal/linux/release.go`. Tests fail while the lists differ.
- **Rotate:** ship a release, signed by the old key, that lists both keys; switch the secret in the next one; drop the old key in the one after.
- **What is signed:** `release.json` lists every asset with its SHA-256 and carries the notes; its `agents_gz` key lists each agent's gzipped copy with the checksum and signature of the plain binary it unpacks to; `bundle.json` inside each offline bundle lists every file in it, so an uploaded bundle checks itself; each agent binary has a `.sig` its nodes verify. A gzipped agent has no signature of its own: a node unpacks it and checks the plain binary.

## The router key

`ROUTER_KEY_SECRET` is a repository secret that goes into the panel binaries at build time. The router role signs its device ID with it to get a NasNet VPN, so it has to be the value the NasNet API checks. The workflow stops before building if it is missing.

## Upgrade steps

A release that older panels can't jump to directly names the oldest version that may update straight to it, in a comment at the top of its notes:

```markdown
<!-- min_from: v1.2.0 -->
```

Panels older than that are offered the newest release they can take first.

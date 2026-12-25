# 🧑‍💻 Development

How to build and run NasNet Panel from source.

## What you need

| Tool | Version |
|------|---------|
| Go | 1.27.4 |
| Node.js | 24.20 or newer (not 25) |
| pnpm | 12.3.4 |

## Build

```bash
git clone https://github.com/nasnet-community/nasnet-panel-linux.git
cd nasnet-panel-linux
make build
```

`make build` builds the web panel, downloads the geo files and compiles `./main`.

The Go code embeds the built web panel and two geo files, so `go build`, `go vet` and `go test` fail until they exist. `make web` and `make geofiles` create them. For Go-only work, empty stand-ins are enough:

```bash
mkdir -p web-panel/dist && : > web-panel/dist/index.html
: > pkg/geofiles/embedded/geoip.dat && : > pkg/geofiles/embedded/geosite.dat
```

| Target | Does |
|--------|------|
| `make web` | Installs and builds the web panel |
| `make geofiles` | Downloads the geo files, if missing |
| `make build` | Both, then builds the panel as `./main` |
| `make build-agent` | Builds `nasnet-agent` for amd64 and arm64 into `bin/agent/` |
| `make proto` | Regenerates the gRPC code from `proto/` |

A build from source can't get a NasNet VPN: that needs the `ROUTER_KEY_SECRET` official releases are built with. Everything else works. `make build` uses the secret when it is in the environment.

## Run it locally

1. Create `.env` in the repository root:

   ```bash
   DB_DRIVER=sqlite
   JWT_SECRET_KEY=<output of: openssl rand -hex 32>
   ADMIN_PASSWORD_HASH='<output of: go run . hash-password yourpassword>'
   ```

2. Start the backend. It listens on port 9761:

   ```bash
   go run . serve
   ```

3. Start the web panel with live reload. It serves on port 3000 and passes API calls to the backend:

   ```bash
   cd web-panel
   pnpm install
   pnpm dev
   ```

> ⚠️ Run this way, the panel is a VPN server. The router role needs Ubuntu 24.04, root and `NASNET_ROUTER_MODE=1`, so test it on a spare machine or a VM, never on the machine you are working from.

## Tests and checks

```bash
go vet ./...
go test -race ./internal/... ./pkg/... ./transport/... ./cmd/... ./config/...

cd web-panel
pnpm typecheck && pnpm lint && pnpm test
```

The installer has its own tests, which run nothing on your system:

```bash
bash scripts/test-installer.sh
```

The installer app is a Go module of its own, so the commands above leave it out. See [graphical-installer](../graphical-installer/README.md) for how to build it.

```bash
cd graphical-installer
go vet ./... && go test ./...
```

CI runs all of these on every pull request.

## The Remote Nodes plugin's page

The page in `cmd/remote-nodes/web` uses `@nasnet-community/ui`, which is on GitHub Packages. Reading it needs a GitHub token with the `read:packages` scope, even though the package is public. Log in once before `npm install`:

```bash
npm login --scope=@nasnet-community --registry=https://npm.pkg.github.com
# Username: your GitHub user, Password: the token
```

To build `Dockerfile.remote-nodes`, pass the same token as a build secret: `NODE_AUTH_TOKEN=<token> docker build --secret id=npm_token,env=NODE_AUTH_TOKEN -f Dockerfile.remote-nodes .` See [its README](../cmd/remote-nodes/web/README.md) for more.

## The gRPC definitions

`proto/node_agent.proto` is the API the agent serves, and `proto/agent_hub.proto` is the one the panel serves for nodes that dial in. After changing either, run `make proto` and commit the generated code in `pkg/agent/pb` and `pkg/hub/pb`.

## Where things are

See [Architecture](./reference/architecture.md#the-code) for the layout of the code.

## Releases

Releases are built by CI from a version tag. See [releases](./releases/README.md).

## License

AGPL-3.0. See [LICENSE](../LICENSE).

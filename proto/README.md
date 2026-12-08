# gRPC definitions

Two files describe how the panel and a node's agent talk:

| File | Service | Generated code |
|------|---------|----------------|
| `node_agent.proto` | The API the agent serves. The panel calls it in Direct mode. | `pkg/agent/pb` |
| `agent_hub.proto` | The API the panel serves for nodes that dial in (Reverse mode). | `pkg/hub/pb` |

## Regenerate

You need `protoc` and the two Go plugins:

```bash
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@latest
```

Then, from the repository root:

```bash
make proto
```

Commit the generated files together with the `.proto` change.

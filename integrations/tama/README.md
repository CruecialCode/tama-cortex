# Tama v1 local runtime

Tama v1 keeps the model replaceable and puts continuity in a local SQLite
ledger. Accepted lessons carry an evidence payload and remain separate from
model weights. `tama dream` proposes one narrow, reversible lesson. It never
accepts a lesson or trains a model. `tama accept` is the explicit owner action.

The default runtime is a loopback `llama-server` using the verified standard
Inkling 2 Mini IQ4_NL artifact. The setup script can install it as a macOS
LaunchAgent. No network listener, cloud provider, or external tool is enabled.

```bash
scripts/setup-tama.sh                 # preview
scripts/setup-tama.sh --apply         # install runtime, model, LaunchAgents, and T3 MCP entry
~/.local/bin/tama doctor
~/.local/bin/tama ask "What is the load-bearing assumption here?"
```

The standard artifact is the first release target because it was actually run
on this Mac. Community abliterated weights are not selected automatically.
They can be evaluated as a separate model pointer only after their exact source,
digest, safety behavior, and rollback are recorded.

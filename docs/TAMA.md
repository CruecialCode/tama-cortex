# Tama v1

Tama v1 is a local Rook runtime. It keeps the model replaceable and puts
continuity in an owner-only SQLite ledger under `~/.tama-cortex/tama`.
Accepted lessons carry their evidence. The model never writes a lesson, changes
permissions, calls a tool, or changes its own weights.

## Install

```bash
scripts/setup-tama.sh                 # preview
scripts/setup-tama.sh --apply         # install the model and both loopback services
~/.local/bin/tama doctor
```

The installer pins llama.cpp b13638 and `ggml-org/Inkling-2-Mini-GGUF` revision
`0bdc580634ceac4c4d921f452777bf44228de9af`, file
`Inkling-2-Mini-IQ4_NL.gguf`, SHA-256
`cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4`. It also
adds the narrow `tama` MCP server to `~/.codex/config.toml`. Restart T3 Code to
load the new MCP entry.

The model server listens on `127.0.0.1:11435`. Tama's API listens on
`127.0.0.1:11436`. The launch agents use an explicit environment allowlist and
do not inherit shell credentials. The model service is always-on after install,
but it has no external network listener.

## Continuous learning boundary

`Tama` has three separate layers.

- Context is assembled at request time from the Cortex brief, accepted lessons,
and recent local turns.
- `tama dream` turns supplied, verified observations into one proposed lesson.
- `tama accept` is the explicit owner action. A rejected or retired proposal is
never active.

There is no automatic overnight training in v1. The manifest records
`weights_mutable: false` and `adapter.status: not-supported`. This is deliberate.
Truffle's public account describes immediate editable guidance, correction
sweeps, weekly retirement of stale entries, reserved holdouts, and rollback
before adapter promotion. Tama has the first two reversible control-plane
pieces. It does not claim a weight update until a real train, save, reload,
disable, holdout, and rollback cycle is demonstrated on this exact model and
Mac.

## What makes it feel like Tama

The Dross-like target is an observable coordination pattern. Tama keeps a
stable local session by default, carries accepted commitments into later turns,
updates its working model when a checked correction retires an old lesson, and
uses a counter-model when a decision is worth interrupting. It stays quiet for
cheap reversible experiments and drops humor when the stakes turn serious.

That can create a convincing sense of a continuing partner without asserting
private consciousness. A line such as “I remember you” is not evidence. The
test is whether the next decision changes for the right reason, whether Tama
can say what would prove it wrong, and whether Josh still makes better choices
when the scaffold is withdrawn.

The default MCP session is `default`. Pass `session` to `tama_ask` or
`--session` to the CLI for an isolated conversation. Set `history` to `false`
for a fresh-harness test. Accepted lessons remain shared across sessions,
while raw turns stay within their session.

Tama reads the recent `tama-v1` Cortex workstream by default. Set
`TAMA_CORTEX_MODE=brief` only when diagnosing the broad board brief. Keeping
unrelated projects out of the normal packet is part of continuity, not a loss
of memory.

## Model choice

Inkling 2 Mini is the only candidate measured on this machine. The previous
private run used the standard post-trained model and observed about 19 GiB
resident while warm. The source snapshot for Qwen3.6 35B-A3B is about 71.9 GB
before quantization. Inkling 2 Small is far beyond this machine's practical
single-model budget.

Community repositories label several Inkling and Qwen variants
“abliterated”. Those labels do not establish better reasoning, calibration,
privacy, or deletion. Tama v1 does not install one by default. An alternate
model must be a separately pinned experiment with its own digest, benchmark,
rollback pointer, and owner decision.

## T3 Code tools

The MCP server exposes only three local tools.

- `tama_ask` returns advice from the local model and current accepted context.
- `tama_status` reports the model identity, service URL, lesson counts, and
weight mutability.
- `tama_dream` proposes a lesson and never accepts or trains it.

The tools have no shell, filesystem, network, board-write, or purchase ability.

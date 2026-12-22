# Tama Cortex in your agents

What each agent is told, and what puts it there.

| Path | What it is |
| --- | --- |
| `system-instructions/tama-cortex-protocol.md` | the rules every agent gets, at most 450 words |
| `snippets/` | what differs per harness: its `CORTEX_HARNESS`, and how it finds its exact model. `memory.md` is added only while the memory is set up |
| `hooks/tama-cortex-session-start.sh` | prints `cortex brief` when a Claude Code or Codex session starts |
| `install.mjs` | the installer, run by `scripts/install-tama-cortex.sh` |
| `shared.mjs` | what both installers need of a Mac: ports, LaunchAgents, whole-file writes |
| `memory/` | the memory's setup, run by `scripts/setup-memory.sh` (below) |
| `../skills/tama-cortex/SKILL.md` | the longer how-to |

## Install

```bash
scripts/install-tama-cortex.sh             # say what it would do
scripts/install-tama-cortex.sh --apply     # do it
scripts/install-tama-cortex.sh --uninstall --apply
```

Run it from a checkout that stays where it is: the `cortex` and `vb` links and
the server point into it. It writes:

- the protocol, between `<!-- tama-cortex:start -->` and
  `<!-- tama-cortex:end -->`, in `~/.claude/CLAUDE.md`, every
  `~/.claude-*/CLAUDE.md`, `~/.codex/AGENTS.md`, every
  `~/.codex-*/AGENTS.md`, and `~/.gemini/GEMINI.md`,
  for the harnesses you have;
- a `SessionStart` hook in each `settings.json` and each Codex `hooks.json`,
  beside the ones there;
- `~/.local/bin/cortex` and `~/.local/bin/vb`;
- the LaunchAgent `com.tama-cortex.serve`, which runs `cortex serve` on
  `127.0.0.1:4747` and logs to `~/.tama-cortex/serve.log`.

Each file it changes is first copied to a `.bak` beside it. Running it again
updates the block and the hook and leaves the rest. `--uninstall` removes what
it added and keeps what agents wrote.

Codex runs a new hook only after you trust it with `/hooks`, once in each
`CODEX_HOME`.

When a process it didn't start has the port, the installer names it and changes
nothing. `--replace-server` is the only way it stops one, and it asks it to end,
never forces it.

## Agents it doesn't reach

Antigravity reads `~/.gemini/GEMINI.md`. For Grok Bot, or any agent on another
harness, give it the protocol, then `snippets/grok-bot.md`, and the skill if it
loads skills.

## Memory

A cortex's memory is [Hindsight](https://github.com/hindsightai/hindsight)
1.4.0 (MIT), on this Mac. It is optional: the cortex works in full without it.

```bash
scripts/setup-memory.sh                        # say what it would do
scripts/setup-memory.sh --apply                # install and start it
scripts/setup-memory.sh --status               # running, and what it answers when checked
scripts/setup-memory.sh --backup <file> --apply
scripts/setup-memory.sh --restore <file> --apply
scripts/setup-memory.sh --uninstall --apply    # keeps what it holds
```

Setting it up is for the owner to decide, so no `cortex` error and no installed
instruction points an agent at that script. After you set it up, run
`scripts/install-tama-cortex.sh --apply` again: it adds the line that tells
agents to use the memory, and takes it out again after an uninstall.

It needs Node 22.18 or later and [`uv`](https://docs.astral.sh/uv/), which it
asks for and doesn't install. The first run downloads Python, about 200 packages
(1.1 GB installed), and an embedding model (0.5 GB). After that, storing,
searching, and recall need no network. It has been run on macOS on Apple silicon
only.

Everything is under `~/.tama-cortex/memory` (or `$CORTEX_HOME/memory`), readable
by you alone, and the LaunchAgent `com.tama-cortex.memory` runs it. The API is
`127.0.0.1:8888` and the database `127.0.0.1:8889`; `--port` and `--db-port`
change them, and a port something else holds is refused, never taken. The API
key is in `memory/key`, the database password in `memory/pgpass`.

### What differs from Hindsight's defaults

`memory/settings.mjs` has every setting with its reason. The ones that matter:

| As shipped | Here |
| --- | --- |
| listens on `0.0.0.0` with no authentication | `127.0.0.1`, and a key required |
| embedded Postgres takes the password `hindsight` from any local process | its own Postgres, with a random password |
| that password is written to the log, and passed to `psql` as an argument | read from a file; in no log or process list |
| `fsync` off | on |
| session turns deleted after 7 days | kept until you delete them |
| loads a `.env` above where it runs, over its environment | loads none |
| ONNX Runtime's telemetry is on | off, with tracing and update checks |
| an OpenAI model expected | no LLM |

Every start checks that both ports listen on loopback only, that a request
without the key is refused, that the database refuses `hindsight`, and that
`fsync` is on. A server that fails one is stopped and stays stopped;
`memory/memory.log` says which.

What needs no key: `/health`, `/version`, `/metrics`, `/docs`, and
`/openapi.json` answer any process on this Mac. They describe the server, not
what it holds. Any process running as you can read the key file, as it can the
database's files.

### Backup

Hindsight calls its embedded database unfit for production. Here that means one
Postgres on one disk: no replica, no failover, and no backup unless you make
one. With `fsync` on, a crash or a power cut loses only what was being written;
a lost or damaged disk loses everything.

Make one before upgrading. `--backup <file>` writes the whole database: sessions, turns, documents,
memories and their vectors, and bank settings. It does not hold the key, the
password, the setup's settings, or the board. The file is not encrypted.

To restore on a new machine or into an empty directory, run `--apply`, then
`--restore <file> --apply`. Restoring over a memory that holds something also
needs `--yes`. The file is loaded into a database of its own first, so one that
fails to load leaves what was there.

### An LLM

There is none until you turn one on, and then `--llm` is the only way:

```bash
HINDSIGHT_API_LLM_API_KEY=... scripts/setup-memory.sh --llm anthropic          # say what it would send
HINDSIGHT_API_LLM_API_KEY=... scripts/setup-memory.sh --llm anthropic --apply --yes
scripts/setup-memory.sh --llm ollama --apply --yes                             # a model on this Mac
scripts/setup-memory.sh --llm none --apply                                     # off again
```

It prints what would be sent, to whom, and what you gain, and changes nothing
without `--yes`. The key comes from that variable or `--llm-key-file`, never an
argument, and is kept in `memory/llm-key`. `reflect` needs an LLM; search and
recall don't. Observations stay off with one: what is held true is for the board
to say.

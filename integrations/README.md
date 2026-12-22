# Tama Cortex in your agents

What each agent is told, and what puts it there.

| Path | What it is |
| --- | --- |
| `system-instructions/tama-cortex-protocol.md` | the rules every agent gets, at most 450 words |
| `snippets/` | what differs per harness: its `CORTEX_HARNESS`, and how it finds its exact model |
| `hooks/tama-cortex-session-start.sh` | prints `cortex brief` when a Claude Code or Codex session starts |
| `install.mjs` | the installer, run by `scripts/install-tama-cortex.sh` |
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

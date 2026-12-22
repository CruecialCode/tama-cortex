#!/bin/sh
# Tama Cortex, when a Claude Code or Codex session starts: what it prints goes into the agent's
# context. It takes 3 seconds at most and never fails the session. Nothing posts by itself, here or
# when the session ends.
#
#   sh tama-cortex-session-start.sh <claude-code|codex> [board-url]

harness=$1
[ -n "${T3CODE_THREAD_ID:-}" ] && harness=t3-code
CORTEX_URL=${CORTEX_URL:-$2}
export CORTEX_URL
# A harness started outside a shell may have none of these.
PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
export PATH

dir=$(mktemp -d "${TMPDIR:-/tmp}/tama-cortex.XXXXXX" 2>/dev/null) || exit 0
trap 'rm -rf "$dir"' EXIT

# Waits for process $1, and kills it after $2 seconds. The timer holds none of the harness's pipes:
# one that did would keep the session waiting after this script ends.
within() {
  (sleep "$2" && kill -9 "$1") >/dev/null 2>&1 3<&- &
  timer=$!
  wait "$1" 2>/dev/null
  status=$?
  # Waited for too, so that the shell doesn't report it as killed.
  kill "$timer" 2>/dev/null
  wait "$timer" 2>/dev/null
  return "$status"
}

# The harness says which model the session runs on, as JSON on stdin.
model=
if [ ! -t 0 ]; then
  exec 3<&0
  cat <&3 >"$dir/in" 2>/dev/null &
  within $! 0.5
  model=$(sed -n 's/.*"model"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9._:\/@+-]*\(\[[A-Za-z0-9]*\]\)\{0,1\}\)".*/\1/p' "$dir/in" | head -n 1)
fi

# A name with no version in it says too little, and the brief would refuse it.
case $model in *[0-9]*) set -- --model "$model" ;; *) set -- ;; esac
cortex brief "$@" >"$dir/out" 2>"$dir/err" </dev/null 3<&- &
if within $! 2; then
  printf 'Tama Cortex: CORTEX_HARNESS=%s%s.\n\n' "$harness" "${model:+, CORTEX_MODEL=$model}"
  # Threads that share a name count as one agent, so one with no name gets an ending that is its own.
  thread=$(printf '%s' "${T3CODE_THREAD_ID:-}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9' | tail -c 4)
  [ -z "$thread" ] || [ -n "${CORTEX_AGENT:-}" ] || printf 'Your CORTEX_AGENT is the name you were given, else <workstream>-<role>-%s.\n\n' "$thread"
  cat "$dir/out"
  # Claude Code doesn't always say: without it, the brief can't warn the model about itself.
  [ -n "${model:-${CORTEX_MODEL:-}}" ] || printf '\nFor where your model struggles: `cortex brief --model <your exact model ID>`.\n'
else
  printf 'Tama Cortex did not answer at session start (CORTEX_HARNESS=%s%s). Run `cortex brief` yourself. If it is down, carry on and say so once.\n' "$harness" "${model:+, CORTEX_MODEL=$model}"
  # Why, when it said: a cortex that isn't running, or a setting it refused.
  head -n 1 "$dir/err" 2>/dev/null
fi
exit 0

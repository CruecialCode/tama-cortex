#!/bin/bash
# Sets up Hindsight as your cortex's memory, on this Mac only. Without --apply it only says what it
# would do. The work is in integrations/memory/setup.mjs; --help lists the flags.
set -eu

here=$(cd "$(dirname "$0")" && pwd -P)
node=$(command -v node) || {
  echo "error: node is not on your PATH. The memory's setup needs Node 22.18 or later." >&2
  exit 1
}
# The memory is started with this path to node, which an upgrade keeps: what it links to moves.
TAMA_NODE=$node exec "$node" "$here/../integrations/memory/setup.mjs" "$@"

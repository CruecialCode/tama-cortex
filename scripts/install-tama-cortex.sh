#!/bin/bash
# Installs Tama Cortex for the agents on this Mac. Without --apply it only says what it would do.
# The work is in integrations/install.mjs; --help lists the flags.
set -eu

here=$(cd "$(dirname "$0")" && pwd -P)
node=$(command -v node) || {
  echo "error: node is not on your PATH. Tama Cortex needs Node 22.18 or later." >&2
  exit 1
}
# The server is started with this path to node, which an upgrade keeps: what it links to moves.
TAMA_NODE=$node exec "$node" "$here/../integrations/install.mjs" "$@"

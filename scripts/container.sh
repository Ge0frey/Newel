#!/bin/sh
# Runs the validator and the team's miners side by side, and starts either one again if it stops.
set -eu
umask 077
: "${NEWEL_KEYS:?is missing: the hotkeys, packed as the Dockerfile says}"
keys="$HOME/.bittensor/wallets/$NEWEL_WALLET"
mkdir -p "$keys" "$NEWEL_STATE"
printf %s "$NEWEL_KEYS" | base64 -d | tar -xz -C "$keys"
unset NEWEL_KEYS

keep() {
  while :; do
    newel "$1" || true
    echo "newel $1 stopped, and starts again in 20 seconds"
    sleep 20
  done
}
trap 'trap - TERM INT; kill 0' TERM INT
keep validator &
keep miners &
wait

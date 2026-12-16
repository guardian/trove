#!/usr/bin/env bash

# Runs curl with the Trove developer API key (from the macOS Keychain) sent as
# the x-api-key header. All arguments are passed through to curl.
#
# Usage: TROVE_STAGE=CODE ./scripts/trove-curl.sh [curl args...] <url>
# Run ./scripts/store-api-key.sh first to populate the Keychain.

set -euo pipefail

stage="${TROVE_STAGE:-CODE}"
service="trove-api-key-${stage}"

if ! key="$(security find-generic-password -a "${USER}" -s "${service}" -w 2>/dev/null)"; then
	echo "No API key for ${stage} in Keychain; run ./scripts/store-api-key.sh ${stage} first." >&2
	exit 1
fi

# Read the header from a file descriptor so the key isn't visible in curl's argv,
# leaving stdin free for request bodies.
exec curl -sS -H @<(printf 'x-api-key: %s\n' "${key}") "$@"

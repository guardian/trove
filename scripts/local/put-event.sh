#!/usr/bin/env bash
# Puts a Crier event for a CAPI article on the LOCAL Kinesis stream, for the listener Lambda in MiniStack to process.
#
#   scripts/local/put-event.sh update world/2026/oct/30/example
#   scripts/local/put-event.sh delete world/2026/oct/30/example
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
source "$ROOT/scripts/local/env.sh"

if [[ $# -ne 2 ]]; then
	echo "Usage: $0 <update|delete> <articleId>" >&2
	exit 1
fi

data=$(cd "$ROOT/lambdas/trove-listener" && node scripts/encode-event.ts "$1" "$2")
aws kinesis put-record --stream-name "$LOCAL_KINESIS_STREAM" --partition-key "$2" --data "$data" \
	--cli-binary-format base64 --output text --query SequenceNumber >/dev/null
echo "Put $1 event for $2 on $LOCAL_KINESIS_STREAM"

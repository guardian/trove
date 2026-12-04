#!/usr/bin/env bash
# Runs the backfill against the LOCAL stack in MiniStack: it reads the CAPI key from MiniStack's SSM and sends to the
# backfill queue, which the embedder Lambda in MiniStack consumes.
#
#   scripts/local/backfill.sh            # directly with node
#   scripts/local/backfill.sh --docker   # builds and runs the image that runs in Fargate
#
# Set BACKFILL_INPUT to the run's JSON input, e.g. a date range (see tasks/trove-backfill/README.md).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
source "$ROOT/scripts/local/env.sh"

queue_url=$(local_queue_url EmbedderBackfillQueue)
cd "$ROOT"

if [[ "${1:-}" == "--docker" ]]; then
	docker build -f tasks/trove-backfill/Dockerfile -t trove-backfill .
	# On the compose network, MiniStack is reached by its service name rather than localhost. --read-only matches the
	# read-only filesystem in Fargate.
	docker run --rm --read-only --network trove \
		-e AWS_ENDPOINT_URL=http://ministack:4566 \
		-e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_REGION -e BACKFILL_INPUT \
		-e CAPI_KEY_PARAMETER="$LOCAL_CAPI_KEY_PARAMETER" \
		-e BACKFILL_EMBEDDER_QUEUE_URL="${queue_url/localhost:4566/ministack:4566}" \
		trove-backfill
else
	CAPI_KEY_PARAMETER=$LOCAL_CAPI_KEY_PARAMETER BACKFILL_EMBEDDER_QUEUE_URL=$queue_url \
		node tasks/trove-backfill/src/index.ts
fi

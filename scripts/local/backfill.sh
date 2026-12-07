#!/usr/bin/env bash
# Runs the backfill with node against the LOCAL stack in MiniStack: it reads the CAPI key from MiniStack's SSM and
# sends to the backfill queue, which the embedder Lambda in MiniStack consumes.
#
#   scripts/local/backfill.sh
#
# Set BACKFILL_INPUT to the run's JSON input, e.g. a date range (see tasks/trove-backfill/README.md).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
source "$ROOT/scripts/local/env.sh"

queue_url=$(local_queue_url EmbedderBackfillQueue)
cd "$ROOT"

CAPI_KEY_PARAMETER=$LOCAL_CAPI_KEY_PARAMETER BACKFILL_EMBEDDER_QUEUE_URL=$queue_url \
	node tasks/trove-backfill/src/index.ts

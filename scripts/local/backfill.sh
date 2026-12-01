#!/usr/bin/env bash
# Runs the backfill directly with node, against the LOCAL stack in MiniStack: it reads the CAPI key from MiniStack's
# SSM and sends to the backfill queue, which the embedder Lambda in MiniStack consumes.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
source "$ROOT/scripts/local/env.sh"

export STAGE=LOCAL
export CAPI_KEY_PARAMETER=$LOCAL_CAPI_KEY_PARAMETER
BACKFILL_EMBEDDER_QUEUE_URL=$(local_queue_url EmbedderBackfillQueue)
export BACKFILL_EMBEDDER_QUEUE_URL

cd "$ROOT"
npm start -w trove-backfill

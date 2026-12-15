#!/usr/bin/env bash

# Uploads a demo snapshot (written by `npm run snapshot:map -w demo`) to the stage's demo snapshots bucket, where the
# API serves it at /snapshots/<name>. Needs Janus credentials for the capi account that can write to the bucket.
#
# Usage: ./scripts/upload-demo-snapshot.sh [STAGE] [FILE]

set -euo pipefail

stage="${1:-CODE}"
file="${2:-$(dirname "$0")/../api/snapshots/map.json}"

bucket="$(AWS_PAGER="" aws ssm get-parameter \
	--region eu-west-1 \
	--profile capi \
	--name "/${stage}/content-api/trove/demo-snapshots-bucket" \
	--query 'Parameter.Value' \
	--output text)"

aws s3 cp "${file}" "s3://${bucket}/$(basename "${file}")" \
	--region eu-west-1 \
	--profile capi \
	--content-type application/json

echo "Uploaded ${file} to s3://${bucket}, served at /snapshots/$(basename "${file}") in ${stage}."

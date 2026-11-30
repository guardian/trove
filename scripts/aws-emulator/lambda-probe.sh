#!/usr/bin/env bash
# Deploys lambda-probe.mjs to the emulator, invokes it and prints what the
# emulated runtime can see: Node version, missing APIs, filesystem, built-in
# AWS SDK and network reachability.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/env.sh"

NAME=trove-emulator-probe-$(date +%s)
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

aws iam create-role --role-name "$NAME" \
	--assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' \
	>/dev/null

cp "$DIR/lambda-probe.mjs" "$TMP/index.mjs"
(cd "$TMP" && zip -q probe.zip index.mjs)

aws lambda create-function --function-name "$NAME" \
	--runtime nodejs24.x --handler index.handler --timeout 30 \
	--role "arn:aws:iam::000000000000:role/$NAME" \
	--zip-file "fileb://$TMP/probe.zip" >/dev/null
aws lambda wait function-active-v2 --function-name "$NAME"

aws lambda invoke --function-name "$NAME" "$TMP/out.json" >/dev/null
jq . "$TMP/out.json"

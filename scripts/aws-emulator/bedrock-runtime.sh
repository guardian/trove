#!/usr/bin/env bash
# Shows that emulated Bedrock Runtime has no models: InvokeModel fails for a
# base model and for the Marengo EU inference profile the embedder uses.
set -uo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/env.sh"

OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT

for MODEL in amazon.titan-embed-text-v2:0 eu.twelvelabs.marengo-embed-3-0-v1:0; do
	echo "--- InvokeModel $MODEL:"
	aws bedrock-runtime invoke-model --model-id "$MODEL" \
		--content-type application/json --cli-binary-format raw-in-base64-out \
		--body '{"inputText":"hello"}' "$OUT" 2>&1
done

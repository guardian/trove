#!/usr/bin/env bash
# Creates an OpenSearch Serverless collection and shows that:
#   1. its local data-plane endpoint returns 401 until network and data access
#      policies exist (as on AWS), and
#   2. external versioning isn't enforced: an older version overwrites a newer
#      one, which AWS would reject with 409. The embedder relies on this.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/env.sh"

NAME=trove-emulator-aoss
INDEX=articles-v1

aws opensearchserverless create-security-policy --name "$NAME" --type encryption \
	--policy "{\"Rules\":[{\"ResourceType\":\"collection\",\"Resource\":[\"collection/$NAME\"]}],\"AWSOwnedKey\":true}" \
	>/dev/null 2>&1 || true
aws opensearchserverless create-collection --name "$NAME" --type VECTORSEARCH >/dev/null 2>&1 || true

for _ in $(seq 1 30); do
	ENDPOINT=$(aws opensearchserverless batch-get-collection --names "$NAME" \
		--query 'collectionDetails[?status==`ACTIVE`].collectionEndpoint' --output text)
	[ -n "$ENDPOINT" ] && break
	sleep 1
done
echo "Collection endpoint: $ENDPOINT"

aoss() {
	local method=$1 path=$2
	shift 2
	curl -sS --cacert "$AWS_CA_BUNDLE" -X "$method" "$ENDPOINT$path" \
		--aws-sigv4 "aws:amz:$AWS_REGION:aoss" \
		--user "$(aws configure get aws_access_key_id):$(aws configure get aws_secret_access_key)" \
		-H 'Content-Type: application/json' "$@"
	echo
}

echo "--- Before network and data access policies (expect 401):"
aoss GET / -o /dev/null -w '%{http_code}'

aws opensearchserverless create-security-policy --name "$NAME" --type network \
	--policy "[{\"Rules\":[{\"ResourceType\":\"collection\",\"Resource\":[\"collection/$NAME\"]}],\"AllowFromPublic\":true}]" \
	>/dev/null 2>&1 || true
aws opensearchserverless create-access-policy --name "$NAME" --type data \
	--policy "[{\"Rules\":[{\"ResourceType\":\"index\",\"Resource\":[\"index/$NAME/*\"],\"Permission\":[\"aoss:*\"]}],\"Principal\":[\"arn:aws:iam::000000000000:root\"]}]" \
	>/dev/null 2>&1 || true

echo "--- After policies:"
aoss GET / -o /dev/null -w '%{http_code}'

aoss DELETE "/$INDEX" -o /dev/null
aoss PUT "/$INDEX" -o /dev/null

echo "--- Write version 5:"
aoss PUT "/$INDEX/_doc/a?version=5&version_type=external" -d '{"title":"v5"}'
echo "--- Write version 3 (AWS would return 409 version_conflict_engine_exception):"
aoss PUT "/$INDEX/_doc/a?version=3&version_type=external" -d '{"title":"v3"}'
echo "--- Stored document:"
aoss GET "/$INDEX/_doc/a"

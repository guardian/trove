#!/usr/bin/env bash
# Shows that an OpenSearch Serverless collection on the emulator is a partial
# reimplementation, not real OpenSearch: it supports some query types and
# request keys, rejects others, and ignores analyzers and vector dimensions.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/env.sh"

NAME=trove-emulator-surface

aws opensearchserverless create-security-policy --name "$NAME" --type encryption \
	--policy "{\"Rules\":[{\"ResourceType\":\"collection\",\"Resource\":[\"collection/$NAME\"]}],\"AWSOwnedKey\":true}" \
	>/dev/null 2>&1 || true
aws opensearchserverless create-security-policy --name "$NAME" --type network \
	--policy "[{\"Rules\":[{\"ResourceType\":\"collection\",\"Resource\":[\"collection/$NAME\"]}],\"AllowFromPublic\":true}]" \
	>/dev/null 2>&1 || true
aws opensearchserverless create-access-policy --name "$NAME" --type data \
	--policy "[{\"Rules\":[{\"ResourceType\":\"index\",\"Resource\":[\"index/$NAME/*\"],\"Permission\":[\"aoss:*\"]}],\"Principal\":[\"arn:aws:iam::000000000000:root\"]}]" \
	>/dev/null 2>&1 || true
aws opensearchserverless create-collection --name "$NAME" --type VECTORSEARCH >/dev/null 2>&1 || true

for _ in $(seq 1 30); do
	ENDPOINT=$(aws opensearchserverless batch-get-collection --names "$NAME" \
		--query 'collectionDetails[?status==`ACTIVE`].collectionEndpoint' --output text)
	[ -n "$ENDPOINT" ] && break
	sleep 1
done

aoss() {
	local method=$1 path=$2
	shift 2
	curl -sS --cacert "$AWS_CA_BUNDLE" -X "$method" "$ENDPOINT$path" \
		--aws-sigv4 "aws:amz:$AWS_REGION:aoss" \
		--user "$(aws configure get aws_access_key_id):$(aws configure get aws_secret_access_key)" \
		-H 'Content-Type: application/json' "$@"
}

# Prints matching ids and scores, or the error.
search() {
	printf '%-34s ' "$1"
	aoss POST /t/_search -d "$2" |
		jq -c 'if .error then (.error.reason // .error)[0:110] else [.hits.hits[] | {(._id): ._score}] end'
}

echo "--- GET / (no separate process: aws-emulator itself serves this port):"
aoss GET / | jq -c '{version, tagline}'

aoss DELETE /t >/dev/null
aoss PUT /t -d '{
	"settings": { "index": { "knn": true } },
	"mappings": { "properties": {
		"title": { "type": "text", "analyzer": "english" },
		"tag": { "type": "keyword" },
		"n": { "type": "integer" },
		"v": { "type": "knn_vector", "dimension": 3, "space_type": "cosinesimil" }
	} }
}' >/dev/null
aoss POST '/_bulk?refresh=true' --data-binary @- >/dev/null <<'EOF'
{"index":{"_index":"t","_id":"same"}}
{"title":"Running dogs","tag":"x","n":5,"v":[10,0,0]}
{"index":{"_index":"t","_id":"close"}}
{"title":"A cat sat","tag":"y","n":10,"v":[1,0.2,0]}
{"index":{"_index":"t","_id":"orthogonal"}}
{"title":"Birds fly","tag":"x","n":1,"v":[0,1,0]}
{"index":{"_index":"t","_id":"opposite"}}
{"title":"Fish swim","tag":"x","n":2,"v":[-1,0,0]}
EOF

echo "--- Supported queries:"
search 'match' '{"query":{"match":{"title":"cat"}}}'
search 'match_phrase' '{"query":{"match_phrase":{"title":"cat sat"}}}'
search 'term' '{"query":{"term":{"tag":"y"}}}'
search 'bool' '{"query":{"bool":{"must":[{"match_all":{}}],"filter":[{"term":{"tag":"y"}}]}}}'
search 'knn (cosine ranking is correct)' '{"size":4,"query":{"knn":{"v":{"vector":[1,0,0],"k":4}}}}'

echo "--- Analyzer ignored ('english' should stem 'dog' to match 'dogs'):"
search 'match dog' '{"query":{"match":{"title":"dog"}}}'

echo "--- Rejected query types:"
for QUERY in \
	'{"range":{"n":{"gte":6}}}' \
	'{"prefix":{"tag":"x"}}' \
	'{"multi_match":{"query":"cat","fields":["title"]}}' \
	'{"query_string":{"query":"cat"}}' \
	'{"function_score":{"query":{"match_all":{}}}}'; do
	search "$(jq -r 'keys[0]' <<<"$QUERY")" "{\"query\":$QUERY}"
done

echo "--- Rejected request keys (only query, size and from are evaluated):"
search 'aggs' '{"aggs":{"t":{"terms":{"field":"tag"}}}}'
search 'sort' '{"query":{"match_all":{}},"sort":[{"n":"desc"}]}'
search '_source' '{"_source":["tag"],"query":{"match_all":{}}}'
search 'knn filter' '{"query":{"knn":{"v":{"vector":[1,0,0],"k":4,"filter":{"term":{"tag":"y"}}}}}}'

echo "--- Missing APIs:"
for ENDPOINT_PATH in /_cat/indices /_cluster/health; do
	printf '%-34s ' "GET $ENDPOINT_PATH"
	aoss GET "$ENDPOINT_PATH"
	echo
done
printf '%-34s ' 'POST /t/_update/same'
aoss POST /t/_update/same -d '{"doc":{"n":6}}'
echo

echo "--- Vector with the wrong dimension (real OpenSearch rejects it):"
aoss PUT /t/_doc/bad -d '{"v":[1,0]}' | jq -c '{result}'

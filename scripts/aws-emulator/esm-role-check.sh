#!/usr/bin/env bash
# Shows that CreateEventSourceMapping checks the execution role's policy (even
# though the emulator doesn't generally evaluate IAM), then that an SQS event
# source mapping delivers a message to the function.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/env.sh"

# Unique names per run: deleted functions leave their mappings behind (as on AWS).
NAME=trove-emulator-esm-$(date +%s)
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

QUEUE_URL=$(aws sqs create-queue --queue-name "$NAME" --query QueueUrl --output text)
QUEUE_ARN=$(aws sqs get-queue-attributes --queue-url "$QUEUE_URL" \
	--attribute-names QueueArn --query Attributes.QueueArn --output text)

aws iam create-role --role-name "$NAME" \
	--assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' \
	>/dev/null

echo 'export const handler = async (event) => console.log("RECEIVED", event.Records.map((r) => r.body));' >"$TMP/index.mjs"
(cd "$TMP" && zip -q fn.zip index.mjs)
aws lambda create-function --function-name "$NAME" \
	--runtime nodejs24.x --handler index.handler \
	--role "arn:aws:iam::000000000000:role/$NAME" \
	--zip-file "fileb://$TMP/fn.zip" >/dev/null
aws lambda wait function-active-v2 --function-name "$NAME"

echo "--- Mapping without SQS permissions (expect InvalidParameterValueException):"
aws lambda create-event-source-mapping --function-name "$NAME" \
	--event-source-arn "$QUEUE_ARN" 2>&1 >/dev/null || true

# Without the logs permissions the function still runs, but nothing is written
# to CloudWatch Logs (as on AWS).
aws iam put-role-policy --role-name "$NAME" --policy-name sqs \
	--policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["sqs:ReceiveMessage","sqs:DeleteMessage","sqs:GetQueueAttributes","logs:CreateLogGroup","logs:CreateLogStream","logs:PutLogEvents"],"Resource":"*"}]}'

echo "--- Mapping with SQS permissions:"
aws lambda create-event-source-mapping --function-name "$NAME" \
	--event-source-arn "$QUEUE_ARN" --query State --output text

aws sqs send-message --queue-url "$QUEUE_URL" --message-body "hello from SQS" >/dev/null

echo "--- Waiting for the function to log the message:"
for _ in $(seq 1 30); do
	if aws logs filter-log-events --log-group-name "/aws/lambda/$NAME" \
		--filter-pattern RECEIVED --query 'events[].message' --output text 2>/dev/null |
		grep RECEIVED; then
		exit 0
	fi
	sleep 1
done
echo "Message not delivered within 30s" >&2
exit 1

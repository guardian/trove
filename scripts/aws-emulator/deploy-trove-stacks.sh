#!/usr/bin/env bash
# Deploys Trove's real CloudFormation templates (synthesised by GuCDK) to the
# emulator, mimicking Riff-Raff: account-level SSM parameters, a VPC, the
# artifact bucket with Lambda zips and the CAPI Crier stream are created first.
# Then shows what works (Lambdas, queues, event source mappings) and what
# doesn't (CollectionGroup, the backfill Step Function / ECS task).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"
source "$DIR/env.sh"

STAGE=CODE
BUCKET=trove-dist
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

echo "--- Synthesising templates"
(cd "$ROOT/cdk" && IMAGE_DIGEST="sha256:$(printf '0%.0s' {1..64})" \
	npx cdk synth --path-metadata false --version-reporting false -q -o "$OUT" >/dev/null 2>&1)

echo "--- Creating what Guardian accounts already have"
VPC=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 --query Vpc.VpcId --output text)
SUBNETS=""
# The backfill state machine selects three private subnets.
INDEX=0
for AZ in a b c; do
	INDEX=$((INDEX + 1))
	SUBNET=$(aws ec2 create-subnet --vpc-id "$VPC" --cidr-block "10.0.$INDEX.0/24" \
		--availability-zone "eu-west-1$AZ" --query Subnet.SubnetId --output text)
	SUBNETS="${SUBNETS:+$SUBNETS,}$SUBNET"
done
put() { aws ssm put-parameter --name "$1" --type "$2" --value "$3" --overwrite >/dev/null; }
put /account/vpc/primary/id String "$VPC"
put /account/vpc/primary/subnets/private StringList "$SUBNETS"
put /account/services/artifact.bucket String "$BUCKET"
put /organisation/accounts/artifacts String 000000000000
put "/$STAGE/content-api-trove/trove/capi-key" SecureString dummy
aws kinesis create-stream --stream-name "content-api-firehose-v2-$STAGE" --shard-count 1 2>/dev/null || true

echo "--- Uploading placeholder Lambda zips (as Riff-Raff's uploadLambda would)"
aws s3 mb "s3://$BUCKET" >/dev/null 2>&1 || true
echo 'export const handler = async () => "placeholder";' >"$OUT/index.mjs"
(cd "$OUT" && zip -q fn.zip index.mjs)
for APP in trove-listener trove-embedder; do
	aws s3 cp "$OUT/fn.zip" "s3://$BUCKET/content-api-trove/$STAGE/$APP/$APP.zip" --quiet
done

deploy() {
	aws cloudformation deploy --stack-name "$1" --template-file "$2" \
		--capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM --no-fail-on-empty-changeset
}

echo "--- Deploying TroveOpenSearch as synthesised (expect: unrecognised CollectionGroup)"
deploy "TroveOpenSearch-euwest-1-$STAGE" "$OUT/TroveOpenSearch-euwest-1-$STAGE.template.json" 2>&1 |
	grep -o 'Unrecognized resource types.*' || true

echo "--- Deploying TroveOpenSearch without the CollectionGroup"
jq 'del(.Resources.CollectionGroup)
	| del(.Resources.Collection.Properties.CollectionGroupName)
	| .Resources.Collection.DependsOn -= ["CollectionGroup"]' \
	"$OUT/TroveOpenSearch-euwest-1-$STAGE.template.json" >"$OUT/open-search.json"
deploy "TroveOpenSearch-euwest-1-$STAGE" "$OUT/open-search.json" | tail -1

echo "--- Deploying Trove unmodified"
deploy "Trove-euwest-1-$STAGE" "$OUT/Trove-euwest-1-$STAGE.template.json" | tail -1

echo "--- Deployed Lambdas and their emulator-local config:"
for FN in "trove-listener-$STAGE" "trove-embedder-$STAGE"; do
	aws lambda get-function-configuration --function-name "$FN" \
		--query '[FunctionName, State, Environment.Variables.LIVE_EMBEDDER_QUEUE_URL || Environment.Variables.OPENSEARCH_ENDPOINT]' \
		--output text
done
echo "--- Event source mappings:"
aws lambda list-event-source-mappings --query 'EventSourceMappings[].[State, EventSourceArn]' --output text

echo "--- Running the backfill state machine (expect: ecs:runTask.sync unsupported)"
SM=$(aws stepfunctions list-state-machines \
	--query "stateMachines[?name=='trove-backfill-$STAGE'].stateMachineArn" --output text)
EXECUTION=$(aws stepfunctions start-execution --state-machine-arn "$SM" --query executionArn --output text)
for _ in $(seq 1 20); do
	STATUS=$(aws stepfunctions describe-execution --execution-arn "$EXECUTION" --query status --output text)
	[ "$STATUS" != RUNNING ] && break
	sleep 1
done
aws stepfunctions describe-execution --execution-arn "$EXECUTION" --query '[status, cause]' --output text

echo "--- Running the backfill ECS task directly (expect: image pull fails)"
CLUSTER=$(aws ecs list-clusters --query "clusterArns[?contains(@, 'trove-backfill-cluster-$STAGE')] | [0]" --output text)
TASK=$(aws ecs run-task --cluster "$CLUSTER" --launch-type FARGATE \
	--task-definition "content-api-trove-$STAGE-trove-backfill" \
	--network-configuration "awsvpcConfiguration={subnets=[${SUBNETS%%,*}]}" \
	--query 'tasks[0].taskArn' --output text)
for _ in $(seq 1 30); do
	STATUS=$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].lastStatus' --output text)
	[ "$STATUS" = STOPPED ] && break
	sleep 2
done
aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" \
	--query 'tasks[0].[lastStatus, stoppedReason]' --output text

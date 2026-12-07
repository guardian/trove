#!/usr/bin/env bash
# Deploys the Trove stack into MiniStack, as the LOCAL stage, with the current Lambda code. Safe to re-run.
#
# The CloudFormation template is the real one synthesised by CDK (see cdk/bin/local.ts), so this first creates what
# the Guardian account and the TroveOpenSearch stack provide on AWS: SSM parameters, the artifact bucket and the CAPI
# Kinesis stream.
#
#   ./scripts/local/deploy.sh
#   CAPI_KEY=<key> ./scripts/local/deploy.sh   # use your own CAPI key for this deploy
#
# Each deploy copies the shared local CAPI key from SSM on AWS (the same parameter name) into MiniStack, using the capi
# profile, unless CAPI_KEY is set.

set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/local/env.sh

wait_for_ministack

put_parameter() {
	aws ssm put-parameter --overwrite --name "$1" --value "$2" --type "${3:-String}" >/dev/null
}

echo "Creating the account resources the stack expects..."
bucket=trove-local-dist
aws s3api head-bucket --bucket "$bucket" >/dev/null 2>&1 ||
	aws s3api create-bucket --bucket "$bucket" --create-bucket-configuration LocationConstraint="$AWS_REGION" >/dev/null
put_parameter /account/services/artifact.bucket "$bucket"
put_parameter /organisation/accounts/artifacts 000000000000

vpc=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
subnets=$(aws ec2 describe-subnets --filters "Name=vpc-id,Values=$vpc" --query 'join(`,`, Subnets[].SubnetId)' --output text)
put_parameter /account/vpc/primary/id "$vpc"
put_parameter /account/vpc/primary/subnets/private "$subnets" StringList

# Published by TroveOpenSearch on AWS. Locally, the Lambdas reach docker-compose OpenSearch on the trove network.
put_parameter /LOCAL/content-api/trove/opensearch/endpoint http://opensearch:9200
put_parameter /LOCAL/content-api/trove/opensearch/collection-arn \
	"arn:aws:aoss:$AWS_REGION:000000000000:collection/trove-local"

if [[ -n "${CAPI_KEY:-}" ]]; then
	put_parameter "$LOCAL_CAPI_KEY_PARAMETER" "$CAPI_KEY" SecureString
elif shared_capi_key=$(env -u AWS_ENDPOINT_URL -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY AWS_PROFILE=capi \
	aws ssm get-parameter --with-decryption --name "$LOCAL_CAPI_KEY_PARAMETER" --query Parameter.Value --output text); then
	put_parameter "$LOCAL_CAPI_KEY_PARAMETER" "$shared_capi_key" SecureString
	echo "Copied the shared local CAPI key from SSM on AWS"
elif aws ssm get-parameter --name "$LOCAL_CAPI_KEY_PARAMETER" >/dev/null 2>&1; then
	echo "WARNING: couldn't read the shared CAPI key from SSM on AWS, so keeping the one already in MiniStack."
else
	# The listener reads the key for every batch, so a placeholder lets deletes through
	put_parameter "$LOCAL_CAPI_KEY_PARAMETER" unset SecureString
	echo "WARNING: couldn't read the shared CAPI key from SSM on AWS, so the listener and backfill can't fetch content from CAPI. Get capi Janus credentials and re-run, or re-run with CAPI_KEY=<key>."
fi

# Owned by CAPI on AWS
if ! aws kinesis describe-stream-summary --stream-name "$LOCAL_KINESIS_STREAM" >/dev/null 2>&1; then
	aws kinesis create-stream --stream-name "$LOCAL_KINESIS_STREAM" --shard-count 1
	aws kinesis wait stream-exists --stream-name "$LOCAL_KINESIS_STREAM"
fi

echo "Packaging and uploading the Lambdas..."
# Workspace directories, each packaging dist/<app>.zip where <app> is its package name
lambda_dirs=(lambdas/trove-listener lambdas/trove-embedder api)
apps=()
for dir in "${lambda_dirs[@]}"; do
	app=$(node -p "require('./$dir/package.json').name")
	apps+=("$app")
	npm run package -w "$app" --silent >/dev/null
	aws s3 cp --quiet "$dir/dist/$app.zip" "s3://$bucket/content-api-trove/LOCAL/$app/$app.zip"
done

echo "Synthesising and deploying $LOCAL_STACK_NAME..."
outdir=$(mktemp -d)
trap 'rm -rf "$outdir"' EXIT
template=$(cd cdk && node bin/local.ts "$outdir")
# Templates over 51,200 bytes have to be uploaded to S3 first, as on AWS
aws cloudformation deploy --stack-name "$LOCAL_STACK_NAME" --template-file "$template" \
	--s3-bucket "$bucket" --s3-prefix content-api-trove/LOCAL/cloudformation \
	--capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM --no-fail-on-empty-changeset

# CloudFormation doesn't notice new code under the same S3 key, the same as on AWS where Riff-Raff updates it
for app in "${apps[@]}"; do
	aws lambda update-function-code --function-name "$app-LOCAL" \
		--s3-bucket "$bucket" --s3-key "content-api-trove/LOCAL/$app/$app.zip" >/dev/null
done

echo "Deployed $LOCAL_STACK_NAME to MiniStack"

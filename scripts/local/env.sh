# Sourced by the scripts in this directory: points the AWS CLI and SDKs at MiniStack instead of AWS.
export AWS_ENDPOINT_URL=http://localhost:4566
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
export AWS_REGION=eu-west-1
export AWS_DEFAULT_REGION=eu-west-1
unset AWS_PROFILE AWS_SESSION_TOKEN

export LOCAL_STACK_NAME=Trove-LOCAL
export LOCAL_CAPI_KEY_PARAMETER=/LOCAL/content-api-trove/trove/capi-key
export LOCAL_KINESIS_STREAM=content-api-firehose-v2-LOCAL

wait_for_ministack() {
	echo "Waiting for MiniStack..."
	local attempts=0
	until curl -sf http://localhost:4566/_ministack/health >/dev/null; do
		if ((++attempts >= 60)); then
			echo "MiniStack isn't running. Start it with: docker compose start" >&2
			return 1
		fi
		sleep 1
	done
}

# Prints the URL of the queue with the given logical id prefix in the LOCAL stack, e.g. EmbedderBackfillQueue,
# reachable from this machine rather than from the Docker network
local_queue_url() {
	local physical_id
	physical_id=$(aws cloudformation describe-stack-resources --stack-name "$LOCAL_STACK_NAME" \
		--query "StackResources[?ResourceType=='AWS::SQS::Queue' && starts_with(LogicalResourceId, '$1')].PhysicalResourceId | [0]" \
		--output text)
	if [[ -z "$physical_id" || "$physical_id" == "None" ]]; then
		echo "No $1 queue in $LOCAL_STACK_NAME, run scripts/local/deploy.sh first" >&2
		return 1
	fi
	echo "${physical_id/\/\/ministack:4566\////localhost:4566/}"
}

# Source this to point the AWS CLI, curl and Node at a running `aws-emulator`.
#   source scripts/aws-emulator/env.sh

EMULATOR_DIR="$HOME/.aws/emulator/${EMULATOR_PORT:-9297}"

export AWS_ENDPOINT_URL="https://127.0.0.1:${EMULATOR_PORT:-9297}"
export AWS_SHARED_CREDENTIALS_FILE="$EMULATOR_DIR/emulator_credentials"
export AWS_CONFIG_FILE="$EMULATOR_DIR/config"
export AWS_CA_BUNDLE="$EMULATOR_DIR/ca.pem"
export NODE_EXTRA_CA_CERTS="$EMULATOR_DIR/ca.pem"
export AWS_EC2_METADATA_DISABLED=true
export AWS_DISABLE_HOST_PREFIX_INJECTION=true
export AWS_REGION=eu-west-1
export AWS_DEFAULT_REGION=eu-west-1
export AWS_PAGER=""
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE

if [ ! -f "$AWS_SHARED_CREDENTIALS_FILE" ]; then
	echo "No emulator credentials in $EMULATOR_DIR. Is 'aws-emulator' running?" >&2
	return 1 2>/dev/null || exit 1
fi

#!/usr/bin/env bash

set -euo pipefail

stage="${1:-CODE}"
secret_name="/${stage}/content-api-trove/trove/api-dev-key"

AWS_PAGER="" aws secretsmanager get-secret-value \
	--secret-id "${secret_name}" \
	--query 'SecretString' \
	--output text

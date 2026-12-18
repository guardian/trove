#!/usr/bin/env bash

# Fetches the Trove developer API key from Secrets Manager and stores it in the
# macOS Keychain, for use by trove-curl.sh.

set -euo pipefail

stage="${1:-CODE}"
service="trove-api-key-${stage}"
secret_name="/${stage}/content-api-trove/trove/api-dev-key"

key="$(AWS_PAGER="" aws secretsmanager get-secret-value \
	--region eu-west-1 \
	--profile capi \
	--secret-id "${secret_name}" \
	--query 'SecretString' \
	--output text)"

# The key is embedded in a quoted `security` command below, so restrict it to
# characters that can't break out of the quoting.
if [[ ! "${key}" =~ ^[A-Za-z0-9_-]+$ ]]; then
	echo "Unexpected characters in API key for ${stage}; refusing to store it." >&2
	exit 1
fi

# Pass the command via `security -i` on stdin so the key never appears in argv.
printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' \
	"${USER}" "${service}" "${key}" | security -i >/dev/null

echo "Stored API key for ${stage} in Keychain as '${service}'."

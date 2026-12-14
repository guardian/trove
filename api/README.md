# api

## Calling the API locally

Requests need a developer API key in the `x-api-key` header. Two scripts in [`scripts/`](../scripts) handle this (macOS only):

1. `./scripts/store-api-key.sh [STAGE]` fetches the key from Secrets Manager using the `capi` AWS profile (use the [Trove developer policy](https://janus.gutools.co.uk/credentials?permissionId=capi-iam-content-api-trove-CODE-trove-TroveLocalRunPolicy8155A46D-iZNKIScgSffe&tzOffset=0)) and stores it in your Keychain. `STAGE` defaults to `CODE`.
2. `TROVE_STAGE=CODE ./scripts/trove-curl.sh [curl args...] <url>` runs `curl` with the key from your Keychain.

## Running the API locally against a deployed collection

`npm run dev` queries the local docker-compose OpenSearch. To query a deployed collection instead, for example PROD, use
developer Janus credentials for the `capi` profile and set `OPENSEARCH_ENDPOINT`. The local server doesn't check the API
key, API Gateway does.

```sh
OPENSEARCH_ENDPOINT=$(aws ssm get-parameter --profile capi --region eu-west-1 \
  --name /PROD/content-api/trove/opensearch/endpoint --query Parameter.Value --output text) npm run dev
```

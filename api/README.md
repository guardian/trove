# api

## Calling the API locally

Requests need a developer API key in the `x-api-key` header. Two scripts in [`scripts/`](../scripts) handle this (macOS only):

1. `./scripts/store-api-key.sh [STAGE]` fetches the key from Secrets Manager using the `capi` AWS profile (use the [Trove developer policy](https://janus.gutools.co.uk/credentials?permissionId=capi-iam-content-api-trove-CODE-trove-TroveLocalRunPolicy8155A46D-iZNKIScgSffe&tzOffset=0)) and stores it in your Keychain. `STAGE` defaults to `CODE`.
2. `TROVE_STAGE=CODE ./scripts/trove-curl.sh [curl args...] <url>` runs `curl` with the key from your Keychain.

## WAF

In CODE and PROD the API sits behind the CAPI account's primary WAF, defined in [guardian/waf](https://github.com/guardian/waf).
It finds the API through the `/infosec/waf/services/<stage>/trove-api-api-gateway-arn` SSM parameter, which the Trove
stack publishes. Blocked requests get a 403 from the WAF before reaching API Gateway, so check the WAF's CloudWatch metrics
if legitimate requests are rejected.

## Demo UI (temporary)

A proof-of-concept page for trying the endpoints is served at `/demo/`, for example
`https://trove.code.dev-guardianapis.com/demo/`. The page doesn't need an API key, but its searches do: paste the key into
the field, or pass it in the URL as `/demo/?apiKey=…`. Locally, run `npm run dev` and open `http://localhost:3000/demo/`.
Loading the page also starts waking up OpenSearch, which scales down when idle.

To share the demo, use the temporary demo key rather than the developer key. It has its own usage plan, so it can't use
up the developer quota. Fetch it with:

```sh
aws apigateway get-api-keys --profile capi --region eu-west-1 --name-query trove-api-demo-PROD --include-values \
  --query 'items[0].value' --output text
```

## content.gutools

[content.gutools](https://github.com/guardian/content.gutools) calls Trove from its backend with its own key and usage
plan, `trove-api-content-gutools-STAGE`. To set it up, fetch the key and store it in content.gutools' SSM config:

```sh
aws apigateway get-api-keys --profile capi --region eu-west-1 --name-query trove-api-content-gutools-PROD \
  --include-values --query 'items[0].value' --output text
```

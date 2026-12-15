# api

## Calling the API locally

Requests need a developer API key in the `x-api-key` header. Two scripts in [`scripts/`](../scripts) handle this (macOS only):

1. `./scripts/store-api-key.sh [STAGE]` fetches the key from Secrets Manager using the `capi` AWS profile (use the [Trove developer policy](https://janus.gutools.co.uk/credentials?permissionId=capi-iam-content-api-trove-CODE-trove-TroveLocalRunPolicy8155A46D-iZNKIScgSffe&tzOffset=0)) and stores it in your Keychain. `STAGE` defaults to `CODE`.
2. `TROVE_STAGE=CODE ./scripts/trove-curl.sh [curl args...] <url>` runs `curl` with the key from your Keychain.

## Demo UI (temporary)

A proof-of-concept page for trying the endpoints is served at `/demo/`, for example
`https://trove.code.dev-guardianapis.com/demo/`. The page doesn't need an API key, but its searches do: paste the key into
the field, or pass it in the URL as `/demo/?apiKey=…`. Locally, run `npm run dev` and open `http://localhost:3000/demo/`.
Loading the page also starts waking up OpenSearch, which scales down when idle.

`/demo/map.html` is a static snapshot of the local demo's Map tab: a UMAP layout of the latest 10,000 articles, labelled
with the date it was taken. The page is public, but the snapshot itself is served at `/snapshots/map.json`, which
needs the API key. The API reads it from the stage's demo snapshots bucket (named in SSM at
`/<STAGE>/content-api/trove/demo-snapshots-bucket`), or locally from `api/snapshots/`. Its searches use the live API,
restricted to the snapshot's dates, and only articles in the snapshot can be placed on the map. To take and upload a new
snapshot, see [the demo's README](../demo/README.md#map-snapshot).

To share the demo, use the temporary demo key rather than the developer key. It has its own usage plan, so it can't use
up the developer quota. Fetch it with:

```sh
aws apigateway get-api-keys --profile capi --region eu-west-1 --name-query trove-api-demo-PROD --include-values \
  --query 'items[0].value' --output text
```

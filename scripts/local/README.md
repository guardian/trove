# Local AWS with MiniStack

The [MiniStack AWS emulator](https://github.com/ministackorg/ministack) is free and open source. It runs in
docker-compose next to OpenSearch, so we can run Trove end to end on your machine, as close to AWS as possible. The
only thing that calls real AWS is the embedder's Bedrock request.

```mermaid
flowchart LR
    put[put-event.sh] --> kinesis[Kinesis<br>content-api-firehose-v2-LOCAL]
    kinesis --> listener[trove-listener-LOCAL]
    listener -. CAPI key .-> ssm[SSM]
    listener --> live[Live queue]
    backfill[backfill.sh] --> queue[Backfill queue]
    live --> embedder[trove-embedder-LOCAL]
    queue --> embedder
    embedder --> bedrock[Bedrock on AWS]
    embedder --> opensearch[OpenSearch container]
```

- The Lambdas run in the real AWS Node runtime images, triggered by real event source mappings.
- `deploy.sh` deploys the same CloudFormation template CDK synthesises for AWS (from [cdk/bin/local.ts](../../cdk/bin/local.ts)),
  as the `LOCAL` stage. MiniStack can't create the OpenSearch Serverless access policy, the ECS capacity provider
  association or the API's Guardian DNS record, so they're removed from the template.
- The embedder sets `BEDROCK_AWS_PROFILE=capi`, so its Bedrock client ignores MiniStack and uses the Janus
  credentials in your `~/.aws`, which are mounted into the Lambda containers. Everything else uses MiniStack.

## Prerequisites

- Janus credentials for the `capi` profile in `~/.aws`, for Bedrock and the shared CAPI key. **Get them from the
  "Run Trove locally" scoped dev policy, NOT the general developer credentials.** They're mounted into the Lambda
  containers, and the scoped policy only allows what running Trove locally needs. Lambda containers stay warm for 5
  minutes and keep their credentials, so after refreshing them, wait or run `docker compose restart ministack`.
- A CAPI key, for the listener to fetch updated content and for the backfill. Each `deploy.sh` copies the shared local key
  from SSM on AWS (`/LOCAL/content-api-trove/trove/capi-key`) with the `capi` profile. Pass `CAPI_KEY=<key>` to use your
  own for that deploy. Deletes work without one.

## The local stack's lifecycle

The local stack is everything in [docker-compose.yml](../../docker-compose.yml): OpenSearch and MiniStack, with the
Trove stack deployed into MiniStack. Both keep their state in Docker volumes, `trove_opensearch-data` and
`trove_ministack-state`, so they survive and are deleted by the same commands.

| Command                                        | OpenSearch data and MiniStack state |
| ---------------------------------------------- | ----------------------------------- |
| `docker compose stop` / `start` / `restart`    | Kept                                |
| `docker compose down` then `up -d`             | Kept                                |
| `docker compose down -v` (deletes the volumes) | Deleted                             |

Docker's storage in the devcontainer is on its own volume, so the volumes should also survive restarting the
devcontainer. Run `docker compose stop` first, so MiniStack has time to save (see below).

### First-time setup

```sh
./scripts/setup.sh
```

This starts the containers, creates and seeds the OpenSearch indices and runs `./scripts/local/deploy.sh`, which
creates the account resources the Trove stack expects (SSM parameters, including the CAPI key, the artifact bucket and
the CAPI Kinesis stream) and deploys it. If it can't read the shared CAPI key, it keeps the key already in MiniStack,
or uses a placeholder; re-run `deploy.sh` with `capi` credentials or `CAPI_KEY=<key>` to set it. Every step is safe
to re-run.

### Changing the code

After changing the Lambdas or the CDK stack, redeploy. This also copies the shared CAPI key again, replacing one you
passed with `CAPI_KEY` unless you pass it again.

```sh
./scripts/local/deploy.sh
```

### Stopping and restarting

```sh
docker compose stop      # or down
docker compose start     # or up -d
```

Everything is as you left it: no setup or deploy is needed. MiniStack saves its state when it shuts down cleanly and
restores it when it starts, so anything since it last started is lost if it's killed rather than stopped (e.g.
`docker compose kill`). If the stack looks broken after that, re-run `./scripts/local/deploy.sh`.

### Deleting and recreating

To start again from nothing, delete the containers and volumes, then run the first-time setup again:

```sh
docker compose down -v
./scripts/setup.sh
```

## Use it

```sh
# Put a Crier event on the Kinesis stream, for the listener to process
./scripts/local/put-event.sh update world/2026/oct/30/example
./scripts/local/put-event.sh delete world/2026/oct/30/example

# Run the backfill with node, sending to the backfill queue.
# Without a date range in BACKFILL_INPUT it goes through all of CAPI (see the backfill README).
BACKFILL_INPUT='{"newestPublished":"2026-11-01","oldestPublished":"2026-11-01"}' ./scripts/local/backfill.sh

# Follow the Lambda logs
docker compose logs -f ministack

# Lambda logs are JSON, as on AWS. To read just the messages:
docker compose logs -f --no-log-prefix ministack | jq -rR 'fromjson? | "\(.level) \(.message)"'
```

To use the AWS CLI against MiniStack, `source scripts/local/env.sh`. For example, to look at the dead letter queues:

```sh
source scripts/local/env.sh
aws sqs receive-message --queue-url "$(local_queue_url EmbedderLiveDeadLetterQueue)"
```

The API Lambda runs behind MiniStack's API Gateway (`npm run dev -w trove-api` runs it on its own, without AWS):

```sh
api=$(aws apigateway get-rest-apis --query 'items[0].id' --output text)
curl "http://localhost:4566/restapis/$api/prod/_user_request_/healthcheck"
```

## Limitations

- The backfill Step Function and ECS task are deployed but not run: `backfill.sh` runs the backfill with node instead.
- OpenSearch has no access policies, so OpenSearch permissions are only tested on AWS.
- MiniStack doesn't enforce IAM by default, so missing permissions are only found on AWS.

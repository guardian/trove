# Local AWS with MiniStack

[MiniStack](https://github.com/ministackorg/ministack) is a free, open-source emulator of AWS APIs. It runs in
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
  as the `LOCAL` stage. MiniStack can't create the OpenSearch Serverless access policy or the ECS capacity provider
  association, so they're removed from the template.
- The embedder sets `BEDROCK_AWS_PROFILE=capi`, so its Bedrock client ignores MiniStack and uses the Janus
  credentials in your `~/.aws`, which are mounted into the Lambda containers. Everything else uses MiniStack.

## Prerequisites

- `./scripts/setup.sh` has been run, or `docker compose up -d` and `npm run apply-schema -w datastore`.
- Janus credentials for the `capi` profile in `~/.aws`, for Bedrock. Lambda containers stay warm for 5 minutes and
  keep their credentials, so after refreshing them, wait or run `docker compose restart ministack` (then redeploy).
- A CAPI key, for the listener to fetch updated content and for the backfill. Deletes work without one.

## Deploy

```sh
CAPI_KEY=<key> ./scripts/local/deploy.sh
```

Run it again after changing the Lambdas or the CDK stack. `CAPI_KEY` is only needed the first time; without it the key
is a placeholder. MiniStack keeps its state in memory, so redeploy after restarting it.

## Use it

```sh
# Put a Crier event on the Kinesis stream, for the listener to process
./scripts/local/put-event.sh update world/2026/oct/30/example
./scripts/local/put-event.sh delete world/2026/oct/30/example

# Run the backfill directly with node, sending to the backfill queue
./scripts/local/backfill.sh

# Follow the Lambda logs
docker compose logs -f ministack
```

To use the AWS CLI against MiniStack, `source scripts/local/env.sh`. For example, to look at the dead letter queues:

```sh
source scripts/local/env.sh
aws sqs receive-message --queue-url "$(local_queue_url EmbedderLiveDeadLetterQueue)"
```

## Limitations

- The backfill Step Function and ECS task are deployed but not run: the backfill runs directly with node instead.
- OpenSearch has no access policies, so OpenSearch permissions are only tested on AWS.
- MiniStack doesn't enforce IAM by default, so missing permissions are only found on AWS.

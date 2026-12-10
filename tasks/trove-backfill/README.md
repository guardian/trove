# trove-backfill

Runs the historical backfill as a long-running ECS Fargate task.

It pages through CAPI newest first by published date (articles and liveblogs, 200 per page, in thrift; liveblogs are currently skipped). The first
page comes from `/search`. Each later page comes from `/content/{cursor}/next` with the same query, where the cursor is
the ID of the last seen item (see [docs/backfill.md](../../docs/backfill.md) and
[content-api#2812](https://github.com/guardian/content-api/pull/2812)). It stops at the first page that isn't full.
Each page's content that we embed is sent to the backfill queue as `UpdateEmbeddingEvent`s before the next page is
fetched.

After each page it logs the cursor. It isn't persisted yet, so to resume a failed run, pass the last logged cursor
as input (see below).

## Input

A run takes optional JSON input. Every field is optional, so `{}` backfills everything. The backfill works back from
the newest content, so the range runs from `newestPublished` back to `oldestPublished`:

| Field             | Description                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `newestPublished` | Newest published date to backfill (`YYYY-MM-DD`, inclusive). Without it, starts from now.                 |
| `oldestPublished` | Oldest published date to backfill (`YYYY-MM-DD`, inclusive). Without it, goes back to the oldest content. |
| `cursor`          | Optional: a CAPI ID to start after, e.g. the last cursor logged by a failed run.                          |

A cursor only makes sense with the same query it came from, so resume with the **same dates** as the original run.
Other keys are ignored. Invalid input fails the task at startup.

```json
{ "newestPublished": "2026-11-01", "oldestPublished": "2026-11-01" }
```

```json
{
	"newestPublished": "2026-11-01",
	"oldestPublished": "2026-11-01",
	"cursor": "world/2026/nov/01/some-article"
}
```

In AWS, this is the Step Function execution input. CDK passes the whole execution input to the container as the
`BACKFILL_INPUT` environment variable. Locally, set `BACKFILL_INPUT` yourself. If it's unset, the run backfills
everything.

## Environment variables

It needs two environment variables, both set in CDK:

- `CAPI_KEY_PARAMETER`: the name of the SSM parameter holding the CAPI key
- `BACKFILL_EMBEDDER_QUEUE_URL`: the queue to send embedding events to

## Running locally

The backfill only runs locally against the LOCAL stack in the MiniStack AWS emulator, where the embedder Lambda
consumes the backfill queue (see [scripts/local](../../scripts/local/README.md)). On CODE and PROD, run it in AWS
(below).

Without a date range, a run goes through all of CAPI, and the embedder calls Bedrock for every item. Set a small
date range in `BACKFILL_INPUT`, or stop it (Ctrl+C) once you've seen enough pages.

To backfill one day of content, run it with node. The container in Fargate just runs the same TypeScript code with
node, so this behaves pretty much the same:

```sh
BACKFILL_INPUT='{"newestPublished":"2026-11-01","oldestPublished":"2026-11-01"}' ./scripts/local/backfill.sh
```

To debug the image itself, see [running the image](#running-the-image) below.

## Running in AWS

In the AWS console: Step Functions → `trove-backfill-<STAGE>` → Start execution, and enter the [input](#input) JSON
(e.g. a one-day range to test on a small subset). Click into an execution to follow it.

## How does CI/CD work?

1. CI (`backfill-image` job) builds the ARM64 image and pushes it to the central ECR repository
   `guardian/trove/trove-backfill` with [`guardian/actions-ecr`](https://github.com/guardian/actions-ecr).
2. The image digest is passed to `cdk synth` as `IMAGE_DIGEST`, which pins it in the task definition.
3. Riff-Raff's normal `cloud-formation` deployment updates the task definition. There's no separate artifact
   upload step.

To run a backfill, start an execution of the `trove-backfill-<STAGE>` Step Function (created by `GuEcsTask`), with the
[input](#input) as the execution input.

## Appendix: useful Docker commands

The image is built on [Docker Hardened Images](https://docs.docker.com/dhi/), so you need to sign in to their registry
once with a (free) Docker account:

```sh
docker login dhi.io
```

### Running the image

Only for debugging the image: to backfill locally, use `./scripts/local/backfill.sh` (above). Running the image
against MiniStack isn't a supported way to backfill.

Build the image that runs in Fargate, from the repo root. Re-run this after changing the code:

```sh
docker build -f tasks/trove-backfill/Dockerfile -t trove-backfill .
```

Run it on the docker-compose network against the LOCAL stack in MiniStack, which it reaches by its service name rather
than localhost. `--read-only` matches the read-only filesystem in Fargate. Run this as one block:

```sh
(
	source scripts/local/env.sh
	queue_url=$(local_queue_url EmbedderBackfillQueue)
	docker run --rm --read-only --network trove \
		-e AWS_ENDPOINT_URL=http://ministack:4566 \
		-e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_REGION \
		-e BACKFILL_INPUT='{"newestPublished":"2026-11-01","oldestPublished":"2026-11-01"}' \
		-e CAPI_KEY_PARAMETER="$LOCAL_CAPI_KEY_PARAMETER" \
		-e BACKFILL_EMBEDDER_QUEUE_URL="${queue_url/localhost:4566/ministack:4566}" \
		trove-backfill
)
```

### Other commands

```sh
# List images, and remove this one
docker image ls
docker image rm trove-backfill
```

The runtime image has no shell, so `docker run ... sh` and `docker exec ... sh` won't work. To look around, get a shell
in the build stage instead (type `exit` to leave):

```sh
docker build -f tasks/trove-backfill/Dockerfile --target builder -t trove-backfill-builder .
docker run --rm -it trove-backfill-builder sh
```

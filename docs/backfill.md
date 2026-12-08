# Backfill ADR

This document describes how Trove traverses historical CAPI content and runs a backfill.

# Context

The backfill needs to send all historical CAPI content through the embedding pipeline. This is a large, long-running process, so it must be resumable after a failure without starting again from the beginning.

CAPI needs a careful pagination strategy as there can be more than 200 articles with the same exact date, exceeding the maximum number of articles per page. This can lead to infinite loops if implemented naively.

# Decisions

These decisions were made on 12 November 2026.

## Decision: Use CAPI's `/next` endpoint for pagination

Each backfill uses one stable CAPI query. Every request after the first includes the CAPI ID of the last item seen, allowing CAPI to continue from the previous page using its underlying `search_after` behaviour.

The backfill stores its cursor outside the running task. It can therefore resume from the last completed page after a restart rather than re-reading all previously processed content.

**Reasoning**:

- The cursor avoids the problems caused by clusters of more than 200 articles.
- It maps directly to CAPI's pagination support and avoids implementing date ranges in Trove.
- The query remains constant across a run, so the only page state that needs to persist is the last seen CAPI ID.

**Alternative**: Build a list of days to extract, then paginate through each day separately.

BUT - that splits the pagination logic across date and page boundaries. The `/next` endpoint provides a simpler, continuous traversal.

## Decision: Run the backfill as an ECS Fargate task

The backfill task uses an imperative loop to request a page from CAPI, enqueue its content and checkpoint its progress. The task is triggered and monitored through the Guardian CDK `GuEcsTask` construct.

Its progress is stored outside ECS so that a restarted task can continue from the last persisted cursor.

**Reasoning**:

- Fargate has no short execution-time limit, so pagination can run without splitting a single backfill across many invocations.
- The task's local execution is close to its production execution, making development and debugging simpler.
- Fargate gives us practical experience with the container-based infrastructure being adopted within P&E.
- `GuEcsTask` provides a simple way to trigger the task and alarm when it fails.

**Alternative**: Use a Step Function containing one or more Lambdas.

Step Functions provide retries, backoff and state management declaratively, and the expected number of transitions and runtime are within the service limits. A Lambda invocation would need to be safe to retry in full.

BUT - running and debugging the workflow locally would be less representative of production. Fargate offers a simpler execution model while still being a viable way to run the process.

**Alternative**: Run a scheduled Lambda and store progress in DynamoDB.

This could use one row per backfill to hold the last seen CAPI ID, with each invocation processing the next page.

BUT - it would require Trove to implement scheduling, retry and resumability behaviour itself. An always-enabled schedule would also be unnecessary outside backfill runs.

**Consequences**:

- The task must persist its cursor and checkpoint only after the current page has been safely handed to the embedding pipeline.
- A failure after enqueueing but before checkpointing may replay the same content, so the pipeline must tolerate duplicate work.
- Retry and resumability behaviour must be implemented in the task.
- Trove must build and maintain an additional container image.
- A Step Function remains a viable fallback if ECS introduces an implementation blocker.

## Decision: Make Bedrock requests sequentially within each embedder invocation

This decision was made on 7 December 2026.

The embedder processes the records in an SQS batch one at a time, and requests each record's embeddings (headline, standfirst, headline and standfirst, body text preview) one at a time. An invocation therefore never has more than one Bedrock request in flight.

**Reasoning**:

- The backfill sends a large volume of content through the embedder, which must stay within our Bedrock quotas.
- With one request in flight per invocation, Bedrock concurrency is bounded by Lambda concurrency: the `maxConcurrency` of each SQS event source and the reserved concurrency of the function. Throughput can be tuned entirely at the infrastructure level.
- An SQS event source mapping can't have a `maxConcurrency` lower than 2. With one mapping for each of our two queues, the embedder always can run up to 4 invocations in parallel.
- Previously, each record made 4 Bedrock requests in parallel. Those 4 invocations could therefore make up to 16 concurrent requests, or more when records in a batch were also processed in parallel. That was enough to exceed our Bedrock quotas.
- Making the embedder deliberately slower seems counter-intuitive, but it is the only way to bring its minimum concurrency within current quotas.
- This can be revisited in case of quota increase or a change of model. As of December 2026, AWS quotas for Marengo 3.0 are 10 concurrent requests as well as 1000 requests per minutes. We're hitting the 1000rpm limit before 10 concurrent requests.

**Alternative**: Keep requests in parallel and limit concurrency in code, for example with a semaphore.

BUT - the limit would be split between code and infrastructure, so changing throughput would need a code change as well as a deployment.

**Consequences**:

- Each invocation takes longer, as its Bedrock latencies add up rather than overlap. The function timeout must allow for a full batch of records processed sequentially.
- Throughput for each pipeline is increased by raising the event source's `maxConcurrency` (and the function's reserved concurrency), rather than by changing code.

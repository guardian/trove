# Running Trove locally on AWS Emulator

**Status: investigation.** Trove can't yet run end to end on [AWS Emulator](https://docs.aws.amazon.com/emulator/).
This page records what works, what doesn't and why, so we can decide how to proceed.

Findings are from AWS Emulator `1.0.918` (released 2026-11-30, commit `8f8590f`), installed from the Linux arm64
package in the devcontainer. The emulator changes many times a day, so re-check anything marked as a gap.

## What Trove needs

| Component                       | AWS services used                                                            | On the emulator?                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Listener lambda                 | Lambda, Kinesis event source mapping, SSM, SQS, **CAPI (public internet)**   | ❌ Lambdas can't reach the internet, so CAPI fetches fail                                                                                       |
| Live and backfill queues + DLQs | SQS                                                                          | ✅                                                                                                                                              |
| Embedder lambda                 | Lambda, SQS event source mapping, **Bedrock Runtime**, OpenSearch Serverless | ❌ No Bedrock inference; the OpenSearch client crashes in the emulated runtime                                                                  |
| OpenSearch                      | OpenSearch Serverless (VECTORSEARCH collection)                              | ⚠️ writes and basic k-NN work, but it's a partial reimplementation, not real OpenSearch ([details](#opensearch-serverless))                     |
| Backfill task                   | ECS Fargate + Step Functions, SSM, SQS, CAPI                                 | ❌ ECS tasks never start and `runTask.sync` is unsupported; works when run on the host with `npm start`                                         |
| Infrastructure                  | CloudFormation (from GuCDK)                                                  | ✅ real templates deploy, minus the OpenSearch `CollectionGroup` ([details](#deploying-cloudformation-and-cdk-work-with-troves-real-templates)) |

## How the emulator works (from the AWS docs)

- A single local binary (`aws-emulator`) serves every AWS API over HTTPS on `127.0.0.1:9297`. There's no
  GUI, and no state is persisted: everything is in memory and is lost on restart.
- It writes per-run credentials, an AWS `config` file and a self-signed CA to `~/.aws/emulator/9297/`. Clients are
  pointed at it with environment variables (`AWS_ENDPOINT_URL`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`,
  `AWS_CA_BUNDLE`). Node also needs `NODE_EXTRA_CA_CERTS`.
- Requests must be SigV4-signed with that run's keys (unless started with `--auth off`). Everything runs as one
  account, `000000000000`.
- Fidelity is best for control-plane APIs (create, describe, delete). Unimplemented operations return HTTP 501
  `NotImplemented`. Per-service fidelity scores are published on the
  [releases page](https://github.com/aws/aws-emulator/releases).
- Resources that need their own endpoint (e.g. databases) get one on another `127.0.0.1` port.

## Discovered by testing (not in the AWS docs)

### Lambda runs your code in an emulated JavaScript runtime, not real Node.js

- No child process is started: the function runs inside the `aws-emulator` process itself. The emulator is a single
  ~1.2 GB binary, and its `THIRD_PARTY_LICENSES` file lists `rquickjs`, a Rust binding for the
  [QuickJS](https://bellard.org/quickjs/) JavaScript engine. This suggests the "Node.js" runtime is QuickJS with a
  Node-compatible layer on top.
- `process.version` reports `v24.0.0` for the `nodejs24.x` runtime, but `process.versions` is just `{ node: '24.0.0' }`.
  Parts of the Node API are missing: for example, `v8.getHeapStatistics` doesn't exist.
  **`@opensearch-project/opensearch` calls it on import**, so the embedder crashes with
  `("v8").getHeapStatistics is not a function` before the handler runs.
- The function gets a virtual filesystem (`/var/task`, `/var/runtime`) and **can't see the host's files** (e.g.
  `/etc/hostname` and the repo are `ENOENT`). This contradicts the
  [Security page](https://docs.aws.amazon.com/emulator/latest/userguide/security.html#security-what-you-do), which
  says function code isn't isolated from your machine.
- **The built-in AWS SDK is partial.** `@aws-sdk/client-sqs` and `@aws-sdk/client-ssm` can be imported with no
  config and work, but `@aws-sdk/credential-provider-node` can't be found, although the real Lambda runtime includes
  it. `shared/aws.ts` imports it, so every Trove Lambda fails at import.
- **Bundling the AWS SDK into the zip doesn't work around this**: a bundled SDK client fails with
  `TypeError: object is not extensible`. Only the runtime-provided SDK works.
- Missing Node built-ins are tracked in [aws/aws-emulator#28](https://github.com/aws/aws-emulator/issues/28).
  It reports `node:http`, `node:https` and `fetch` missing on 1.0.322. On 1.0.918, `node:https` loads and `fetch`
  exists, but both are limited to emulated services (see below).
- Basic Lambda behaviour is good: env vars, `Invoke` with `--log-type Tail`, logs written to CloudWatch Logs
  (`/aws/lambda/<name>`), and `REPORT` lines are all there. Invocations take a few milliseconds.

### Lambda networking is routed through the emulator, not the real network

The user guide doesn't cover this, but the emulator's source does. The Lambda guest HTTP transport
([`guest_http.rs`](https://github.com/aws/aws-emulator/blob/7753983c6e495ec3612695b1336bf4936fc7b7fd/services/service-com-amazonaws-lambda-awsgirapiservice/src/state/execution/guest_http.rs#L3-L24))
says a handler's request always goes to a service of the emulator: any other URL is refused, "no host name is
resolved and no socket is opened". This is deliberate. It keeps calls inside the emulator process and keeps
credentials away from the handler. [aws/aws-emulator#59](https://github.com/aws/aws-emulator/issues/59) asks for
opt-in access to named local services, with the internet still off by default. AWS has labelled it a feature
request and will "post an update here if we decide to work on it". Nobody has asked for general internet access.

From inside a function:

- **AWS SDK calls need no endpoint config.** No `AWS_ENDPOINT_URL` is set in the function, yet calls to
  `*.amazonaws.com` reach the emulator. Real-looking role credentials (`AWS_ACCESS_KEY_ID`, `AWS_SESSION_TOKEN`) are
  injected, and `sts:GetCallerIdentity` returns `arn:aws:sts::000000000000:assumed-role/<role>/<function>`.
- **Both SQS queue URL forms work** with `SendMessage`: the emulator's `https://127.0.0.1:9297/000000000000/<queue>`
  and the AWS form `https://sqs.eu-west-1.amazonaws.com/000000000000/<queue>`.
- **The public internet is unreachable, and not just because of DNS.** The function has no real network stack:
  every way out goes through an emulator shim that only connects to emulated services.
  - **DNS is emulated.** AWS hostnames resolve to `127.0.0.1`, `example.com` resolves to `192.0.2.1` (a reserved
    documentation address that goes nowhere), and `content.guardianapis.com` fails with `ENOTFOUND`.
  - **Using an IP address doesn't help.** `fetch('https://1.1.1.1/')` also fails with `ENOTFOUND`. With
    `node:https`, the emulator answers the same request itself with
    `https://1.1.1.1/ addresses no service this emulator serves: sqs, sns, sts, …`. This is also the result when CAPI's
    real IP is requested with the right `Host` header and SNI.
  - **Raw sockets aren't implemented**: `net.connect` to any public IP fails with `ENOSYS`.

  So the listener can't call CAPI. Which error you see depends on the API used (`fetch`, `node:https`, `node:net`).

- **Host ports are unreachable** (`localhost:9200` → `ECONNREFUSED`, so docker-compose OpenSearch can't be used), and
  so is the emulator's own `127.0.0.1:9297`. The OpenSearch Serverless collection port (`127.0.0.1:<port>`) **is**
  reachable, though.
- **Bedrock Runtime isn't routed**: a call to `bedrock-runtime.eu-west-1.amazonaws.com` returns
  `no emulated service is registered for 'bedrock-runtime'`. From the host, `InvokeModel` returns
  `ModelErrorException: No model runs in this Amazon Bedrock Runtime emulator`. For the Marengo EU inference profile
  (`eu.twelvelabs.marengo-embed-3-0-v1:0`) it returns `ValidationException: The provided model identifier is invalid`.
  We've been told that Bedrock calls can be passed through to real AWS, but we haven't found how in the docs, the
  `aws-emulator` skill or `aws-emulator --help`.

### Event source mappings work, and check the execution role

- SQS and Kinesis event source mappings both poll and invoke the function with correctly shaped
  `SQSEvent` and `KinesisStreamEvent` records. Messages sent before the mapping
  existed are delivered too.
- `CreateEventSourceMapping` **checks the execution role's policy**, as AWS does
  (`The function execution role does not have permissions to call ReceiveMessage on SQS`), even though the docs say
  IAM isn't generally evaluated.
- **Logs depend on the execution role too.** Without `logs:CreateLogGroup`, `logs:CreateLogStream` and
  `logs:PutLogEvents`, the function still runs, but nothing is written to CloudWatch Logs and the log group doesn't
  exist. This is easy to mistake for the mapping not delivering.

### OpenSearch Serverless

**It isn't real OpenSearch.** There's no OpenSearch or Lucene in the binary's third-party licences, and no JVM
starts. The `aws-emulator` process itself listens on each collection's port, and `GET /` reports OpenSearch `2.13.0`.
It's a partial reimplementation, good enough for writes and basic k-NN but not for testing search behaviour.

- `CreateCollection` gives a real local data-plane endpoint, `https://127.0.0.1:<random port>`, which is reported as
  `collectionEndpoint`. It's served with the emulator's CA and needs `aoss` SigV4 signing with the emulator's keys.
- The endpoint returns **401 until a network security policy and a data access policy exist**, as on AWS. Once they
  do, the repo's own `npm run apply-schema -w datastore` creates `articles-v1` with its `knn_vector` mapping, and
  index, get, delete (including 404 for a missing document) and `_bulk` work.
- **Only some search features are implemented:**

  | Works                                                                                 | Rejected with an error                                                                                                                                               |
  | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `match`, `match_phrase`, `term`, `terms`, `exists`, `ids`, `bool`, `match_all`, `knn` | `range`, `prefix`, `wildcard`, `fuzzy`, `multi_match`, `query_string`, `nested`, `function_score`, `script_score`, `hybrid`, `neural`                                |
  | Search request keys `query`, `size`, `from`                                           | Any other key, e.g. `aggs`, `sort`, `highlight`, `_source`: "this collection evaluates [query, size, from] and refuses a request naming a member it would not apply" |
  | `knn` with `vector` and `k`; cosine ranking is correct (score `1 / (2 − cos)`)        | `knn` with `filter`                                                                                                                                                  |
  | Index, get, delete, `_bulk`, `_mapping`                                               | `_update`, `_analyze`, `_cat/*`, `_cluster/*`, `_plugins/*` ("no handler found")                                                                                     |

- **Accepted but wrong:**
  - Analyzers are ignored. With `"analyzer": "english"`, `match` for `dog` doesn't find `dogs`, and text scores
    (e.g. `0.333`, `0.667`) aren't BM25.
  - A `knn_vector` with the wrong number of dimensions is indexed without error.
  - External versioning is ignored. Indexing with `version=5&version_type=external` stores `_version: 1`, and then
    writing `version=3` returns `200 updated` (`_version: 2`) instead of `409`. So the embedder's "older revision
    never overwrites a newer one" guarantee can't be tested here.
  - Writing to an index outside the data access policy's `index/<collection>/articles-*` pattern auto-created it,
    so the per-index policy may not be enforced (one observation).
- A **managed OpenSearch domain** (`aws opensearch create-domain`) seems to use a different, fuller engine. It
  reports whichever engine version you request, and `aggs`, `range` and `_cat/indices` work. Trove doesn't use
  managed domains, so we didn't test it further.

### Deploying: CloudFormation and CDK work, with Trove's real templates

There's no special deploy mechanism. You create resources with ordinary AWS API calls to the emulator, from the
AWS CLI, an SDK, CloudFormation, CDK or Terraform. CloudFormation runs inside the emulator and makes the same
`Create*` calls.

- **Trove's synthesised templates deploy nearly unchanged** with `aws cloudformation deploy`, once the things a
  Guardian account already has exist: the SSM parameters for the VPC, private subnets, artifact bucket and artifacts
  account, a VPC with **three** subnets, the S3 bucket with the Lambda zips, and the CAPI Crier Kinesis stream.
- **`cdk bootstrap` and `cdk deploy` work** too, pointed at the emulator with the usual environment variables.
- **The only template change needed:** `AWS::OpenSearchServerless::CollectionGroup` (NextGen) isn't supported
  ("Unrecognized resource types"). Without it, the collection deploys, and `Fn::GetAtt CollectionEndpoint`
  resolves to the local `https://127.0.0.1:<port>` endpoint, which lands in SSM as it does in AWS.
- **Deployed resources are wired up correctly.** The Lambdas' `LIVE_EMBEDDER_QUEUE_URL` and `OPENSEARCH_ENDPOINT`
  get emulator URLs, the event source mappings are enabled with `ReportBatchItemFailures`, the queues have their DLQ
  redrive policies, and code is loaded from S3. Riff-Raff's `uploadLambda` step (S3 upload, then
  `UpdateFunctionCode`) works as well. A deploy takes ~35s, most of it the CLI polling.
- **Errors can mislead.** With two subnets instead of three, `Fn::Select [2, …]` in the state machine definition
  fails, but the emulator reports "requires a Definition or a DefinitionString, which this declaration does not
  state".

### The backfill can't run: ECS tasks never start

- **Step Functions doesn't support `arn:aws:states:::ecs:runTask.sync`** ("asks for the run-a-job ('sync') pattern
  of an integration whose job this emulator cannot report or stop, so no job was started"). GuCDK's `GuEcsTask`
  uses it.
- **ECS `RunTask` accepts the task**, which moves from `PROVISIONING` to `STOPPED` with `CannotPullContainerError`
  (`dial tcp …:443: i/o timeout`). This happened for every image we tried: the template's ECR image, a public
  `public.ecr.aws` image (reachable from the host), and the emulator's own ECR URI
  (`000000000000.dkr.ecr.eu-west-1.localhost/…`).
- **The emulator's ECR has no registry data plane.** `docker login 127.0.0.1:9297` succeeds, but `docker push`
  fails with "the operation is unsupported". So there's no way to provide an image.
- This is a known limitation. [aws/aws-emulator#3](https://github.com/aws/aws-emulator/issues/3) ("container
  support for compute services") says ECS, Batch, CodeBuild, App Runner and EC2 track resources but don't run your
  code. It's open with no timeline. Running real images would also allow Lambda container images, and therefore a
  Lambda runtime with real networking.
- Validation is realistic: a Fargate task using the `awslogs` driver without an execution role is rejected, as on
  AWS.

### Other services

- SSM (`SecureString` with decryption), SQS, Kinesis, IAM, STS, EC2 (VPCs, subnets), S3, ECS, ECR and Step
  Functions control planes all respond.
- `aws bedrock list-foundation-models` works (control plane); only inference is missing.
- The emulator logs to stdout as JSON lines, and has a single admin route: `GET /__admin/health`.

## What would need to change to run Trove on the emulator

1. **`shared/aws.ts`** forces the `capi` profile when `STAGE` is unset, and imports
   `@aws-sdk/credential-provider-node`. On the host it should use the emulator's credentials, and in the emulated
   Lambda it mustn't import that package at all. Letting the SDK use its default credential chain would cover both.
2. **CAPI** can't be called from an emulated Lambda. The listener's CAPI fetch would need stubbing locally (e.g.
   with fixtures from `shared/testing`), or the listener would need to run on the host.
3. **Bedrock embeddings** need either the passthrough to real AWS (still to find out how) or a local fake embedder.
4. **The OpenSearch client** can't load in the emulated runtime. The embedder would need to run on the host
   (like `npm run invoke-local -w trove-embedder`), or the emulator would need to support `v8.getHeapStatistics`.
5. **The backfill** can't run as an ECS task, so it would run on the host (`npm start -w trove-backfill`).
6. **Infrastructure** can come from the real templates: [`deploy-trove-stacks.sh`](../scripts/aws-emulator/deploy-trove-stacks.sh)
   creates the account prerequisites and deploys both stacks, removing only the `CollectionGroup`.

Because of 2–5, the most useful setup today is a **hybrid**: deploy the real stacks to the emulator for SQS, Kinesis, SSM and OpenSearch
Serverless, and run the listener, embedder and backfill code on the host against it. Anything that tests search
behaviour (analyzers, filters, aggregations, relevance) still needs real OpenSearch, such as the docker-compose one.

## Reproducing

```sh
# Install (arm64 shown; use aws-emulator_amd64.deb on x86)
curl -fsSLo /tmp/aws-emulator.deb https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/aws-emulator_arm64.deb
sudo apt-get install -y /tmp/aws-emulator.deb

aws-emulator --telemetry off    # leave running

# In another shell
export AWS_ENDPOINT_URL=https://127.0.0.1:9297
export AWS_SHARED_CREDENTIALS_FILE=~/.aws/emulator/9297/emulator_credentials
export AWS_CONFIG_FILE=~/.aws/emulator/9297/config
export AWS_CA_BUNDLE=~/.aws/emulator/9297/ca.pem
export NODE_EXTRA_CA_CERTS=~/.aws/emulator/9297/ca.pem
export AWS_EC2_METADATA_DISABLED=true AWS_DISABLE_HOST_PREFIX_INJECTION=true
export AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE

aws sts get-caller-identity    # Account should be 000000000000
```

### Scripts

[`scripts/aws-emulator/`](../scripts/aws-emulator) has small scripts that reproduce the main findings against a
running emulator. Each one creates its own resources and can be re-run:

| Script                                   | Reproduces                                                                                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env.sh`                                 | Sourceable environment setup (the exports above)                                                                                                                                |
| `lambda-probe.sh` (+ `lambda-probe.mjs`) | Emulated runtime (`process.versions`, no `v8.getHeapStatistics`), virtual filesystem, partial SDK, Lambda DNS and networking (including public IPs and raw TCP)                 |
| `esm-role-check.sh`                      | Event source mapping checks the execution role, then delivers an SQS message                                                                                                    |
| `aoss-external-versioning.sh`            | AOSS 401 until policies exist; `version_type: external` ignored                                                                                                                 |
| `aoss-query-surface.sh`                  | AOSS is a partial reimplementation: supported and rejected queries and request keys, ignored analyzer, wrong-dimension vectors accepted                                         |
| `bedrock-runtime.sh`                     | No Bedrock models on the host (`ModelErrorException`, `ValidationException` for Marengo)                                                                                        |
| `deploy-trove-stacks.sh`                 | Deploys Trove's real GuCDK templates (rejects `CollectionGroup`), shows the wiring, then the backfill failing in Step Functions and ECS. Best on a fresh emulator; takes ~2 min |

The `aws-emulator` agent skill can be installed with
`aws agent-toolkit add-skill --skill-name aws-emulator --agent universal --region us-east-1`. It installs to
`~/.agents/skills`, which Copilot CLI reads, but the AWS CLI only detects that folder if it already exists, so run
`mkdir -p ~/.agents/skills` first.

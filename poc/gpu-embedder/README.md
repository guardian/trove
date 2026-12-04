# GPU embedder PoC

A proof of concept that runs [Qwen3-VL-Embedding-8B](https://huggingface.co/Qwen/Qwen3-VL-Embedding-8B) on [GPU-accelerated Lambda Managed Instances](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-gpu.html), so we can benchmark latency and cost. It isn't wired up to the rest of Trove.

## How it works

- **Image**: `image/` extends Lambda's `vllm:cuda` base image. The image's engine extension starts a vLLM server (`--runner pooling`) during init. `handler.py` turns each input into the model's chat format, sends them concurrently to `/v1/embeddings` so vLLM can batch them, and truncates to the requested `dimensions`.
- **Model**: the weights (~16.3 GB, bf16) are copied once to an S3 bucket in eu-west-1, and streamed straight into GPU memory at init (`VLLM_LOAD_FORMAT=runai_streamer`), as AWS recommends.
- **Infrastructure**: `cdk/stack.ts` defines a GPU capacity provider (g5.2xlarge, falling back to g5.4xlarge, each with one 24 GB A10G GPU) and the function, with a fixed number of execution environments (1 GPU each). It's a separate CDK app, so it's not part of Trove's Riff-Raff deploys.

## Prerequisites

- Janus credentials for the `capi` profile (or set `AWS_PROFILE`).
- Docker, to build the image. The base image is ~9 GB compressed.
- An EC2 quota for **Running On-Demand G and VT instances** in eu-west-1 of at least 8 vCPUs (16 for the g5.4xlarge fallback). The default is 0.
- The account's primary VPC private subnets need a route to S3 (a NAT gateway or an S3 gateway endpoint).

## Deploy

```sh
npm run deploy -w gpu-embedder-poc -- all
```

This runs these steps, which you can also run one at a time:

| Step       | What it does                                                                       |
| ---------- | ---------------------------------------------------------------------------------- |
| `infra`    | Creates the model bucket and ECR repository.                                       |
| `model`    | Streams the model from Hugging Face into the bucket, without using local disk.     |
| `image`    | Builds and pushes the image.                                                       |
| `function` | Creates or updates the function and publishes it to `$LATEST.PUBLISHED`, on 1 GPU. |

The `model` step is resumable: re-run it and it skips files already copied. It sends ~16 GB through your machine, so it is slow on a home connection, and Janus credentials may expire part-way. It is much faster in [AWS CloudShell](https://eu-west-1.console.aws.amazon.com/cloudshell/home?region=eu-west-1), in the same account:

```sh
curl -fsSL https://raw.githubusercontent.com/guardian/trove/main/poc/gpu-embedder/scripts/copy-model.sh |
  bash -s -- <ModelBucketName output>
```

Publishing the function launches an instance, pulls the image and loads the model, so it takes several minutes.

**The GPU is billed for as long as it runs.** When you're not benchmarking, scale to 0:

```sh
npm run deploy -w gpu-embedder-poc -- scale 0   # no instances run
npm run deploy -w gpu-embedder-poc -- scale 2   # 2 GPUs
npm run deploy -w gpu-embedder-poc -- destroy   # delete everything
```

## Invoke

```sh
aws lambda invoke --profile capi --region eu-west-1 \
  --function-name trove-gpu-embedder-poc-CODE \
  --cli-binary-format raw-in-base64-out \
  --payload '{"inputs":[{"text":"A headline and standfirst"},{"image":"https://i.guim.co.uk/…"}],"dimensions":1024}' \
  response.json
```

| Field         | Description                                                                      |
| ------------- | -------------------------------------------------------------------------------- |
| `inputs`      | 1 to 64 items, each with a `text`, an `image` URL or both.                       |
| `instruction` | Optional task instruction. Defaults to the model's `Represent the user's input.` |
| `dimensions`  | Optional, 64 to 4096 (default). Embeddings are truncated, then re-normalised.    |

The response has the `embeddings`, the `usage` and `timings` (handler duration, and vLLM time per input).

## Benchmark

```sh
npm run benchmark -w gpu-embedder-poc -- --requests 200 --concurrency 16 --batch 4 --words 300 --instance-hourly-usd <price>
```

This reports client latency, handler duration and vLLM time per input (p50, p90, p99, max), and throughput. Increase `--concurrency` until throughput stops increasing, to find the GPU's capacity. Each execution environment handles up to 16 concurrent invocations.

With `--instance-hourly-usd` (the instance's eu-west-1 on-demand price), it also estimates the cost per million embeddings at the measured throughput. It includes the 9.75% GPU management fee and request charges. Pass `--gpus N` if you've scaled up. [Lambda pricing](https://aws.amazon.com/lambda/pricing/) has the details. To check which instance type Lambda picked, look in the EC2 console.

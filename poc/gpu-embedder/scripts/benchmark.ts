/**
 * Benchmarks latency, throughput and cost of the GPU embedder PoC. Needs Janus credentials for the `capi` profile.
 *
 *   npm run benchmark -w gpu-embedder-poc -- --requests 200 --concurrency 16 --batch 4 --instance-hourly-usd 1.0
 *
 * Cost assumes the measured throughput is sustained on the GPUs that were running, so run it with enough
 * concurrency to saturate them. A g5.2xlarge is $1.353/h on demand in eu-west-1 at the time of writing.
 */
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { awsClientConfig } from 'shared/aws';

// Lambda Managed Instances pricing: https://aws.amazon.com/lambda/pricing/
const GPU_MANAGEMENT_FEE = 0.0975;
const USD_PER_REQUEST = 0.2 / 1_000_000;

const { values } = parseArgs({
	options: {
		function: { type: 'string', default: 'trove-gpu-embedder-poc-CODE' },
		requests: { type: 'string', default: '100' },
		concurrency: { type: 'string', default: '4' },
		batch: { type: 'string', default: '1' },
		words: { type: 'string', default: '300' },
		dimensions: { type: 'string' },
		warmup: { type: 'string', default: '4' },
		gpus: { type: 'string', default: '1' },
		'instance-hourly-usd': { type: 'string' },
	},
});

const requests = Number(values.requests);
const concurrency = Number(values.concurrency);
const batch = Number(values.batch);
const gpus = Number(values.gpus);
const dimensions = values.dimensions ? Number(values.dimensions) : undefined;
const instanceHourlyUsd = values['instance-hourly-usd']
	? Number(values['instance-hourly-usd'])
	: undefined;

const lambda = new LambdaClient(awsClientConfig);

const vocabulary =
	'the government announced new climate policy today while ministers debated energy prices football results transport strike election campaign housing market report science discovery'.split(
		' ',
	);

// Varied text per input, so nothing is served from vLLM's prefix cache
const article = (seed: number) =>
	Array.from(
		{ length: Number(values.words) },
		(_, i) => vocabulary[(seed * 7919 + i * 31) % vocabulary.length],
	).join(' ');

type EmbedResponse = {
	embeddings: number[][];
	usage: { promptTokens: number };
	timings: { handlerMs: number; inferenceMs: number[] };
};

type Result = { latencyMs: number; response: EmbedResponse };

const invoke = async (seed: number): Promise<Result> => {
	const payload = {
		inputs: Array.from({ length: batch }, (_, i) => ({
			text: article(seed * batch + i),
		})),
		dimensions,
	};
	const start = performance.now();
	const { Payload, FunctionError } = await lambda.send(
		new InvokeCommand({
			FunctionName: values.function,
			Payload: JSON.stringify(payload),
		}),
	);
	const latencyMs = performance.now() - start;
	const body = new TextDecoder().decode(Payload);
	if (FunctionError) {
		throw new Error(`${FunctionError}: ${body}`);
	}
	return { latencyMs, response: JSON.parse(body) as EmbedResponse };
};

const run = async (count: number, offset: number) => {
	const results: Result[] = [];
	const errors: unknown[] = [];
	let next = 0;
	const worker = async () => {
		while (next < count) {
			const seed = offset + next++;
			try {
				results.push(await invoke(seed));
			} catch (error) {
				errors.push(error);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));
	return { results, errors };
};

const percentile = (sorted: number[], p: number) =>
	sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ??
	NaN;

const summarise = (label: string, samples: number[]) => {
	const sorted = [...samples].sort((a, b) => a - b);
	const f = (n: number) => n.toFixed(0).padStart(6);
	console.log(
		`${label.padEnd(24)} p50 ${f(percentile(sorted, 50))}  p90 ${f(percentile(sorted, 90))}  p99 ${f(percentile(sorted, 99))}  max ${f(sorted.at(-1) ?? NaN)} ms`,
	);
};

console.log(
	`Warming up ${values.function} with ${values.warmup} request(s)...`,
);
await run(Number(values.warmup), 1_000_000);

console.log(
	`Sending ${requests} requests of ${batch} × ~${values.words}-word input(s), ${concurrency} at a time`,
);
const start = performance.now();
const { results, errors } = await run(requests, 0);
const elapsedSeconds = (performance.now() - start) / 1000;

const embeddings = results.length * batch;
const tokens = results.reduce((n, r) => n + r.response.usage.promptTokens, 0);
const throughput = embeddings / elapsedSeconds;

console.log();
console.log(
	`${results.length} succeeded, ${errors.length} failed in ${elapsedSeconds.toFixed(1)} s`,
);
if (errors[0]) {
	console.log('First error:', errors[0]);
}
if (!results.length) {
	process.exit(1);
}
console.log(
	`Dimensions ${results[0]?.response.embeddings[0]?.length}, ~${Math.round(tokens / embeddings)} tokens per input`,
);
summarise(
	'Client latency',
	results.map((r) => r.latencyMs),
);
summarise(
	'Handler duration',
	results.map((r) => r.response.timings.handlerMs),
);
summarise(
	'vLLM per input',
	results.flatMap((r) => r.response.timings.inferenceMs),
);
console.log(
	`Throughput               ${throughput.toFixed(1)} embeddings/s, ${(tokens / elapsedSeconds).toFixed(0)} tokens/s`,
);

if (instanceHourlyUsd !== undefined) {
	const usdPerSecond =
		(gpus * instanceHourlyUsd * (1 + GPU_MANAGEMENT_FEE)) / 3600;
	const usdPerEmbedding = usdPerSecond / throughput + USD_PER_REQUEST / batch;
	console.log(
		`Cost at this throughput  $${(usdPerEmbedding * 1_000_000).toFixed(2)} per million embeddings ` +
			`(${gpus} GPU(s) at $${instanceHourlyUsd}/h + ${GPU_MANAGEMENT_FEE * 100}% management fee + requests)`,
	);
}

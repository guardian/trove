import { createHash } from 'node:crypto';
import {
	BedrockRuntimeClient,
	InvokeModelCommand,
	ThrottlingException,
} from '@aws-sdk/client-bedrock-runtime';
import { bedrockClientConfig } from 'shared/aws';
import { config } from './config.ts';
import type { Vec } from './vec.ts';

const inferenceProfileId = `eu.${config.model.modelId}`;
const bedrock = new BedrockRuntimeClient(bedrockClientConfig);

export type EmbedInput =
	| { type: 'text'; text: string }
	| { type: 'image'; base64: string }
	| { type: 'text_image'; text: string; base64: string };

type CacheEntry = { vector: Vec; ms: number };
const cache = new Map<string, CacheEntry>();
const maxCacheEntries = 5000;

export const embedStats = {
	calls: 0,
	cacheHits: 0,
	errors: 0,
	throttles: 0,
	estimatedTokens: 0,
	byType: { text: 0, image: 0, text_image: 0 } as Record<string, number>,
	latencies: [] as number[],
};

export let cacheEnabled = true;
export const setCacheEnabled = (enabled: boolean) => {
	cacheEnabled = enabled;
};
export const clearCache = () => cache.clear();
export const cacheSize = () => cache.size;

const cacheKey = (input: EmbedInput) =>
	createHash('sha1').update(JSON.stringify(input)).digest('hex');

const requestBody = (input: EmbedInput) => {
	switch (input.type) {
		case 'text':
			return { inputType: 'text', text: { inputText: input.text } };
		case 'image':
			return {
				inputType: 'image',
				image: { mediaSource: { base64String: input.base64 } },
			};
		case 'text_image':
			return {
				inputType: 'text_image',
				text_image: {
					inputText: input.text,
					mediaSource: { base64String: input.base64 },
				},
			};
	}
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type EmbedResult = { vector: Vec; ms: number; cached: boolean };

/** Embeds with Marengo 3.0, caching by input. Backs off on throttling, as the quota is shared with the pipelines. */
export async function embed(input: EmbedInput): Promise<EmbedResult> {
	const key = cacheKey(input);
	const hit = cacheEnabled ? cache.get(key) : undefined;
	if (hit) {
		embedStats.cacheHits++;
		return { vector: hit.vector, ms: 0, cached: true };
	}
	const start = performance.now();
	for (let attempt = 0; ; attempt++) {
		try {
			embedStats.calls++;
			embedStats.byType[input.type] = (embedStats.byType[input.type] ?? 0) + 1;
			const response = await bedrock.send(
				new InvokeModelCommand({
					modelId: inferenceProfileId,
					contentType: 'application/json',
					accept: 'application/json',
					body: JSON.stringify(requestBody(input)),
				}),
			);
			const json = JSON.parse(new TextDecoder().decode(response.body)) as {
				data: Array<{ embedding: Vec }>;
			};
			const vector = json.data[0]?.embedding;
			if (!vector) {
				throw new Error('Marengo returned no embedding');
			}
			const ms = performance.now() - start;
			embedStats.latencies.push(ms);
			if (embedStats.latencies.length > 1000) {
				embedStats.latencies.shift();
			}
			if ('text' in input) {
				embedStats.estimatedTokens += Math.ceil(input.text.length / 4);
			}
			if (cache.size >= maxCacheEntries) {
				cache.delete(cache.keys().next().value!);
			}
			cache.set(key, { vector, ms });
			return { vector, ms, cached: false };
		} catch (error) {
			if (error instanceof ThrottlingException && attempt < 4) {
				embedStats.throttles++;
				await sleep(250 * 2 ** attempt + Math.random() * 200);
				continue;
			}
			embedStats.errors++;
			throw error;
		}
	}
}

export const embedText = (text: string) => embed({ type: 'text', text });

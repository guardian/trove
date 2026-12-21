import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, it, mock, type TestContext } from 'node:test';
import type { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import {
	BedrockRuntimeClient,
	ValidationException,
} from '@aws-sdk/client-bedrock-runtime';
import { type ApiResponse, errors } from '@opensearch-project/opensearch';
import type { ArticleV1 } from 'datastore/article';
import type { AOSSClient } from 'datastore/client';
import { createExpressApp } from './app.ts';

const openSearchClient = {
	get: () => Promise.reject(new Error('Unexpected OpenSearch call')),
} as unknown as AOSSClient;

async function startServer(
	t: TestContext,
	client: AOSSClient = openSearchClient,
): Promise<number> {
	// Port 0 lets the OS pick a free port
	const server = createExpressApp(client).listen(0);
	t.after(() => server.close());
	await new Promise((resolve) => server.once('listening', resolve));
	return (server.address() as AddressInfo).port;
}

const embeddedText = (value: string) => ({
	value,
	embeddings: { marengo_3_0: Array<number>(512).fill(0) },
});

const article: ArticleV1 = {
	headline: embeddedText('A headline'),
	articleType: 'article',
	sectionId: 'world',
	headlineAndStandfirst: embeddedText('A headline. A standfirst'),
	toneTagIds: ['tone/news'],
	keywordTagIds: ['world/world'],
	internalRevision: 1,
	wordCount: 500,
	storedAt: '2026-01-01T00:00:00Z',
	webPublicationDate: '2026-01-01T00:00:00Z',
	firstPublicationDate: '2026-01-01T00:00:00Z',
};

const similarHit = {
	_id: 'world/2026/jan/02/similar',
	_score: 0.9,
	_source: {
		headline: { value: 'A similar headline' },
		articleType: 'article',
		sectionId: 'world',
		pillarId: 'pillar/news',
		wordCount: 800,
		webPublicationDate: '2026-01-02T00:00:00Z',
		firstPublicationDate: '2026-01-02T00:00:00Z',
		toneTagIds: ['tone/news'],
		keywordTagIds: ['world/world'],
	},
};

const similarResult = {
	id: 'world/2026/jan/02/similar',
	similarityScore: 0.9,
	headline: 'A similar headline',
	articleType: 'article',
	sectionId: 'world',
	pillarId: 'pillar/news',
	wordCount: 800,
	webPublicationDate: '2026-01-02T00:00:00Z',
	firstPublicationDate: '2026-01-02T00:00:00Z',
	toneTagIds: ['tone/news'],
	keywordTagIds: ['world/world'],
};

void describe('createExpressApp', () => {
	void it('responds OK to /healthcheck', async (t) => {
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck`);

		assert.equal(response.status, 200);
		assert.equal(await response.text(), 'OK');
		assert.ok(response.headers.get('x-request-id'));
	});

	void it('serves the demo page and starts warming up OpenSearch', async (t) => {
		const search = t.mock.fn(() => Promise.resolve({ body: {} }));
		const server = createExpressApp(
			{ search } as unknown as AOSSClient,
			join(import.meta.dirname, 'demo'),
		).listen(0);
		t.after(() => server.close());
		await new Promise((resolve) => server.once('listening', resolve));
		const { port } = server.address() as AddressInfo;

		const response = await fetch(`http://localhost:${port}/demo/`);

		assert.equal(response.status, 200);
		assert.match(await response.text(), /<title>Trove<\/title>/);
		assert.equal(search.mock.callCount(), 1);
	});

	void describe('POST /similar-articles-by-article', () => {
		const articleId = 'world/2026/jan/01/a-headline';

		const postSimilar = (port: number, body: string) =>
			fetch(`http://localhost:${port}/similar-articles-by-article`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body,
			});

		// `get` looks up the source vector, `search` runs the kNN search
		const searchClient = (lookupSource?: unknown) => {
			const get = () =>
				lookupSource === undefined
					? Promise.reject(
							new errors.ResponseError({
								statusCode: 404,
								body: { found: false },
							} as ApiResponse),
						)
					: Promise.resolve({ body: { found: true, _source: lookupSource } });
			const search = () =>
				Promise.resolve({
					body: {
						hits: {
							hits: [similarHit],
						},
					},
				});
			return { get, search } as unknown as AOSSClient;
		};

		void it('returns similar articles', async (t) => {
			const port = await startServer(t, searchClient(article));

			const response = await postSimilar(port, JSON.stringify({ articleId }));

			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), {
				results: [similarResult],
			});
		});

		// Checks the AsyncLocalStorage context survives express.json() reading the body from a real socket
		void it('logs with the request id after parsing the body', async (t) => {
			const consoleLog = t.mock.method(console, 'log', () => undefined);
			const port = await startServer(t, searchClient(article));

			const response = await fetch(
				`http://localhost:${port}/similar-articles-by-article`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ articleId }),
				},
			);
			const requestId = response.headers.get('x-request-id');

			const messages = consoleLog.mock.calls.map(
				(call) =>
					JSON.parse(call.arguments[0] as string) as Record<string, unknown>,
			);
			for (const message of [
				'Finding similar articles',
				'Found similar articles',
			]) {
				const logged = messages.find((m) => m.message === message);
				assert.equal(logged?.requestId, requestId, message);
			}
		});

		void it('returns 400 for an invalid request', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(port, JSON.stringify({ k: 0 }));

			assert.equal(response.status, 400);
		});

		void it('returns 400 for invalid boosts', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(
				port,
				JSON.stringify({
					articleId,
					boosts: { sectionId: { value: 'world', weight: 2 } },
				}),
			);

			assert.equal(response.status, 400);
		});

		void it('returns 400 for malformed JSON', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(port, '{');

			assert.equal(response.status, 400);
		});

		void it('returns 404 when the article does not exist', async (t) => {
			const port = await startServer(t, searchClient());

			const response = await postSimilar(port, JSON.stringify({ articleId }));

			assert.equal(response.status, 404);
		});

		void it('returns 422 when the article has no embedding', async (t) => {
			const port = await startServer(t, searchClient({}));

			const response = await postSimilar(port, JSON.stringify({ articleId }));

			assert.equal(response.status, 422);
		});

		void it('returns 503 while OpenSearch is warming up', async (t) => {
			const unavailable = () =>
				Promise.reject(
					new errors.ResponseError({
						statusCode: 503,
						body: 'Service Unavailable\n',
					} as ApiResponse),
				);
			const client = {
				get: unavailable,
				search: unavailable,
			} as unknown as AOSSClient;
			const port = await startServer(t, client);

			const response = await postSimilar(port, JSON.stringify({ articleId }));

			assert.equal(response.status, 503);
		});
	});

	void describe('POST /similar-articles-by-text', () => {
		const postSimilar = (port: number, body: string) =>
			fetch(`http://localhost:${port}/similar-articles-by-text`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body,
			});

		const searchClient = {
			search: () =>
				Promise.resolve({
					body: {
						hits: {
							hits: [similarHit],
						},
					},
				}),
		} as unknown as AOSSClient;

		// Rejects text containing "too-long" as too long, otherwise returns a valid embedding
		mock.method(
			BedrockRuntimeClient.prototype,
			'send',
			(command: InvokeModelCommand) => {
				if ((command.input.body as string).includes('too-long')) {
					return Promise.reject(
						new ValidationException({
							message:
								'Text token count 612 exceeds limit 500 for invocation type',
							$metadata: {},
						}),
					);
				}
				const embedding = Array<number>(512).fill(0.5);
				return Promise.resolve({
					$metadata: { httpStatusCode: 200 },
					body: new TextEncoder().encode(
						JSON.stringify({ data: [{ embedding }] }),
					),
				});
			},
		);

		void it('returns similar articles', async (t) => {
			const port = await startServer(t, searchClient);

			const response = await postSimilar(
				port,
				JSON.stringify({ text: 'A headline' }),
			);

			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), {
				results: [similarResult],
			});
		});

		void it('returns 400 for an invalid request', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(port, JSON.stringify({ text: ' ' }));

			assert.equal(response.status, 400);
		});

		void it('returns 400 for invalid boosts', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(
				port,
				JSON.stringify({
					text: 'A headline',
					boosts: { sectionId: { value: 'world', weight: 2 } },
				}),
			);

			assert.equal(response.status, 400);
		});

		void it('returns 400 when the text is too long to embed', async (t) => {
			const port = await startServer(t, searchClient);

			const response = await postSimilar(
				port,
				JSON.stringify({ text: 'too-long' }),
			);

			assert.equal(response.status, 400);
		});
	});

	void it('logs a malformed JSON body as a warning, not an error', async (t) => {
		const consoleWarn = t.mock.method(console, 'warn', () => undefined);
		const consoleError = t.mock.method(console, 'error', () => undefined);
		const port = await startServer(t);

		const response = await fetch(
			`http://localhost:${port}/similar-articles-by-article`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{not json',
			},
		);

		assert.equal(response.status, 400);
		assert.equal(consoleError.mock.callCount(), 0);
		const logged = JSON.parse(
			consoleWarn.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.equal(logged.message, 'Invalid JSON body');
		assert.equal(logged.requestId, response.headers.get('x-request-id'));
	});

	void it('logs a line for each completed request', async (t) => {
		const consoleLog = t.mock.method(console, 'log', () => undefined);
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck?a=b`, {
			headers: { 'user-agent': 'test-ua' },
		});

		const logged = JSON.parse(
			consoleLog.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.match(
			logged.message as string,
			/^\S+ - - \[[^\]]+\] "GET \/healthcheck\?a=b HTTP\/1\.1" 200 2 "-" "test-ua"$/,
		);
		assert.equal(logged.requestId, response.headers.get('x-request-id'));
		assert.equal(typeof logged.ip, 'string');
		assert.equal(logged.method, 'GET');
		assert.equal(logged.path, '/healthcheck');
		assert.equal(logged.status, 200);
		assert.equal(typeof logged.durationMs, 'number');
	});

	void it('logs the same generated request id that it returns in the header', async (t) => {
		const consoleLog = t.mock.method(console, 'log', () => undefined);
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck`);

		const logged = JSON.parse(
			consoleLog.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.equal(logged.requestId, response.headers.get('x-request-id'));
	});

	void it('ignores a client-supplied request id', async (t) => {
		const consoleLog = t.mock.method(console, 'log', () => undefined);
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck`, {
			headers: { 'x-request-id': 'client-request-id' },
		});

		const logged = JSON.parse(
			consoleLog.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.notEqual(response.headers.get('x-request-id'), 'client-request-id');
		assert.notEqual(logged.requestId, 'client-request-id');
	});

	void it('logs unhandled errors and returns 500 with the request id', async (t) => {
		const consoleError = t.mock.method(console, 'error', () => undefined);
		const port = await startServer(t);

		const response = await fetch(
			`http://localhost:${port}/similar-articles-by-article`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ articleId: 'an-id' }),
			},
		);
		const requestId = response.headers.get('x-request-id');

		assert.equal(response.status, 500);
		assert.deepEqual(await response.json(), {
			error: `Internal server error. Id: ${requestId}`,
		});
		const logged = JSON.parse(
			consoleError.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.equal(logged.requestId, requestId);
		assert.equal(logged.method, 'POST');
		assert.equal(logged.path, '/similar-articles-by-article');
		assert.equal(logged.message, 'Unhandled error');
	});
});

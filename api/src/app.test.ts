import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it, type TestContext } from 'node:test';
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

void describe('createExpressApp', () => {
	void it('responds OK to /healthcheck', async (t) => {
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck`);

		assert.equal(response.status, 200);
		assert.equal(await response.text(), 'OK');
		assert.ok(response.headers.get('x-request-id'));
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
							hits: [
								{
									_id: 'world/2026/jan/02/similar',
									_score: 0.9,
								},
							],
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
				results: [{ id: 'world/2026/jan/02/similar', similarityScore: 0.9 }],
			});
		});

		void it('returns 400 for an invalid request', async (t) => {
			const port = await startServer(t);

			const response = await postSimilar(port, JSON.stringify({ k: 0 }));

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
	});

	void it('logs a line for each completed request', async (t) => {
		const consoleLog = t.mock.method(console, 'log', () => undefined);
		const port = await startServer(t);

		await fetch(`http://localhost:${port}/healthcheck?a=b`, {
			headers: { 'x-request-id': 'test-request-id', 'user-agent': 'test-ua' },
		});

		const logged = JSON.parse(
			consoleLog.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.match(
			logged.message as string,
			/^\S+ - - \[[^\]]+\] "GET \/healthcheck\?a=b HTTP\/1\.1" 200 2 "-" "test-ua"$/,
		);
		assert.equal(logged.requestId, 'test-request-id');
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

	void it('logs unhandled errors and returns 500 with the request id', async (t) => {
		const consoleError = t.mock.method(console, 'error', () => undefined);
		const port = await startServer(t);

		const response = await fetch(
			`http://localhost:${port}/similar-articles-by-article`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-request-id': 'test-request-id',
				},
				body: JSON.stringify({ articleId: 'an-id' }),
			},
		);

		assert.equal(response.status, 500);
		assert.deepEqual(await response.json(), {
			error: 'Internal server error. Id: test-request-id',
		});
		const logged = JSON.parse(
			consoleError.mock.calls[0]?.arguments[0] as string,
		) as Record<string, unknown>;
		assert.equal(logged.requestId, 'test-request-id');
		assert.equal(logged.method, 'POST');
		assert.equal(logged.path, '/similar-articles-by-article');
		assert.equal(logged.message, 'Unhandled error');
	});
});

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
	});

	void it('returns the article for /articles/:id', async (t) => {
		const articleId = 'world/2026/jan/01/a-headline';
		const get = ({ id }: { id: string }) => {
			if (id === articleId) {
				return Promise.resolve({ body: { _source: article } });
			}
			return Promise.reject(new Error());
		};
		const port = await startServer(t, { get } as unknown as AOSSClient);

		const response = await fetch(
			`http://localhost:${port}/articles/${articleId}`,
		);

		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			id: articleId,
			headline: 'A headline',
		});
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
});

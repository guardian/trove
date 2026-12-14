import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ItemResponseSerde } from '@guardian/content-api-models/v1/itemResponse.js';
import { SearchResponseSerde } from '@guardian/content-api-models/v1/searchResponse.js';
import { backfillQuery, fetchBackfillPage, fetchContent } from './capi.ts';
import { sampleContent } from './testing/fixtures.ts';
import { encodeThrift } from './testing/thrift.ts';

void describe('fetchContent', () => {
	void it('requests thrift and decodes the item response', async (t) => {
		const body = encodeThrift(
			{ status: 'ok', userTier: 'internal', content: sampleContent },
			ItemResponseSerde,
		);
		const fetchMock = t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response(body)),
		);

		const content = await fetchContent(sampleContent.id, 'my-key');

		assert.equal(content?.id, sampleContent.id);
		const url = fetchMock.mock.calls[0]?.arguments[0] as URL;
		assert.equal(url.href.split('?')[0], sampleContent.apiUrl);
		assert.equal(url.searchParams.get('format'), 'thrift');
		assert.equal(url.searchParams.get('api-key'), 'my-key');
	});

	void it('always requests CAPI, whatever the ID', async (t) => {
		const fetchMock = t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response('gone', { status: 404 })),
		);
		for (const id of ['/evil.com/x', '@evil.com', '../../x', 'x?y=1#z']) {
			await fetchContent(id, 'my-key');
		}
		for (const call of fetchMock.mock.calls) {
			assert.equal(
				(call.arguments[0] as URL).origin,
				'https://content.guardianapis.com',
			);
		}
	});

	void it('returns undefined for content that no longer exists', async (t) => {
		t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response('gone', { status: 404 })),
		);
		assert.equal(await fetchContent(sampleContent.id, 'my-key'), undefined);
	});

	void it('throws on a non-2xx response', async (t) => {
		t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response('nope', { status: 500 })),
		);
		await assert.rejects(fetchContent(sampleContent.id, 'my-key'), /500/);
	});
});

void describe('backfillQuery', () => {
	void it('filters and orders by published date, newest first', () => {
		const query = backfillQuery({});

		assert.equal(query['use-date'], 'published');
		assert.equal(query['order-date'], 'published');
		assert.equal(query['order-by'], 'newest');
		assert.equal(query.format, 'thrift');
		assert.equal(query['page-size'], '200');
	});

	void it('only includes the dates that are given', () => {
		assert.equal('from-date' in backfillQuery({}), false);
		assert.equal('to-date' in backfillQuery({}), false);

		const query = backfillQuery({ oldestPublished: '2026-11-01' });
		assert.equal(query['from-date'], '2026-11-01');
		assert.equal('to-date' in query, false);

		assert.deepEqual(
			backfillQuery({
				oldestPublished: '2026-11-01',
				newestPublished: '2026-11-02',
			}),
			{
				...backfillQuery({}),
				'from-date': '2026-11-01',
				'to-date': '2026-11-02',
			},
		);
	});
});

void describe('fetchBackfillPage', () => {
	const query = { format: 'thrift', 'from-date': '2026-11-01' };
	const searchResponseBody = () =>
		encodeThrift(
			{
				status: 'ok',
				userTier: 'internal',
				total: 1,
				startIndex: 1,
				pageSize: 200,
				currentPage: 1,
				pages: 1,
				orderBy: 'newest',
				results: [sampleContent],
			},
			SearchResponseSerde,
		);

	const assertQuery = (url: URL) => {
		assert.equal(url.searchParams.get('api-key'), 'my-key');
		assert.equal(url.searchParams.get('format'), 'thrift');
		assert.equal(url.searchParams.get('from-date'), '2026-11-01');
	};

	void it('requests the first page of the query from /search', async (t) => {
		const fetchMock = t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response(searchResponseBody())),
		);

		const page = await fetchBackfillPage('my-key', query);

		assert.equal(page.results[0]?.id, sampleContent.id);
		const url = fetchMock.mock.calls[0]?.arguments[0] as URL;
		assert.equal(url.pathname, '/search');
		assertQuery(url);
	});

	void it('requests the next page after the cursor with the same query', async (t) => {
		const fetchMock = t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response(searchResponseBody())),
		);

		await fetchBackfillPage('my-key', query, 'world/2026/oct/30/last-seen');

		const url = fetchMock.mock.calls[0]?.arguments[0] as URL;
		assert.equal(url.pathname, '/content/world/2026/oct/30/last-seen/next');
		assertQuery(url);
	});

	void it('throws on a non-2xx response', async (t) => {
		t.mock.method(globalThis, 'fetch', () =>
			Promise.resolve(new Response('nope', { status: 500 })),
		);
		await assert.rejects(fetchBackfillPage('my-key', query, 'some/id'), /500/);
	});
});

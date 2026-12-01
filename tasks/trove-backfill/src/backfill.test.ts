import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Content } from '@guardian/content-api-models/v1/content.js';
import type { SearchResponse } from '@guardian/content-api-models/v1/searchResponse.js';
import { backfillPageSize } from 'shared/capi';
import type { UpdateEmbeddingEvent } from 'shared/embeddingEvent';
import { sampleContent } from 'shared/testing/fixtures';
import type { FetchPage } from './backfill.ts';
import { runBackfill } from './backfill.ts';

const searchResponse = (results: Content[]): SearchResponse => ({
	status: 'ok',
	userTier: 'internal',
	total: results.length,
	startIndex: 1,
	pageSize: backfillPageSize,
	currentPage: 1,
	pages: 1,
	orderBy: 'newest',
	results,
});

const contentPage = (prefix: string, size: number): Content[] =>
	Array.from({ length: size }, (_, i) => ({
		...sampleContent,
		id: `${prefix}/${i}`,
	}));

/** A fake CAPI that returns the given pages in order, recording the last seen ID it was asked for each time. */
const fakeCapi = (pages: Content[][]) => {
	const requestedAfter: Array<string | undefined> = [];
	const fetchPage: FetchPage = (lastSeenId) => {
		requestedAfter.push(lastSeenId);
		const page = pages[requestedAfter.length - 1];
		if (!page) {
			throw new Error('Requested more pages than expected');
		}
		return Promise.resolve(searchResponse(page));
	};
	return { fetchPage, requestedAfter };
};

const collectSent = () => {
	const sent: UpdateEmbeddingEvent[] = [];
	let sendCalls = 0;
	const sendEvents = (events: UpdateEmbeddingEvent[]) => {
		sendCalls++;
		sent.push(...events);
		return Promise.resolve();
	};
	return { sent, sendEvents, sendCalls: () => sendCalls };
};

void describe('runBackfill', () => {
	void it('pages through CAPI after the last seen ID until a page is not full', async () => {
		const first = contentPage('first', backfillPageSize);
		const second = contentPage('second', backfillPageSize);
		const last = contentPage('last', 3);
		const { fetchPage, requestedAfter } = fakeCapi([first, second, last]);
		const { sent, sendEvents } = collectSent();

		await runBackfill(fetchPage, sendEvents);

		assert.deepEqual(requestedAfter, [
			undefined,
			first.at(-1)?.id,
			second.at(-1)?.id,
		]);
		assert.equal(sent.length, backfillPageSize * 2 + 3);
		assert.ok(sent.every((e) => e.source === 'backfiller'));
	});

	void it('starts after the given ID', async () => {
		const { fetchPage, requestedAfter } = fakeCapi([contentPage('last', 1)]);

		await runBackfill(fetchPage, collectSent().sendEvents, 'some/start-id');

		assert.deepEqual(requestedAfter, ['some/start-id']);
	});

	void it('stops when CAPI returns an empty page', async () => {
		const first = contentPage('first', backfillPageSize);
		const { fetchPage, requestedAfter } = fakeCapi([first, []]);
		const { sent, sendEvents } = collectSent();

		await runBackfill(fetchPage, sendEvents);

		assert.equal(requestedAfter.length, 2);
		assert.equal(sent.length, backfillPageSize);
	});

	void it('skips content we do not embed and carries on paging', async () => {
		const first = contentPage('first', backfillPageSize).map((content) => ({
			...content,
			fields: { ...content.fields, headline: undefined },
		}));
		const { fetchPage, requestedAfter } = fakeCapi([
			first,
			contentPage('last', 1),
		]);
		const { sent, sendEvents, sendCalls } = collectSent();

		await runBackfill(fetchPage, sendEvents);

		assert.deepEqual(requestedAfter, [undefined, first.at(-1)?.id]);
		assert.equal(sendCalls(), 1);
		assert.deepEqual(
			sent.map((e) => e.payload.articleId),
			['last/0'],
		);
	});

	void it('throws rather than looping forever if the last seen ID does not advance', async () => {
		const page = contentPage('stuck', backfillPageSize);
		const { fetchPage } = fakeCapi([page, page, page]);

		await assert.rejects(
			runBackfill(fetchPage, collectSent().sendEvents),
			/last seen ID/,
		);
	});

	void it('stops without fetching more pages if sending fails', async () => {
		const { fetchPage, requestedAfter } = fakeCapi([
			contentPage('first', backfillPageSize),
			contentPage('last', 1),
		]);

		await assert.rejects(
			runBackfill(fetchPage, () => Promise.reject(new Error('SQS is down'))),
			/SQS is down/,
		);
		assert.equal(requestedAfter.length, 1);
	});
});

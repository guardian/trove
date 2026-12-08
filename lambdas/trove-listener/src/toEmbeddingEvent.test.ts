import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventType } from '@guardian/content-api-models/crier/event/v1/eventType.js';
import { ItemType } from '@guardian/content-api-models/crier/event/v1/itemType.js';
import { ContentType } from '@guardian/content-api-models/v1/contentType.js';
import { crierEvent, sampleContent } from 'shared/testing/fixtures';
import { toEmbeddingEvent } from './toEmbeddingEvent.ts';

const noFetch = () => Promise.reject(new Error('Unexpected CAPI fetch'));

void describe('toEmbeddingEvent', () => {
	void it('maps an update carrying content', async () => {
		const result = await toEmbeddingEvent(
			crierEvent({ payload: { kind: 'content', content: sampleContent } }),
			noFetch,
		);
		assert.equal(result?.eventType, 'update');
		assert.equal(result.source, 'listener');
		assert.equal(result.payload.articleId, sampleContent.id);
	});

	void it('fetches content for a retrievable update', async () => {
		const fetched: string[] = [];
		const result = await toEmbeddingEvent(
			crierEvent({
				eventType: EventType.RETRIEVABLEUPDATE,
				payload: {
					kind: 'retrievableContent',
					retrievableContent: {
						id: sampleContent.id,
						capiUrl: sampleContent.apiUrl,
					},
				},
			}),
			(capiUrl) => {
				fetched.push(capiUrl);
				return Promise.resolve(sampleContent);
			},
		);
		assert.deepStrictEqual(fetched, [sampleContent.apiUrl]);
		assert.equal(result?.eventType, 'update');
	});

	void it('ignores and traces liveblogs', async (t) => {
		const logs: unknown[][] = [];
		t.mock.method(console, 'log', (...args: unknown[]) => {
			logs.push(args);
		});
		const liveblog = { ...sampleContent, type: ContentType.LIVEBLOG };

		const result = await toEmbeddingEvent(
			crierEvent({ payload: { kind: 'content', content: liveblog } }),
			noFetch,
		);

		assert.equal(result, undefined);
		assert.deepEqual(logs, [
			[
				'Skipping liveblog content',
				{
					articleId: liveblog.id,
					eventType: EventType.UPDATE,
				},
			],
		]);
	});

	void it('maps a delete', async () => {
		const result = await toEmbeddingEvent(
			crierEvent({ eventType: EventType.DELETE }),
			noFetch,
		);
		assert.equal(result?.eventType, 'delete');
		assert.deepStrictEqual(result.payload, { articleId: sampleContent.id });
	});

	void it('ignores non-content items', async () => {
		const result = await toEmbeddingEvent(
			crierEvent({ itemType: ItemType.TAG, eventType: EventType.DELETE }),
			noFetch,
		);
		assert.equal(result, undefined);
	});
});

import { randomUUID } from 'node:crypto';
import type { Content } from '@guardian/content-api-models/v1/content.js';
import { ContentType } from '@guardian/content-api-models/v1/contentType.js';
import type { SearchResponse } from '@guardian/content-api-models/v1/searchResponse.js';
import { backfillPageSize } from 'shared/capi';
import { contentToPayload } from 'shared/contentToPayload';
import type { UpdateEmbeddingEvent } from 'shared/embeddingEvent';

/** Fetches the first page of the backfill query, or the page after `cursor` (the last seen CAPI ID). */
export type FetchPage = (cursor?: string) => Promise<SearchResponse>;
export type SendEvents = (events: UpdateEmbeddingEvent[]) => Promise<void>;

/** Sends the content we embed to the embedder, returning how many items were sent. */
async function processPage(
	results: Content[],
	sendEvents: SendEvents,
): Promise<number> {
	const events = results.flatMap((content): UpdateEmbeddingEvent[] => {
		if (content.type === ContentType.LIVEBLOG) {
			console.log(`Skipping ${content.id} (type LIVEBLOG)`);
			return [];
		}
		const payload = contentToPayload(content);
		if (!payload) {
			console.log(`Skipping ${content.id} (type ${ContentType[content.type]})`);
			return [];
		}
		return [
			{
				embeddingEventId: randomUUID(),
				source: 'backfiller',
				eventType: 'update',
				payload,
			},
		];
	});

	if (events.length > 0) {
		await sendEvents(events);
	}
	return events.length;
}

/**
 * Pages through the backfill query, sending the content we embed to the embedder, until CAPI returns a page that
 * isn't full. Starts from the first page, or after `startCursor` if given.
 */
export async function runBackfill(
	fetchPage: FetchPage,
	sendEvents: SendEvents,
	startCursor?: string,
): Promise<void> {
	let cursor = startCursor;
	let pageNumber = 0;
	let totalSent = 0;
	let totalSkipped = 0;
	let shouldContinue = true;

	while (shouldContinue) {
		const { results, total } = await fetchPage(cursor);
		if (pageNumber === 0) {
			console.log(`CAPI has ${total} items to backfill`);
		}

		const sent = await processPage(results, sendEvents);
		totalSent += sent;
		totalSkipped += results.length - sent;

		const endOfCurrentPage = results.at(-1)?.id;
		shouldContinue = results.length === backfillPageSize;
		if (shouldContinue && endOfCurrentPage === cursor) {
			throw new Error(
				`CAPI returned a page ending with the cursor ${cursor}, stopping to avoid looping forever`,
			);
		}
		cursor = endOfCurrentPage ?? cursor;

		console.log(
			`Page ${pageNumber + 1}: sent ${sent} of ${results.length} items (${totalSent} sent, ${totalSkipped} skipped in total). Cursor: ${cursor}`,
		);
		pageNumber++;
	}

	console.log(
		`Backfill complete: ${pageNumber} pages, ${totalSent} items sent, ${totalSkipped} skipped`,
	);
}

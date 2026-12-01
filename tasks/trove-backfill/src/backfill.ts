import { randomUUID } from 'node:crypto';
import type { Content } from '@guardian/content-api-models/v1/content.js';
import { ContentType } from '@guardian/content-api-models/v1/contentType.js';
import type { SearchResponse } from '@guardian/content-api-models/v1/searchResponse.js';
import { backfillPageSize } from 'shared/capi';
import { contentToPayload } from 'shared/contentToPayload';
import type { UpdateEmbeddingEvent } from 'shared/embeddingEvent';

/** Fetches the first page of the backfill query, or the page after `lastSeenId`. */
export type FetchPage = (lastSeenId?: string) => Promise<SearchResponse>;
export type SendEvents = (events: UpdateEmbeddingEvent[]) => Promise<void>;

/** Sends the content we embed to the embedder, returning how many items were sent. */
async function processPage(
	results: Content[],
	sendEvents: SendEvents,
): Promise<number> {
	const events = results.flatMap((content): UpdateEmbeddingEvent[] => {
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
 * isn't full. Starts from the first page, or after `startAfterId` if given.
 *
 * Each page is sent before moving on to the next, so the last seen ID logged after each page is safe to resume from.
 */
export async function runBackfill(
	fetchPage: FetchPage,
	sendEvents: SendEvents,
	startAfterId?: string,
): Promise<void> {
	let lastSeenId = startAfterId;
	let pageNumber = 0;
	let totalSent = 0;
	let totalSkipped = 0;

	for (;;) {
		const { results, total } = await fetchPage(lastSeenId);
		pageNumber++;
		if (pageNumber === 1) {
			console.log(`CAPI has ${total} items to backfill`);
		}

		const sent = await processPage(results, sendEvents);
		totalSent += sent;
		totalSkipped += results.length - sent;

		const pageLastId = results.at(-1)?.id;
		console.log(
			`Page ${pageNumber}: sent ${sent} of ${results.length} items (${totalSent} sent, ${totalSkipped} skipped in total). Last seen ID: ${pageLastId ?? lastSeenId}`,
		);

		if (results.length < backfillPageSize || !pageLastId) {
			break;
		}
		if (pageLastId === lastSeenId) {
			throw new Error(
				`CAPI returned a page ending with the last seen ID ${lastSeenId}, stopping to avoid looping forever`,
			);
		}
		lastSeenId = pageLastId;
	}

	console.log(
		`Backfill complete: ${pageNumber} pages, ${totalSent} items sent, ${totalSkipped} skipped`,
	);
}

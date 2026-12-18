import type { Content } from '@guardian/content-api-models/v1/content.js';
import { ItemResponseSerde } from '@guardian/content-api-models/v1/itemResponse.js';
import type { SearchResponse } from '@guardian/content-api-models/v1/searchResponse.js';
import { SearchResponseSerde } from '@guardian/content-api-models/v1/searchResponse.js';
import { decodeThrift } from './thrift.ts';

const capiBaseUrl = 'https://content.guardianapis.com';

/** The params needed to build an embedding payload from CAPI content. */
const contentParams = {
	format: 'thrift',
	'show-fields': [
		'headline',
		'standfirst',
		'byline',
		'bodyText',
		'internalRevision',
		'wordcount',
		'firstPublicationDate',
	].join(','),
	'show-tags': 'keyword,tone',
};

/** The number of items per backfill page. CAPI's maximum. */
export const backfillPageSize = 200;

/** An optional range of published dates (`YYYY-MM-DD`, inclusive) to backfill, working back from the newest. */
export interface BackfillDateRange {
	newestPublished?: string;
	oldestPublished?: string;
}

/**
 * Builds the backfill query. It must stay the same for a whole backfill run, as `/next` continues from the last seen
 * item using the same ordering. Newest first by published date, so a partial run has already embedded the most
 * recently published content. Without `newestPublished` it starts from now, and without `oldestPublished` it goes
 * back to the oldest content.
 */
export function backfillQuery({
	newestPublished,
	oldestPublished,
}: BackfillDateRange): Record<string, string> {
	return {
		...contentParams,
		'order-by': 'newest',
		'use-date': 'published',
		'order-date': 'published',
		type: 'article|liveblog',
		'page-size': String(backfillPageSize),
		...(oldestPublished && { 'from-date': oldestPublished }),
		...(newestPublished && { 'to-date': newestPublished }),
	};
}

/** Fetches a single item from CAPI, with the fields and tags needed to build an embedding payload. */
export async function fetchContent(
	id: string,
	apiKey: string,
): Promise<Content | undefined> {
	// Built from the ID rather than Crier's capiUrl, so a tampered event can't send our API key to another host.
	// Setting pathname can't change the host, unlike resolving a relative URL (e.g. `//evil.com`).
	const url = new URL(capiBaseUrl);
	url.pathname = `/${id}`;
	url.search = new URLSearchParams({
		...contentParams,
		'api-key': apiKey,
	}).toString();

	const response = await fetch(url);
	// The content may have been taken down since the Crier event
	if (response.status === 404) {
		console.warn('CAPI returned 404, content not found', { id });
		return undefined;
	}
	if (!response.ok) {
		throw new Error(
			`CAPI request for ${id} failed with status ${response.status}`,
		);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	return decodeThrift(bytes, ItemResponseSerde).content;
}

/**
 * Fetches a page of the backfill query. The first page comes from `/search`. Each later page comes from
 * `/content/{cursor}/next` with the same query, where the cursor is the ID of the last seen item.
 */
export async function fetchBackfillPage(
	apiKey: string,
	query: Record<string, string>,
	cursor?: string,
): Promise<SearchResponse> {
	const path = cursor ? `/content/${cursor}/next` : '/search';
	// Built without the API key so it's safe to log
	console.log(
		`Requesting CAPI ${path}?${new URLSearchParams(query).toString()}`,
	);

	const url = new URL(path, capiBaseUrl);
	url.search = new URLSearchParams({
		...query,
		'api-key': apiKey,
	}).toString();

	const response = await fetch(url);
	console.log(
		`CAPI responded with status ${response.status}, content-type ${response.headers.get('content-type')}`,
	);
	if (!response.ok) {
		throw new Error(
			`CAPI request for ${path} failed with status ${response.status}: ${await response.text()}`,
		);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	console.log(`CAPI response body is ${bytes.length} bytes`);
	const searchResponse = decodeThrift(bytes, SearchResponseSerde);
	const { results, ...metadata } = searchResponse;
	console.log(
		`Decoded CAPI response: ${JSON.stringify({ ...metadata, resultCount: results.length })}`,
	);
	return searchResponse;
}

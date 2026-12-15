import { getSsmParameter } from 'shared/ssm';
import { config } from './config.ts';

type CapiInfo = { thumbnail?: string; webUrl: string };
const cache = new Map<string, CapiInfo>();
let keyPromise: Promise<string | undefined> | undefined;

const capiKey = () => {
	keyPromise ??= process.env.CAPI_KEY
		? Promise.resolve(process.env.CAPI_KEY)
		: getSsmParameter(config.capiKeyParameter).catch((error: unknown) => {
				console.warn('No CAPI key, thumbnails disabled', error);
				return undefined;
			});
	return keyPromise;
};

export const capiAvailable = async () => Boolean(await capiKey());

/** Up to 50 ids per CAPI search, fewer if they're long, as CAPI refuses long URLs. */
function batchIds(ids: string[], maxLength = 2_000): string[][] {
	const batches: string[][] = [];
	let batch: string[] = [];
	let length = 0;
	for (const id of ids) {
		if (
			batch.length &&
			(batch.length === 50 || length + id.length > maxLength)
		) {
			batches.push(batch);
			batch = [];
			length = 0;
		}
		batch.push(id);
		length += id.length + 1;
	}
	if (batch.length) {
		batches.push(batch);
	}
	return batches;
}

/** Thumbnails aren't in the index, so they're fetched from CAPI for display only, in batches. */
export async function capiInfo(
	ids: string[],
): Promise<Record<string, CapiInfo>> {
	const key = await capiKey();
	const missing = [...new Set(ids)].filter((id) => !cache.has(id));
	if (key) {
		for (const batch of batchIds(missing)) {
			const url = new URL('https://content.guardianapis.com/search');
			url.searchParams.set('ids', batch.join(','));
			url.searchParams.set('show-fields', 'thumbnail');
			url.searchParams.set('page-size', '50');
			url.searchParams.set('api-key', key);
			try {
				const response = await fetch(url);
				const json = (await response.json()) as {
					response?: {
						results?: Array<{
							id: string;
							webUrl: string;
							fields?: { thumbnail?: string };
						}>;
					};
				};
				for (const r of json.response?.results ?? []) {
					cache.set(r.id, { thumbnail: r.fields?.thumbnail, webUrl: r.webUrl });
				}
			} catch (error) {
				console.warn('CAPI thumbnail lookup failed', error);
			}
			for (const id of batch) {
				if (!cache.has(id)) {
					cache.set(id, { webUrl: `https://www.theguardian.com/${id}` });
				}
			}
		}
	}
	return Object.fromEntries(
		ids.map((id) => [
			id,
			cache.get(id) ?? { webUrl: `https://www.theguardian.com/${id}` },
		]),
	);
}

const lookups = new Map<string, Promise<unknown[]>>();

export type CapiSearchResult = {
	id: string;
	headline: string;
	standfirst?: string;
	byline?: string;
	sectionId?: string;
	pillarId?: string;
	articleType: string;
	webPublicationDate?: string;
	thumbnail?: string;
	webUrl: string;
};

type CapiSearchItem = {
	id: string;
	type: string;
	sectionId?: string;
	pillarId?: string;
	webTitle: string;
	webUrl: string;
	webPublicationDate?: string;
	fields?: {
		headline?: string;
		standfirst?: string;
		byline?: string;
		thumbnail?: string;
	};
};

/**
 * CAPI's own search, the status quo for searching Guardian content. `request` is the URL without the key, for logs;
 * `url` has it, so the local UI can open the raw response.
 */
export async function capiSearch(
	params: Record<string, string>,
	size: number,
): Promise<{
	results: CapiSearchResult[];
	total: number;
	request?: string;
	url?: string;
	params: Record<string, string>;
	rttMs: number;
}> {
	const key = await capiKey();
	if (!key) {
		throw new Error('CAPI search needs a CAPI key');
	}
	const url = new URL('/search', 'https://content.guardianapis.com');
	const all = {
		...params,
		'page-size': String(Math.min(size, 200)),
		'show-fields': 'headline,standfirst,byline,thumbnail',
	};
	Object.entries(all).forEach(([k, v]) => url.searchParams.set(k, v));
	const request = decodeURIComponent(url.toString());
	url.searchParams.set('api-key', key);
	const start = performance.now();
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`CAPI search failed: ${response.status}`);
	}
	const json = (await response.json()) as {
		response?: { total?: number; results?: CapiSearchItem[] };
	};
	const results = (json.response?.results ?? []).map((r) => {
		cache.set(r.id, { thumbnail: r.fields?.thumbnail, webUrl: r.webUrl });
		return {
			id: r.id,
			headline: r.fields?.headline ?? r.webTitle,
			standfirst: r.fields?.standfirst,
			byline: r.fields?.byline,
			sectionId: r.sectionId,
			pillarId: r.pillarId,
			articleType: r.type,
			webPublicationDate: r.webPublicationDate,
			thumbnail: r.fields?.thumbnail,
			webUrl: r.webUrl,
		};
	});
	return {
		results,
		total: json.response?.total ?? 0,
		request,
		url: url.toString(),
		params: all,
		rttMs: performance.now() - start,
	};
}

/** CAPI `results` for a path such as `/tags`, or none without a key. Cached, as typeahead repeats itself. */
export async function capiResults(
	path: string,
	params: Record<string, string>,
): Promise<unknown[] | undefined> {
	const key = await capiKey();
	if (!key) {
		return undefined;
	}
	const url = new URL(path, 'https://content.guardianapis.com');
	Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
	const cacheKey = url.toString();
	url.searchParams.set('api-key', key);
	let lookup = lookups.get(cacheKey);
	if (!lookup) {
		lookup = fetch(url).then(async (response) => {
			if (!response.ok) {
				throw new Error(`CAPI ${path} failed: ${response.status}`);
			}
			const json = (await response.json()) as {
				response?: { results?: unknown[] };
			};
			return json.response?.results ?? [];
		});
		lookups.set(cacheKey, lookup);
		lookup.catch(() => lookups.delete(cacheKey));
		if (lookups.size > 2000) {
			lookups.delete(lookups.keys().next().value!);
		}
	}
	return lookup;
}

/** Downloads an image for Marengo, only from the Guardian's image hosts or a data URL. */
export async function fetchImageBase64(url: string): Promise<string> {
	if (url.startsWith('data:')) {
		return url.slice(url.indexOf(',') + 1);
	}
	const { hostname } = new URL(url);
	if (
		!/(^|\.)(guim\.co\.uk|guardian\.co\.uk|theguardian\.com)$/.test(hostname)
	) {
		throw new Error('Only Guardian-hosted images can be fetched by URL');
	}
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Image fetch failed: ${response.status}`);
	}
	return Buffer.from(await response.arrayBuffer()).toString('base64');
}

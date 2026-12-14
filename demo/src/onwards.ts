import { type EmbeddedField, embeddedFields } from './config.ts';
import { search } from './os.ts';
import { article, toDoc, vectorOf } from './search.ts';
import { cosine } from './vec.ts';

/**
 * What theguardian.com shows as the first onward container under an article.
 *
 * It replays dotcom-rendering's decision tree (`OnwardsUpper.island.tsx` and the story package in the article layouts)
 * against the same public endpoints the website uses: the article's DCR JSON from theguardian.com, then frontend's
 * onward endpoints on api.nextgen.guardianapps.co.uk. It assumes a non-ad-free reader in the UK edition.
 */

const site = 'https://www.theguardian.com';
const ajaxUrl = 'https://api.nextgen.guardianapps.co.uk';
/** DCR's FetchOnwardsData limit for the first onward container */
const limit = 8;

/** Copied from DCR's ALLOWED_TAGS, itself a copy from frontend. Order matters: first match wins. */
const popularTags = [
	'sport/cricket',
	'sport/rugby-union',
	'sport/rugbyleague',
	'sport/formulaone',
	'sport/tennis',
	'sport/cycling',
	'sport/motorsports',
	'sport/golf',
	'sport/horse-racing',
	'sport/boxing',
	'sport/us-sport',
	'sport/australia-sport',
	'football/championsleague',
	'football/premierleague',
	'football/championship',
	'football/europeanfootball',
	'football/world-cup-2014',
	'football/manchester-united',
	'football/chelsea',
	'football/arsenal',
	'football/manchestercity',
	'football/tottenham-hotspur',
	'football/liverpool',
];

type Trail = {
	url: string;
	headline?: string;
	linkText?: string;
	image?: string;
	webPublicationDate?: string;
	pillar?: string;
	isPaidContent?: boolean;
};

type OnwardsResponse = {
	heading?: string;
	displayname?: string;
	trails?: Trail[];
};

type DcrArticle = {
	webURL: string;
	pageId: string;
	contentType: string;
	hasRelated: boolean;
	hasStoryPackage: boolean;
	storyPackage?: { heading: string; trails: Trail[] };
	tags: Array<{ id: string; type: string }>;
	config: {
		showRelatedContent?: boolean;
		isPaidContent?: boolean;
		keywordIds?: string;
		shortUrlId?: string;
	};
};

export type OnwardsSource =
	| 'more-on-this-story'
	| 'series'
	| 'related-content'
	| 'related-stories'
	| 'none';

const getJson = async <T>(url: string): Promise<T> => {
	const response = await fetch(url, {
		headers: { accept: 'application/json' },
	});
	if (!response.ok) {
		throw new Error(`${response.status} from ${url}`);
	}
	return (await response.json()) as T;
};

const idOf = (url: string) => new URL(url, site).pathname.replace(/^\//, '');

/** Which onward container DCR would fetch, and from where. */
const decide = (
	a: DcrArticle,
): { source: OnwardsSource; reason: string; url?: string } => {
	const { config } = a;
	const isPaid = Boolean(config.isPaidContent);
	if (config.showRelatedContent === false) {
		return {
			source: 'none',
			reason: 'Related content is turned off for this article',
		};
	}
	if (a.hasStoryPackage && a.storyPackage) {
		return {
			source: 'more-on-this-story',
			reason: 'The article is in a story package curated by editors',
		};
	}
	const seriesTag = a.tags.find(
		(t) => t.type === 'Series' || t.type === 'Blog',
	);
	if (seriesTag) {
		return {
			source: 'series',
			reason: `Latest in the article's series, ${seriesTag.id}`,
			url: `${ajaxUrl}/series/${seriesTag.id}.json?dcr&shortUrl=${encodeURIComponent(config.shortUrlId ?? '')}`,
		};
	}
	if (!a.hasRelated) {
		return { source: 'none', reason: 'CAPI has no related content for it' };
	}
	const keywordIds = (config.keywordIds ?? '').split(',');
	const tag = isPaid
		? keywordIds[0]
		: popularTags.find((t) => keywordIds.includes(t));
	if (tag) {
		const exclude = [
			...(isPaid ? [] : ['tone/advertisement-features']),
			...(['video', 'interactive'].includes(a.contentType.toLowerCase())
				? ['guardian-professional/guardian-professional']
				: []),
		];
		return {
			source: 'related-content',
			reason: `Most read in ${tag}, by Ophan page views`,
			url: `${ajaxUrl}/popular-in-tag/${tag}.json?dcr=true${exclude.map((t) => `&exclude-tag=${t}`).join('')}`,
		};
	}
	return {
		source: 'related-stories',
		reason: "CAPI's related content (show-related), newest first",
		url: `${ajaxUrl}/related/${a.pageId}.json?dcr=true`,
	};
};

export async function guardianRelated(id: string) {
	const start = performance.now();
	const a = await getJson<DcrArticle>(`${site}/${id}.json?dcr`);
	const decision = decide(a);
	let heading: string | undefined;
	let trails: Trail[] = [];
	if (decision.source === 'more-on-this-story') {
		heading = a.storyPackage?.heading;
		trails = a.storyPackage?.trails ?? [];
	} else if (decision.url) {
		const r = await getJson<OnwardsResponse>(decision.url).catch(
			(error: unknown) => {
				// Frontend answers 404 when there's nothing to show
				if (error instanceof Error && error.message.startsWith('404')) {
					return {} as OnwardsResponse;
				}
				throw error;
			},
		);
		heading = r.heading ?? r.displayname;
		trails = r.trails ?? [];
	}
	// DCR drops the article itself from every onward container, then caps fetched ones
	trails = trails
		.filter((t) => idOf(t.url) !== idOf(a.webURL))
		.slice(0, decision.url ? limit : undefined);
	const ids = trails.map((t) => idOf(t.url));

	// What the index knows about Guardian's picks, and how close they are to the article in each embedding
	const [source, indexed] = await Promise.all([
		article(id),
		ids.length
			? search('Guardian related: indexed?', {
					size: ids.length,
					query: { ids: { values: ids } },
				})
			: undefined,
	]);
	const byId = new Map(indexed?.hits.map((h) => [h._id, h._source]));
	const results = trails.map((t, i) => {
		const docId = ids[i]!;
		const s = byId.get(docId);
		const cosines: Partial<Record<EmbeddedField, number>> = {};
		for (const f of embeddedFields) {
			const from = source?.vectors[f];
			const to = vectorOf(s, f);
			if (from && to) {
				cosines[f] = cosine(from, to);
			}
		}
		const doc = toDoc(docId, s);
		return {
			...doc,
			headline: s ? doc.headline : (t.headline ?? t.linkText ?? docId),
			webPublicationDate: doc.webPublicationDate ?? t.webPublicationDate,
			pillarId:
				doc.pillarId ??
				(t.pillar
					? `pillar/${t.pillar === 'culture' ? 'arts' : t.pillar}`
					: undefined),
			thumbnail: t.image,
			rank: i + 1,
			inIndex: Boolean(s),
			cosines,
		};
	});
	return {
		...decision,
		heading,
		results,
		traces: indexed
			? [
					{
						label: 'Guardian related: indexed?',
						request: indexed.request,
						tookMs: indexed.tookMs,
						rttMs: indexed.rttMs,
						hits: indexed.hits.length,
					},
				]
			: [],
		timings: { total: performance.now() - start },
	};
}

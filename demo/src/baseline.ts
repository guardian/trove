import { capiSearch } from './capi.ts';
import {
	filterField,
	type Filters,
	type KeywordFilter,
	type RangeFilter,
} from './filters.ts';
import { count, search } from './os.ts';
import {
	lexical,
	lexicalBody,
	mergeSettings,
	type RequestTrace,
} from './search.ts';
import { jaccard, rbo } from './vec.ts';

/**
 * The status quo: the same query on CAPI's own search, restricted to what Trove has ingested, so the
 * comparison is fair. Plus a check of how closely CAPI's ranking matches BM25 in Trove's OpenSearch.
 */

export type Coverage = {
	/** Start of the first day of the contiguous, backfilled span of publication dates */
	from: string;
	/** The newest publication date in the index */
	to: string;
	/** Article types that make up a meaningful share of the index */
	types: string[];
	/** Articles in the span, of the whole index */
	articlesInRange: number;
	total: number;
	/** Days the stray articles outside the span (live updates to old content) are spread over */
	strayDays: number;
};

export type DayBucket = { day: string; count: number };
export type TypeBucket = { type: string; count: number };

/** A day is backfilled if it has at least this share of the median day's articles. */
const denseShare = 0.2;
/** Tolerates a few thin days (e.g. today, so far) inside the span. */
const maxGapDays = 3;
/** Types below this share of the index (e.g. a few leftover liveblogs) would make CAPI unfairly broad. */
const minTypeShare = 0.01;

const dayMs = 86_400_000;

/**
 * The newest contiguous run of well-populated days. Live updates to old articles leave single articles
 * scattered back over years, so the index's min date would let CAPI return far more than Trove has.
 */
export function coverageFrom(
	days: DayBucket[],
	types: TypeBucket[],
	maxDate: string,
): Coverage | undefined {
	const total = types.reduce((sum, t) => sum + t.count, 0);
	if (!days.length || !total) {
		return undefined;
	}
	const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
	const counts = sorted.map((d) => d.count).sort((a, b) => a - b);
	const threshold = Math.max(
		1,
		counts[Math.floor(counts.length / 2)]! * denseShare,
	);
	let from = sorted.at(-1)!.day;
	let lastDense = Date.parse(from);
	for (let i = sorted.length - 1; i >= 0; i--) {
		const d = sorted[i]!;
		const t = Date.parse(d.day);
		if (d.count < threshold) {
			if ((lastDense - t) / dayMs > maxGapDays) {
				break;
			}
			continue;
		}
		if ((lastDense - t) / dayMs > maxGapDays + 1) {
			break;
		}
		from = d.day;
		lastDense = t;
	}
	const inRange = sorted.filter((d) => d.day >= from);
	return {
		from: `${from}T00:00:00Z`,
		to: maxDate,
		types: types
			.filter((t) => t.count / total >= minTypeShare)
			.map((t) => t.type),
		articlesInRange: inRange.reduce((sum, d) => sum + d.count, 0),
		total,
		strayDays: sorted.length - inRange.length,
	};
}

let cached: { at: number; coverage: Promise<Coverage | undefined> } | undefined;
const coverageTtlMs = 10 * 60_000;

/** What Trove has ingested, from the index itself. Cached, as it only moves with backfills. */
export function coverage(): Promise<Coverage | undefined> {
	if (!cached || Date.now() - cached.at > coverageTtlMs) {
		const promise = search('Ingested coverage', {
			size: 0,
			aggs: {
				max: { max: { field: 'webPublicationDate' } },
				types: { terms: { field: 'articleType', size: 20 } },
				days: {
					date_histogram: {
						field: 'webPublicationDate',
						calendar_interval: 'day',
						min_doc_count: 1,
					},
				},
			},
		}).then((r) => {
			const aggs = r.aggregations as {
				max: { value_as_string?: string };
				types: { buckets: Array<{ key: string; doc_count: number }> };
				days: {
					buckets: Array<{ key_as_string: string; doc_count: number }>;
				};
			};
			return coverageFrom(
				aggs.days.buckets.map((b) => ({
					day: b.key_as_string.slice(0, 10),
					count: b.doc_count,
				})),
				aggs.types.buckets.map((b) => ({ type: b.key, count: b.doc_count })),
				aggs.max.value_as_string ?? new Date().toISOString(),
			);
		});
		cached = { at: Date.now(), coverage: promise };
		promise.catch(() => (cached = undefined));
	}
	return cached.coverage;
}

const strings = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [])
		.filter((v): v is string => typeof v === 'string')
		.map((v) => v.trim())
		.filter(Boolean);

/** A plain date as an upper bound covers the whole day, as in Trove's filters. */
const toInstant = (value: string | number | undefined, upper: boolean) => {
	if (value === undefined || value === '') {
		return undefined;
	}
	const s = String(value);
	return s.length === 10
		? `${s}T${upper ? '23:59:59.999' : '00:00:00'}Z`
		: new Date(s).toISOString();
};

/** CAPI's AND (`,`) of ORs (`|`) and negations (`-x`). */
const keywordParam = (f: KeywordFilter, multiValued: boolean): string[] => {
	const include = strings(f.include);
	const parts = [
		...(include.length
			? f.all && multiValued
				? include
				: [include.join('|')]
			: []),
		...strings(f.exclude).map((x) => `-${x}`),
	];
	return parts;
};

/**
 * CAPI search params for the ingested coverage and as many of Trove's filters as CAPI can express. The rest are
 * listed, so the UI can say which filters only apply to Trove.
 */
export function capiParams(
	text: string,
	cov: Coverage,
	filters: Filters = {},
): { params: Record<string, string>; unapplied: string[]; empty: boolean } {
	const unapplied: string[] = [];
	let from = cov.from;
	let to = cov.to;
	let types = cov.types;
	const tags: string[] = [];
	const sections: string[] = [];
	for (const [path, value] of Object.entries(filters.fields ?? {})) {
		const field = filterField(path);
		const label = field?.label ?? path;
		if (path === 'webPublicationDate') {
			const r = value as RangeFilter;
			const gte = toInstant(r.gte, false);
			const lte = toInstant(r.lte, true);
			if (gte && Date.parse(gte) > Date.parse(from)) {
				from = gte;
			}
			if (lte && Date.parse(lte) < Date.parse(to)) {
				to = lte;
			}
		} else if (path === 'articleType') {
			const k = value as KeywordFilter;
			const include = strings(k.include);
			const exclude = strings(k.exclude);
			types = types.filter(
				(t) => (!include.length || include.includes(t)) && !exclude.includes(t),
			);
		} else if (path === 'sectionId') {
			sections.push(...keywordParam(value as KeywordFilter, false));
		} else if (path === 'keywordTagIds' || path === 'toneTagIds') {
			tags.push(...keywordParam(value as KeywordFilter, true));
		} else {
			unapplied.push(label);
		}
	}
	for (const path of Object.keys(filters.exists ?? {})) {
		unapplied.push(`${filterField(path)?.label ?? path} present/missing`);
	}
	return {
		params: {
			q: text,
			type: types.join('|'),
			'use-date': 'published',
			'from-date': from,
			'to-date': to,
			'order-by': 'relevance',
			...(sections.length ? { section: sections.join(',') } : {}),
			...(tags.length ? { tag: tags.join(',') } : {}),
		},
		unapplied,
		empty: !types.length || Date.parse(from) > Date.parse(to),
	};
}

/** CAPI's results for the query, alongside BM25 in Trove with the same filters, and which CAPI results Trove has. */
export async function baseline(params: {
	text?: string;
	settings?: unknown;
	filters?: Filters;
}) {
	const start = performance.now();
	const text = params.text?.trim();
	if (!text) {
		throw new Error('CAPI search needs text');
	}
	const s = mergeSettings(params.settings);
	const traces: RequestTrace[] = [];
	const cov = await coverage();
	if (!cov) {
		throw new Error('The index is empty, so there is nothing to compare');
	}
	const {
		params: capi,
		unapplied,
		empty,
	} = capiParams(text, cov, params.filters);
	const filters = params.filters ?? {};
	const [capiResult, bm25, bm25Total] = await Promise.all([
		empty
			? {
					results: [],
					total: 0,
					params: capi,
					rttMs: 0,
					request: undefined,
					url: undefined,
				}
			: capiSearch(capi, s.size),
		lexical('Baseline: BM25', text, s, filters, s.size),
		// _search totals stop at 10,000, so count the matches exactly to compare with CAPI's total
		count(
			'Baseline: BM25 matches',
			lexicalBody(text, s, filters, 0).query,
		).catch(() => undefined),
	]);
	if (capiResult.request) {
		traces.push({
			label: 'CAPI search',
			request: capiResult.request,
			rttMs: capiResult.rttMs,
			total: capiResult.total,
			hits: capiResult.results.length,
		});
	}
	traces.push(bm25.trace);
	const capiIds = capiResult.results.map((r) => r.id);
	const indexed = capiIds.length
		? await search('Baseline: indexed?', {
				size: capiIds.length,
				_source: false,
				query: { ids: { values: capiIds } },
			})
		: undefined;
	if (indexed) {
		traces.push({
			label: 'Baseline: indexed?',
			request: indexed.request,
			tookMs: indexed.tookMs,
			rttMs: indexed.rttMs,
			hits: indexed.hits.length,
		});
	}
	const inIndex = new Set(indexed?.hits.map((h) => h._id));
	const bm25Ids = bm25.ranked.map((r) => r.hit._id);
	const bm25Rank = new Map(bm25Ids.map((id, i) => [id, i + 1]));
	return {
		coverage: cov,
		unapplied,
		params: capiResult.params,
		url: capiResult.url,
		total: capiResult.total,
		results: capiResult.results.map((r, i) => ({
			...r,
			rank: i + 1,
			inIndex: inIndex.has(r.id),
			bm25Rank: bm25Rank.get(r.id),
		})),
		bm25: {
			ids: bm25Ids,
			total: bm25Total ?? bm25.trace.total,
			shared: capiIds.filter((id) => bm25Rank.has(id)).length,
			jaccard: jaccard(capiIds, bm25Ids),
			rbo: rbo(capiIds, bm25Ids),
		},
		indexed: inIndex.size,
		traces,
		timings: { total: performance.now() - start },
	};
}

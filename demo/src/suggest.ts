import { capiResults } from './capi.ts';
import { type FilterField, filterField } from './filters.ts';
import { search } from './os.ts';

export type Suggestion = {
	value: string;
	label?: string;
	detail?: string;
	/** Documents in the index with this value */
	count?: number;
};

const LIMIT = 20;

/** Escapes a string for a Lucene regular expression, as used by a terms aggregation's `include`. */
const regexLiteral = (s: string) =>
	s.replace(/[.?+*|{}[\]()"\\#@&<>~]/g, '\\$&');

type Buckets = { buckets: Array<{ key: string; doc_count: number }> };

/** The most common values of a keyword field in the index, optionally containing `q`. */
async function fromIndex(field: FilterField, q: string): Promise<Suggestion[]> {
	const r = await search(`Suggest: ${field.path}`, {
		size: 0,
		aggs: {
			values: {
				terms: {
					field: field.path,
					size: LIMIT,
					...(q ? { include: `.*${regexLiteral(q.toLowerCase())}.*` } : {}),
				},
			},
		},
	});
	return (
		(r.aggregations?.values as Buckets | undefined)?.buckets.map((b) => ({
			value: b.key,
			count: b.doc_count,
		})) ?? []
	);
}

/** How many documents in the index have each value. */
async function counts(field: FilterField, values: string[]) {
	if (!values.length) {
		return new Map<string, number>();
	}
	const r = await search(`Suggest: ${field.path} counts`, {
		size: 0,
		aggs: {
			values: {
				terms: { field: field.path, size: values.length, include: values },
			},
		},
	});
	return new Map(
		(r.aggregations?.values as Buckets | undefined)?.buckets.map((b) => [
			b.key,
			b.doc_count,
		]),
	);
}

type CapiItem = {
	id: string;
	webTitle: string;
	sectionName?: string;
	type?: string;
};

async function fromCapi(
	field: FilterField,
	q: string,
): Promise<Suggestion[] | undefined> {
	const source = field.suggest;
	const results =
		source === 'sections'
			? await capiResults('/sections', { q })
			: source === 'contributors'
				? await capiResults('/tags', {
						q,
						type: 'contributor',
						'page-size': String(LIMIT),
					})
				: source?.startsWith('tags:')
					? await capiResults('/tags', {
							q,
							type: source.slice('tags:'.length),
							'page-size': String(LIMIT),
						})
					: undefined;
	if (!results) {
		return undefined;
	}
	const items = (results as CapiItem[]).slice(0, LIMIT);
	if (field.kind !== 'keyword') {
		// A text field such as byline: suggest the name as a phrase to match
		return items.map((x) => ({
			value: `"${x.webTitle}"`,
			label: x.webTitle,
			detail: x.id,
		}));
	}
	const n = await counts(
		field,
		items.map((x) => x.id),
	);
	return items
		.map((x) => ({
			value: x.id,
			label: x.webTitle,
			detail: x.sectionName ?? x.id,
			count: n.get(x.id) ?? 0,
		}))
		.sort((a, b) => b.count - a.count);
}

/** Typeahead for a filter field: CAPI's sections and tags where there are some, otherwise what's in the index. */
export async function suggest(params: Record<string, unknown>) {
	const path = typeof params.field === 'string' ? params.field : '';
	const q = typeof params.q === 'string' ? params.q.trim() : '';
	const field = filterField(path);
	if (!field) {
		throw new Error(`Unknown filter field "${path}"`);
	}
	if (field.options) {
		const n = await counts(field, field.options);
		return {
			source: 'schema',
			items: field.options
				.filter((o) => o.includes(q.toLowerCase()))
				.map((value) => ({ value, count: n.get(value) ?? 0 })),
		};
	}
	if (q && field.suggest && field.suggest !== 'index') {
		try {
			const items = await fromCapi(field, q);
			if (items) {
				return { source: 'capi', items };
			}
		} catch (error) {
			console.warn(`CAPI suggestions for ${path} failed`, error);
		}
	}
	if (field.kind !== 'keyword') {
		return { source: 'none', items: [] };
	}
	return { source: 'index', items: await fromIndex(field, q) };
}

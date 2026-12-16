import { ArticleV1, articleV1Mapping } from 'datastore/article';

/** How a stored field is filtered, from its OpenSearch mapping type. */
export type FilterKind = 'keyword' | 'text' | 'date' | 'number' | 'boolean';

/** Where a keyword (or text) filter's typeahead gets its suggestions from. */
export type SuggestSource =
	| 'index'
	| 'sections'
	| 'tags:keyword'
	| 'tags:tone'
	| 'contributors';

export type FilterField = {
	/** The OpenSearch field path, e.g. `sectionId` or `headline.value` */
	path: string;
	kind: FilterKind;
	label: string;
	/** An array field, so "match all" makes sense */
	multiValued: boolean;
	/** Not every document has it, so it can be filtered on presence */
	optional: boolean;
	/** A closed set of values (a zod enum) */
	options?: string[];
	suggest?: SuggestSource;
};

export type KeywordFilter = {
	include?: string[];
	exclude?: string[];
	/** Multi-valued fields only: every included value must be present, rather than any */
	all?: boolean;
};
export type RangeFilter = { gte?: string | number; lte?: string | number };
/** Keyword fields take a KeywordFilter, text a simple_query_string, dates and numbers a RangeFilter. */
export type FieldFilter = KeywordFilter | RangeFilter | string | boolean;

export type Filters = {
	fields?: Record<string, FieldFilter>;
	/** Field path → must exist (true) or must be missing (false). Only optional fields */
	exists?: Record<string, boolean>;
	excludeIds?: string[];
};

const hints: Record<string, Partial<FilterField>> = {
	'headline.value': { label: 'Headline' },
	byline: { label: 'Byline', suggest: 'contributors' },
	articleType: { label: 'Article type' },
	sectionId: { label: 'Section', suggest: 'sections' },
	pillarId: { label: 'Pillar' },
	'standfirst.value': { label: 'Standfirst' },
	'headlineAndStandfirst.value': { label: 'Headline + standfirst' },
	'bodyTextPreview.value': { label: 'Body preview' },
	toneTagIds: { label: 'Tone tags', suggest: 'tags:tone' },
	keywordTagIds: { label: 'Keyword tags', suggest: 'tags:keyword' },
	internalRevision: { label: 'Internal revision' },
	wordCount: { label: 'Word count' },
	storedAt: { label: 'Stored' },
	webPublicationDate: { label: 'Published' },
	firstPublicationDate: { label: 'First published' },
};

const kinds: Record<string, FilterKind> = {
	keyword: 'keyword',
	text: 'text',
	date: 'date',
	boolean: 'boolean',
	integer: 'number',
	long: 'number',
	short: 'number',
	float: 'number',
	double: 'number',
};

type ZodLike = {
	def: { type: string };
	shape?: Record<string, ZodLike>;
	options?: string[];
	unwrap?: () => ZodLike;
	element?: ZodLike;
};

/** Finds the zod schema for a field path, noting whether it, or an object above it, is optional or an array. */
const zodInfo = (path: string) => {
	let schema: ZodLike | undefined = ArticleV1;
	let optional = false;
	let multiValued = false;
	for (const key of path.split('.')) {
		schema = schema?.shape?.[key];
		while (
			schema &&
			['optional', 'nullable', 'array'].includes(schema.def.type)
		) {
			optional ||= schema.def.type !== 'array';
			multiValued ||= schema.def.type === 'array';
			schema = schema.def.type === 'array' ? schema.element : schema.unwrap?.();
		}
	}
	return {
		optional,
		multiValued,
		options: schema?.def.type === 'enum' ? schema.options : undefined,
	};
};

type MappingProperty = {
	type?: string;
	properties?: Record<string, MappingProperty>;
};

/** Every filterable field in the article mapping, so new fields get a filter without changes here. */
export const filterFields: FilterField[] = (function walk(
	properties: Record<string, MappingProperty>,
	prefix: string,
): FilterField[] {
	return Object.entries(properties).flatMap(([key, property]) => {
		const path = `${prefix}${key}`;
		if (property.properties) {
			return walk(property.properties, `${path}.`);
		}
		const kind = property.type ? kinds[property.type] : undefined;
		if (!kind) {
			return [];
		}
		const info = zodInfo(path);
		const hint = hints[path] ?? {};
		return [
			{
				path,
				kind,
				label: hint.label ?? path,
				...info,
				...(kind === 'keyword' && !info.options
					? { suggest: hint.suggest ?? 'index' }
					: hint.suggest
						? { suggest: hint.suggest }
						: {}),
			},
		];
	});
})(articleV1Mapping.properties as Record<string, MappingProperty>, '');

const fieldByPath = new Map(filterFields.map((f) => [f.path, f]));
export const filterField = (path: string) => fieldByPath.get(path);

const strings = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [])
		.filter((v): v is string => typeof v === 'string')
		.map((v) => v.trim())
		.filter(Boolean);

const isoDate = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const bound = (field: FilterField, value: unknown, upper: boolean) => {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	if (typeof value !== 'string' && typeof value !== 'number') {
		throw new Error(`${field.label} bounds must be strings or numbers`);
	}
	if (field.kind === 'number') {
		const n = Number(value);
		if (!Number.isFinite(n)) {
			throw new Error(`${field.label} must be a number, not "${value}"`);
		}
		return n;
	}
	const s = String(value);
	if (!isoDate.test(s)) {
		throw new Error(`${field.label} must be a date (YYYY-MM-DD), not "${s}"`);
	}
	// A plain date as an upper bound means the end of that day
	return upper && s.length === 10 ? `${s}||/d` : s;
};

const fieldClauses = (
	field: FilterField,
	value: FieldFilter,
): { filter: unknown[]; mustNot: unknown[] } => {
	const filter: unknown[] = [];
	const mustNot: unknown[] = [];
	if (field.kind === 'keyword' && value && typeof value === 'object') {
		const v = value as KeywordFilter;
		const include = strings(v.include);
		if (include.length) {
			if (v.all && field.multiValued) {
				include.forEach((x) => filter.push({ term: { [field.path]: x } }));
			} else {
				filter.push({ terms: { [field.path]: include } });
			}
		}
		const exclude = strings(v.exclude);
		if (exclude.length) {
			mustNot.push({ terms: { [field.path]: exclude } });
		}
	} else if (field.kind === 'text' && typeof value === 'string') {
		if (value.trim()) {
			// simple_query_string never fails on bad syntax, and supports "phrases", -not and a|b
			filter.push({
				simple_query_string: {
					query: value.trim(),
					fields: [field.path],
					default_operator: 'and',
				},
			});
		}
	} else if (
		(field.kind === 'date' || field.kind === 'number') &&
		value &&
		typeof value === 'object'
	) {
		const v = value as RangeFilter;
		const gte = bound(field, v.gte, false);
		const lte = bound(field, v.lte, true);
		if (gte !== undefined || lte !== undefined) {
			filter.push({
				range: {
					[field.path]: {
						...(gte !== undefined ? { gte } : {}),
						...(lte !== undefined ? { lte } : {}),
					},
				},
			});
		}
	} else if (field.kind === 'boolean' && typeof value === 'boolean') {
		filter.push({ term: { [field.path]: value } });
	} else {
		throw new Error(`Invalid ${field.kind} filter for ${field.path}`);
	}
	return { filter, mustNot };
};

/** Filter clauses for a bool `filter`, from the UI's filters. Throws on unknown fields or bad values. */
export const buildFilter = (f: Filters = {}): unknown[] => {
	const clauses: unknown[] = [];
	const mustNot: unknown[] = [];
	for (const [path, value] of Object.entries(f.fields ?? {})) {
		const field = filterField(path);
		if (!field) {
			throw new Error(`Can't filter on unknown field "${path}"`);
		}
		const c = fieldClauses(field, value);
		clauses.push(...c.filter);
		mustNot.push(...c.mustNot);
	}
	for (const [path, present] of Object.entries(f.exists ?? {})) {
		if (!filterField(path)?.optional) {
			throw new Error(`"${path}" is not an optional field`);
		}
		(present ? clauses : mustNot).push({ exists: { field: path } });
	}
	const excludeIds = strings(f.excludeIds);
	if (excludeIds.length) {
		mustNot.push({ ids: { values: excludeIds } });
	}
	if (mustNot.length) {
		clauses.push({ bool: { must_not: mustNot } });
	}
	return clauses;
};

/** Adds values to exclude from a keyword field, keeping any existing filter on it. */
export const withExcluded = (
	f: Filters,
	path: string,
	values: string[],
): Filters => {
	const current = (f.fields?.[path] ?? {}) as KeywordFilter;
	return {
		...f,
		fields: {
			...f.fields,
			[path]: {
				...current,
				exclude: [...strings(current.exclude), ...values],
			},
		},
	};
};

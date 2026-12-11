import {
	type EmbeddedField,
	embeddedFields,
	isEmbeddedField,
	vectorPath,
} from './config.ts';
import { embed, type EmbedInput } from './embed.ts';
import { getDoc, type Hit, search, type SearchBody } from './os.ts';
import {
	add,
	cosine,
	jaccard,
	mmr,
	normalize,
	rbo,
	scoreToCosine,
	slerp,
	type Vec,
} from './vec.ts';

export type Filters = {
	sections?: string[];
	excludeSections?: string[];
	pillars?: string[];
	tones?: string[];
	keywordTag?: string;
	from?: string;
	to?: string;
	minWords?: number;
	maxWords?: number;
	excludeIds?: string[];
};

export type Settings = {
	field: EmbeddedField;
	/** More than one field: retrieve on each and fuse, an ensemble over the article's embeddings */
	ensemble: EmbeddedField[];
	size: number;
	k: number;
	candidates: number;
	retrieval: 'topk' | 'radial';
	minCosine: number;
	filterMode: 'efficient' | 'post';
	efSearch?: number;
	lexicalBoosts: Record<string, number>;
	fusion: 'rrf' | 'linear';
	rrfK: number;
	alpha: number;
	mmr: { enabled: boolean; lambda: number };
	decay: { enabled: boolean; halfLifeDays: number; weight: number };
	/** Return result vectors, for exact cosines and diversity stats. Costs payload size */
	fetchVectors: boolean;
};

export const defaultSettings: Settings = {
	field: 'headlineAndStandfirst',
	ensemble: [],
	size: 12,
	k: 12,
	candidates: 100,
	retrieval: 'topk',
	minCosine: 0.3,
	filterMode: 'efficient',
	lexicalBoosts: {
		'headline.value': 3,
		'standfirst.value': 2,
		'bodyTextPreview.value': 1,
		byline: 0.5,
	},
	fusion: 'rrf',
	rrfK: 60,
	alpha: 0.5,
	mmr: { enabled: false, lambda: 0.7 },
	decay: { enabled: false, halfLifeDays: 7, weight: 0.3 },
	fetchVectors: true,
};

export const mergeSettings = (partial: unknown): Settings => {
	const p = (partial ?? {}) as Partial<Settings>;
	const s: Settings = {
		...defaultSettings,
		...p,
		lexicalBoosts: { ...defaultSettings.lexicalBoosts, ...p.lexicalBoosts },
		mmr: { ...defaultSettings.mmr, ...p.mmr },
		decay: { ...defaultSettings.decay, ...p.decay },
	};
	if (!isEmbeddedField(s.field)) {
		s.field = defaultSettings.field;
	}
	s.ensemble = (Array.isArray(s.ensemble) ? s.ensemble : []).filter(
		isEmbeddedField,
	);
	s.size = clamp(s.size, 1, 200);
	s.k = clamp(Math.max(s.k, s.size), 1, 1000);
	s.candidates = clamp(Math.max(s.candidates, s.size), 1, 1000);
	return s;
};

const clamp = (n: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, Math.round(Number(n) || lo)));

export type Doc = {
	id: string;
	headline: string;
	standfirst?: string;
	byline?: string;
	sectionId?: string;
	pillarId?: string;
	articleType?: string;
	toneTagIds: string[];
	keywordTagIds: string[];
	wordCount?: number;
	webPublicationDate?: string;
	firstPublicationDate?: string;
	storedAt?: string;
	internalRevision?: number;
	bodyPreview?: string;
	embedded: EmbeddedField[];
};

export type Result = Doc & {
	rank: number;
	score: number;
	cosine?: number;
	highlight?: Record<string, string[]>;
	signals: {
		semantic?: { rank: number; score: number; cosine: number };
		lexical?: { rank: number; score: number };
		fields?: Partial<Record<EmbeddedField, { rank: number; cosine: number }>>;
		fused?: number;
		decay?: number;
		preMmrRank?: number;
	};
	vector?: Vec;
};

export type RequestTrace = {
	label: string;
	request: unknown;
	tookMs?: number;
	rttMs: number;
	total?: number;
	hits: number;
};

const get = (obj: unknown, path: string): unknown =>
	path
		.split('.')
		.reduce<unknown>(
			(o, k) =>
				o && typeof o === 'object'
					? (o as Record<string, unknown>)[k]
					: undefined,
			obj,
		);

export const vectorOf = (
	source: Record<string, unknown> | undefined,
	field: EmbeddedField,
): Vec | undefined => get(source, vectorPath(field)) as Vec | undefined;

export const toDoc = (id: string, s: Record<string, unknown> = {}): Doc => ({
	id,
	headline: (get(s, 'headline.value') as string | undefined) ?? id,
	standfirst: get(s, 'standfirst.value') as string | undefined,
	byline: s.byline as string | undefined,
	sectionId: s.sectionId as string | undefined,
	pillarId: s.pillarId as string | undefined,
	articleType: s.articleType as string | undefined,
	toneTagIds: (s.toneTagIds as string[] | undefined) ?? [],
	keywordTagIds: (s.keywordTagIds as string[] | undefined) ?? [],
	wordCount: s.wordCount as number | undefined,
	webPublicationDate: s.webPublicationDate as string | undefined,
	firstPublicationDate: s.firstPublicationDate as string | undefined,
	storedAt: s.storedAt as string | undefined,
	internalRevision: s.internalRevision as number | undefined,
	bodyPreview: (get(s, 'bodyTextPreview.value') as string | undefined)?.slice(
		0,
		400,
	),
	embedded: embeddedFields.filter((f) => s[f] !== undefined),
});

/** Excludes every vector, except those asked for, as 4 x 512 floats per hit dominates the payload. */
export const sourceFilter = (withVectors: EmbeddedField[] = []) => ({
	excludes: embeddedFields
		.filter((f) => !withVectors.includes(f))
		.map((f) => vectorPath(f)),
});

export const buildFilter = (f: Filters = {}): unknown[] => {
	const clauses: unknown[] = [];
	if (f.sections?.length) {
		clauses.push({ terms: { sectionId: f.sections } });
	}
	if (f.pillars?.length) {
		clauses.push({ terms: { pillarId: f.pillars } });
	}
	if (f.tones?.length) {
		clauses.push({ terms: { toneTagIds: f.tones } });
	}
	if (f.keywordTag) {
		clauses.push({ term: { keywordTagIds: f.keywordTag } });
	}
	if (f.from || f.to) {
		clauses.push({
			range: {
				webPublicationDate: {
					...(f.from ? { gte: f.from } : {}),
					...(f.to ? { lte: f.to } : {}),
				},
			},
		});
	}
	if (f.minWords || f.maxWords) {
		clauses.push({
			range: {
				wordCount: {
					...(f.minWords ? { gte: f.minWords } : {}),
					...(f.maxWords ? { lte: f.maxWords } : {}),
				},
			},
		});
	}
	const mustNot: unknown[] = [];
	if (f.excludeIds?.length) {
		mustNot.push({ ids: { values: f.excludeIds } });
	}
	if (f.excludeSections?.length) {
		mustNot.push({ terms: { sectionId: f.excludeSections } });
	}
	if (mustNot.length) {
		clauses.push({ bool: { must_not: mustNot } });
	}
	return clauses;
};

const filterQuery = (clauses: unknown[]) =>
	clauses.length ? { bool: { filter: clauses } } : undefined;

/** Builds the k-NN request. Shown verbatim in the inspector, so it's kept free of anything the demo doesn't send. */
export const knnBody = (
	vector: Vec,
	field: EmbeddedField,
	s: Settings,
	filters: Filters,
	size: number,
	withVectors: EmbeddedField[] = [],
): SearchBody => {
	const filter = filterQuery(buildFilter(filters));
	const knnParams: Record<string, unknown> = { vector };
	if (s.retrieval === 'radial') {
		// Radial search: everything above a similarity threshold, in score space
		knnParams.min_score = (1 + s.minCosine) / 2;
	} else {
		knnParams.k = Math.max(size, s.k);
	}
	if (filter && s.filterMode === 'efficient') {
		knnParams.filter = filter;
	}
	if (s.efSearch) {
		knnParams.method_parameters = { ef_search: s.efSearch };
	}
	return {
		size,
		_source: sourceFilter(withVectors),
		query: { knn: { [vectorPath(field)]: knnParams } },
		...(filter && s.filterMode === 'post' ? { post_filter: filter } : {}),
	};
};

export const lexicalBody = (
	text: string,
	s: Settings,
	filters: Filters,
	size: number,
	withVectors: EmbeddedField[] = [],
): SearchBody => {
	const fields = Object.entries(s.lexicalBoosts)
		.filter(([, boost]) => boost > 0)
		.map(([field, boost]) => `${field}^${boost}`);
	const filter = buildFilter(filters);
	return {
		size,
		_source: sourceFilter(withVectors),
		query: {
			bool: {
				must: {
					multi_match: {
						query: text,
						fields,
						type: 'best_fields',
						tie_breaker: 0.3,
					},
				},
				...(filter.length ? { filter } : {}),
			},
		},
		highlight: {
			pre_tags: ['<mark>'],
			post_tags: ['</mark>'],
			fields: { 'headline.value': {}, 'standfirst.value': {} },
		},
	};
};

type Ranked = { hit: Hit; rank: number; score: number };

const trace = (
	label: string,
	r: Awaited<ReturnType<typeof search>>,
): RequestTrace => ({
	label,
	request: r.request,
	tookMs: r.tookMs,
	rttMs: r.rttMs,
	total: r.total,
	hits: r.hits.length,
});

export async function knn(
	label: string,
	vector: Vec,
	field: EmbeddedField,
	s: Settings,
	filters: Filters,
	size: number,
	withVectors: EmbeddedField[] = [],
) {
	const r = await search(
		label,
		knnBody(vector, field, s, filters, size, withVectors),
	);
	return {
		ranked: r.hits.map((hit, i) => ({
			hit,
			rank: i + 1,
			score: hit._score ?? 0,
		})),
		trace: trace(label, r),
	};
}

export async function lexical(
	label: string,
	text: string,
	s: Settings,
	filters: Filters,
	size: number,
	withVectors: EmbeddedField[] = [],
) {
	const r = await search(
		label,
		lexicalBody(text, s, filters, size, withVectors),
	);
	return {
		ranked: r.hits.map((hit, i) => ({
			hit,
			rank: i + 1,
			score: hit._score ?? 0,
		})),
		trace: trace(label, r),
	};
}

type FusionInput = { name: string; ranked: Ranked[]; weight: number };

/** Client-side fusion, so every contribution is visible. RRF is rank-only; linear uses min-max normalised scores. */
export const fuse = (
	inputs: FusionInput[],
	method: 'rrf' | 'linear',
	rrfK: number,
) => {
	const fused = new Map<string, { hit: Hit; score: number }>();
	for (const { ranked, weight } of inputs) {
		const scores = ranked.map((r) => r.score);
		const lo = Math.min(...scores);
		const hi = Math.max(...scores);
		for (const r of ranked) {
			const contribution =
				method === 'rrf'
					? weight / (rrfK + r.rank)
					: weight * (hi === lo ? 1 : (r.score - lo) / (hi - lo));
			const prev = fused.get(r.hit._id);
			fused.set(r.hit._id, {
				hit: prev?.hit._source ? prev.hit : r.hit,
				score: (prev?.score ?? 0) + contribution,
			});
		}
	}
	return [...fused.values()]
		.sort((a, b) => b.score - a.score)
		.map((x, i) => ({ hit: x.hit, rank: i + 1, score: x.score }));
};

export type EmbedTrace = {
	ms: number;
	cached: boolean;
	type: string;
	norm?: number;
};

export async function queryVector(q: {
	text?: string;
	image?: string;
	vector?: Vec;
}): Promise<{ vector: Vec; embed: EmbedTrace }> {
	if (q.vector) {
		return { vector: q.vector, embed: { ms: 0, cached: true, type: 'vector' } };
	}
	let input: EmbedInput;
	if (q.image && q.text) {
		input = { type: 'text_image', text: q.text, base64: q.image };
	} else if (q.image) {
		input = { type: 'image', base64: q.image };
	} else if (q.text) {
		input = { type: 'text', text: q.text };
	} else {
		throw new Error('A query needs text, an image or a vector');
	}
	const r = await embed(input);
	return {
		vector: r.vector,
		embed: { ms: r.ms, cached: r.cached, type: input.type },
	};
}

/** Fetches one embedding for docs that came back without it (e.g. lexical hits), for MMR and cosines. */
async function attachVectors(
	ranked: Ranked[],
	field: EmbeddedField,
	traces: RequestTrace[],
) {
	const missing = ranked.filter((r) => !vectorOf(r.hit._source, field));
	if (!missing.length) {
		return;
	}
	const r = await search('Fetch vectors', {
		size: missing.length,
		_source: [vectorPath(field)],
		query: { ids: { values: missing.map((m) => m.hit._id) } },
	});
	traces.push(trace('Fetch vectors', r));
	const byId = new Map(r.hits.map((h) => [h._id, vectorOf(h._source, field)]));
	for (const m of missing) {
		const v = byId.get(m.hit._id);
		if (v) {
			m.hit._source = {
				...m.hit._source,
				...setPath(vectorPath(field), v),
			};
		}
	}
}

const setPath = (path: string, value: unknown): Record<string, unknown> => {
	const [head, ...rest] = path.split('.');
	return { [head!]: rest.length ? setPath(rest.join('.'), value) : value };
};

const daysSince = (iso?: string) =>
	iso ? (Date.now() - new Date(iso).getTime()) / 86_400_000 : 0;

export type SearchParams = {
	mode: 'semantic' | 'lexical' | 'hybrid';
	text?: string;
	image?: string;
	vector?: Vec;
	settings?: unknown;
	filters?: Filters;
	includeVectors?: boolean;
};

export async function runSearch(params: SearchParams) {
	const start = performance.now();
	const s = mergeSettings(params.settings);
	const filters = params.filters ?? {};
	const traces: RequestTrace[] = [];
	const timings: Record<string, number> = {};
	const reranking = s.mmr.enabled || s.decay.enabled;
	const fields = s.ensemble.length > 1 ? s.ensemble : [s.field];
	const poolSize =
		reranking || params.mode === 'hybrid' || fields.length > 1
			? s.candidates
			: s.size;
	const needVectors =
		reranking || (params.includeVectors ?? false) || s.fetchVectors;

	let qv: { vector: Vec; embed: EmbedTrace } | undefined;
	if (params.mode !== 'lexical') {
		qv = await queryVector(params);
		timings.embed = qv.embed.ms;
		qv.embed.norm = Math.hypot(...qv.vector);
	}

	const osStart = performance.now();
	const semanticLists =
		qv === undefined
			? []
			: await Promise.all(
					fields.map(async (field) => {
						const r = await knn(
							`k-NN ${field}`,
							qv.vector,
							field,
							s,
							filters,
							poolSize,
							needVectors ? [s.field] : [],
						);
						traces.push(r.trace);
						return { field, ranked: r.ranked };
					}),
				);
	let lexicalList: Ranked[] = [];
	if (params.mode !== 'semantic' && params.text) {
		const r = await lexical(
			'BM25',
			params.text,
			s,
			filters,
			poolSize,
			needVectors ? [s.field] : [],
		);
		traces.push(r.trace);
		lexicalList = r.ranked;
	}
	timings.opensearch = performance.now() - osStart;

	const rerankStart = performance.now();
	const semantic =
		semanticLists.length > 1
			? fuse(
					semanticLists.map((l) => ({
						name: l.field,
						ranked: l.ranked,
						weight: 1,
					})),
					s.fusion,
					s.rrfK,
				)
			: (semanticLists[0]?.ranked ?? []);

	let ranked: Ranked[];
	if (params.mode === 'semantic') {
		ranked = semantic;
	} else if (params.mode === 'lexical') {
		ranked = lexicalList;
	} else {
		ranked = fuse(
			[
				{ name: 'semantic', ranked: semantic, weight: s.alpha },
				{ name: 'lexical', ranked: lexicalList, weight: 1 - s.alpha },
			],
			s.fusion,
			s.rrfK,
		);
	}

	const semRank = new Map(semantic.map((r) => [r.hit._id, r]));
	const lexRank = new Map(lexicalList.map((r) => [r.hit._id, r]));
	const fieldRanks = new Map(
		semanticLists.map((l) => [
			l.field,
			new Map(l.ranked.map((r) => [r.hit._id, r])),
		]),
	);

	if (needVectors && qv) {
		const t = performance.now();
		await attachVectors(ranked, s.field, traces);
		timings.fetchVectors = performance.now() - t;
	}

	let results: Result[] = ranked.map((r) => {
		const doc = toDoc(r.hit._id, r.hit._source);
		const v = vectorOf(r.hit._source, s.field);
		const sem = semRank.get(r.hit._id);
		const lex = lexRank.get(r.hit._id);
		const fieldSignals: Result['signals']['fields'] = {};
		for (const [field, m] of fieldRanks) {
			const fr = m.get(r.hit._id);
			if (fr) {
				fieldSignals[field] = {
					rank: fr.rank,
					cosine: scoreToCosine(fr.score),
				};
			}
		}
		const singleField = semanticLists.length === 1;
		const cos =
			v && qv
				? cosine(v, qv.vector)
				: sem && singleField
					? scoreToCosine(sem.score)
					: undefined;
		return {
			...doc,
			rank: r.rank,
			score: r.score,
			cosine: cos,
			highlight: (r.hit as Hit & { highlight?: Record<string, string[]> })
				.highlight,
			signals: {
				semantic:
					sem && singleField
						? {
								rank: sem.rank,
								score: sem.score,
								cosine: scoreToCosine(sem.score),
							}
						: undefined,
				lexical: lex ? { rank: lex.rank, score: lex.score } : undefined,
				fields: semanticLists.length > 1 ? fieldSignals : undefined,
				fused:
					params.mode === 'hybrid' || semanticLists.length > 1
						? r.score
						: undefined,
			},
			vector: v,
		};
	});

	if (s.decay.enabled) {
		const scores = results.map((r) => r.score);
		const lo = Math.min(...scores);
		const hi = Math.max(...scores);
		results = results
			.map((r) => {
				const decay =
					0.5 ** (daysSince(r.webPublicationDate) / s.decay.halfLifeDays);
				const rel = hi === lo ? 1 : (r.score - lo) / (hi - lo);
				return {
					...r,
					score: rel * (1 - s.decay.weight) + decay * s.decay.weight,
					signals: { ...r.signals, decay },
				};
			})
			.sort((a, b) => b.score - a.score);
	}

	if (s.mmr.enabled && qv) {
		const withVec = results.filter((r) => r.vector);
		const scores = withVec.map((r) => r.score);
		const lo = Math.min(...scores);
		const hi = Math.max(...scores);
		results = mmr(
			withVec.map((r, i) => ({
				...r,
				vector: r.vector!,
				relevance: hi === lo ? 1 : (r.score - lo) / (hi - lo),
				signals: { ...r.signals, preMmrRank: i + 1 },
			})),
			s.mmr.lambda,
			s.size,
		);
	}

	results = results.slice(0, s.size);
	const diversity = diversityStats(results);
	results = results.map((r, i) => ({
		...r,
		rank: i + 1,
		vector: params.includeVectors ? r.vector : undefined,
	}));
	timings.rerank =
		performance.now() - rerankStart - (timings.fetchVectors ?? 0);
	timings.total = performance.now() - start;
	timings.opensearchServer = traces.reduce(
		(sum, t) => sum + (t.tookMs ?? 0),
		0,
	);

	return {
		mode: params.mode,
		settings: s,
		results,
		traces,
		timings,
		embed: qv?.embed,
		queryVector: qv?.vector,
		diversity,
	};
}

/** Mean pairwise cosine between results, and section spread: what MMR should move. */
const diversityStats = (results: Result[]) => {
	const sections = new Set(results.map((r) => r.sectionId)).size;
	const vectors = results.flatMap((r) => (r.vector ? [r.vector] : []));
	const sims: number[] = [];
	vectors.forEach((a, i) =>
		vectors.slice(i + 1).forEach((b) => sims.push(cosine(a, b))),
	);
	return {
		distinctSections: sections,
		n: results.length,
		meanPairwiseCosine: sims.length
			? sims.reduce((x, y) => x + y, 0) / sims.length
			: undefined,
	};
};

export async function compare(params: Omit<SearchParams, 'mode'>) {
	const [semantic, lexicalResult, hybrid] = await Promise.all([
		runSearch({ ...params, mode: 'semantic' }),
		runSearch({ ...params, mode: 'lexical' }),
		runSearch({ ...params, mode: 'hybrid' }),
	]);
	const ids = (r: { results: Result[] }) => r.results.map((x) => x.id);
	const pairs = [
		['semantic', 'lexical', semantic, lexicalResult],
		['semantic', 'hybrid', semantic, hybrid],
		['lexical', 'hybrid', lexicalResult, hybrid],
	] as const;
	return {
		semantic,
		lexical: lexicalResult,
		hybrid,
		overlap: pairs.map(([a, b, ra, rb]) => ({
			a,
			b,
			jaccard: jaccard(ids(ra), ids(rb)),
			rbo: rbo(ids(ra), ids(rb)),
		})),
	};
}

export async function article(id: string) {
	const source = await getDoc(id);
	if (!source) {
		return undefined;
	}
	const vectors = Object.fromEntries(
		embeddedFields.flatMap((f) => {
			const v = vectorOf(source, f);
			return v ? [[f, v]] : [];
		}),
	) as Partial<Record<EmbeddedField, Vec>>;
	const present = Object.keys(vectors) as EmbeddedField[];
	const matrix = present.map((a) =>
		present.map((b) => cosine(vectors[a]!, vectors[b]!)),
	);
	return {
		doc: toDoc(id, source),
		bodyText: get(source, 'bodyTextPreview.value') as string | undefined,
		vectors,
		norms: Object.fromEntries(
			present.map((f) => [f, Math.hypot(...vectors[f]!)]),
		),
		fieldCosine: { fields: present, matrix },
	};
}

/** "Articles like this": neighbours of an article's stored embedding, per field and fused. */
export async function similar(params: {
	id: string;
	fields?: EmbeddedField[];
	settings?: unknown;
	filters?: Filters;
	excludeSameSection?: boolean;
}) {
	const start = performance.now();
	const s = mergeSettings(params.settings);
	const a = await article(params.id);
	if (!a) {
		throw new Error(`Article not found: ${params.id}`);
	}
	const fields = (
		params.fields?.length ? params.fields : embeddedFields
	).filter((f) => a.vectors[f]);
	const filters: Filters = {
		...params.filters,
		excludeIds: [params.id, ...(params.filters?.excludeIds ?? [])],
		excludeSections:
			params.excludeSameSection && a.doc.sectionId
				? [a.doc.sectionId]
				: params.filters?.excludeSections,
	};
	const traces: RequestTrace[] = [];
	const perField = await Promise.all(
		fields.map(async (field) => {
			const r = await knn(
				`Like this: ${field}`,
				a.vectors[field]!,
				field,
				s,
				filters,
				s.mmr.enabled ? s.candidates : s.size,
				s.mmr.enabled ? [field] : [],
			);
			traces.push(r.trace);
			let ranked = r.ranked;
			if (s.mmr.enabled) {
				const lo = Math.min(...ranked.map((x) => x.score));
				const hi = Math.max(...ranked.map((x) => x.score));
				ranked = mmr(
					ranked.flatMap((x) => {
						const vector = vectorOf(x.hit._source, field);
						return vector
							? [
									{
										...x,
										vector,
										relevance: hi === lo ? 1 : (x.score - lo) / (hi - lo),
									},
								]
							: [];
					}),
					s.mmr.lambda,
					s.size,
				).map((x, i) => ({ hit: x.hit, rank: i + 1, score: x.score }));
			}
			return {
				field,
				results: ranked.slice(0, s.size).map((x) => ({
					...toDoc(x.hit._id, x.hit._source),
					rank: x.rank,
					score: x.score,
					cosine: scoreToCosine(x.score),
				})),
				ranked: ranked.slice(0, s.size),
			};
		}),
	);
	const fused = fuse(
		perField.map((p) => ({ name: p.field, ranked: p.ranked, weight: 1 })),
		'rrf',
		s.rrfK,
	)
		.slice(0, s.size)
		.map((x) => ({
			...toDoc(x.hit._id, x.hit._source),
			rank: x.rank,
			score: x.score,
			fieldRanks: Object.fromEntries(
				perField.flatMap((p) => {
					const found = p.results.find((r) => r.id === x.hit._id);
					return found ? [[p.field, found.rank]] : [];
				}),
			),
		}));
	const agreement = perField.flatMap((p, i) =>
		perField.slice(i + 1).map((q) => ({
			a: p.field,
			b: q.field,
			jaccard: jaccard(
				p.results.map((r) => r.id),
				q.results.map((r) => r.id),
			),
			rbo: rbo(
				p.results.map((r) => r.id),
				q.results.map((r) => r.id),
			),
		})),
	);
	return {
		source: { ...a.doc, norms: a.norms, fieldCosine: a.fieldCosine },
		perField: perField.map(({ field, results }) => ({ field, results })),
		fused,
		agreement,
		traces,
		timings: { total: performance.now() - start },
	};
}

export type AlgebraTerm = { text?: string; articleId?: string; weight: number };

const termVector = async (t: AlgebraTerm, field: EmbeddedField) => {
	if (t.articleId) {
		const a = await article(t.articleId);
		const v = a?.vectors[field] ?? a?.vectors.headline;
		if (!v) {
			throw new Error(`No ${field} vector for ${t.articleId}`);
		}
		return v;
	}
	return (await queryVector({ text: t.text })).vector;
};

/** Weighted sums of normalised embeddings, e.g. "football" - "men" + "women". */
export async function algebra(params: {
	terms: AlgebraTerm[];
	settings?: unknown;
	filters?: Filters;
}) {
	const s = mergeSettings(params.settings);
	const vectors = await Promise.all(
		params.terms.map((t) => termVector(t, s.field)),
	);
	let combined = new Array<number>(vectors[0]?.length ?? 0).fill(0);
	vectors.forEach((v, i) => {
		combined = add(combined, normalize(v), params.terms[i]!.weight);
	});
	combined = normalize(combined);
	const result = await runSearch({
		mode: 'semantic',
		vector: combined,
		settings: s,
		filters: params.filters,
	});
	return {
		...result,
		termCosines: vectors.map((v) => cosine(v, combined)),
		termPairCosines: vectors.map((a) => vectors.map((b) => cosine(a, b))),
	};
}

/** Walks the great circle between two queries, retrieving at each step. */
export async function interpolate(params: {
	a: AlgebraTerm;
	b: AlgebraTerm;
	steps: number;
	settings?: unknown;
	filters?: Filters;
}) {
	const s = mergeSettings(params.settings);
	const [va, vb] = await Promise.all([
		termVector(params.a, s.field),
		termVector(params.b, s.field),
	]);
	const steps = clamp(params.steps, 2, 11);
	const columns = await Promise.all(
		Array.from({ length: steps }, async (_, i) => {
			const t = i / (steps - 1);
			const vector = slerp(va, vb, t);
			const r = await knn(
				`Interpolate t=${t.toFixed(2)}`,
				vector,
				s.field,
				s,
				params.filters ?? {},
				s.size,
				[s.field],
			);
			return {
				t,
				results: r.ranked.map((x) => {
					const v = vectorOf(x.hit._source, s.field);
					return {
						...toDoc(x.hit._id, x.hit._source),
						rank: x.rank,
						cosine: scoreToCosine(x.score),
						cosA: v ? cosine(v, va) : undefined,
						cosB: v ? cosine(v, vb) : undefined,
					};
				}),
			};
		}),
	);
	return { columns, abCosine: cosine(va, vb) };
}

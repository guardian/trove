import { UMAP } from 'umap-js';
import {
	config,
	type EmbeddedField,
	embeddedFields,
	vectorPath,
} from './config.ts';
import { embedText } from './embed.ts';
import {
	abbreviateVectors,
	count,
	getClient,
	isServerless,
	search,
	tryCall,
} from './os.ts';
import {
	buildFilter,
	type Filters,
	knnBody,
	mergeSettings,
	queryVector,
	sourceFilter,
	toDoc,
	vectorOf,
} from './search.ts';
import {
	cosine,
	dot,
	histogram,
	kmeans,
	normalize,
	pca,
	skewness,
	summarise,
	type Vec,
} from './vec.ts';

const agg = <T>(aggs: Record<string, unknown> | undefined, name: string) =>
	aggs?.[name] as T | undefined;

type Buckets = {
	buckets: Array<{
		key: string | number;
		key_as_string?: string;
		doc_count: number;
	}>;
};

export async function overview() {
	const start = performance.now();
	const total = await count('Overview: count');
	const r = await search('Overview: aggregations', {
		size: 0,
		track_total_hits: true,
		aggs: {
			coverage: {
				filters: {
					filters: Object.fromEntries(
						embeddedFields.map((f) => [f, { exists: { field: `${f}.value` } }]),
					),
				},
			},
			sections: { terms: { field: 'sectionId', size: 40 } },
			pillars: { terms: { field: 'pillarId', size: 10, missing: '(none)' } },
			tones: { terms: { field: 'toneTagIds', size: 20 } },
			keywords: { terms: { field: 'keywordTagIds', size: 40 } },
			articleTypes: { terms: { field: 'articleType', size: 5 } },
			published: {
				date_histogram: {
					field: 'webPublicationDate',
					calendar_interval: 'day',
					min_doc_count: 1,
				},
			},
			stored: {
				date_histogram: {
					field: 'storedAt',
					fixed_interval: '1h',
					min_doc_count: 1,
				},
			},
			wordCount: {
				percentiles: { field: 'wordCount', percents: [5, 25, 50, 75, 95, 99] },
			},
			wordCountHist: {
				histogram: { field: 'wordCount', interval: 250, min_doc_count: 1 },
			},
			wordCountStats: { stats: { field: 'wordCount' } },
			revisions: { stats: { field: 'internalRevision' } },
			oldest: { min: { field: 'webPublicationDate' } },
			newest: { max: { field: 'webPublicationDate' } },
			lastStored: { max: { field: 'storedAt' } },
		},
	});
	const latest = await search('Overview: latest stored', {
		size: 300,
		_source: sourceFilter(),
		sort: [{ storedAt: 'desc' }],
	});
	const lags = latest.hits.map((h) => {
		const s = h._source ?? {};
		return {
			id: h._id,
			lagMinutes:
				(new Date(s.storedAt as string).getTime() -
					new Date(s.webPublicationDate as string).getTime()) /
				60_000,
		};
	});
	// Stored within a day of publication: the live pipeline. Otherwise a backfill or a late update
	const live = lags.filter((l) => l.lagMinutes >= 0 && l.lagMinutes < 1440);
	const mapping = await tryCall(
		'Mapping',
		async (c) => (await c.indices.getMapping({ index: config.index })).body,
	);
	const cat = await tryCall(
		'_cat/indices',
		async (c) =>
			(await c.cat.indices({ index: 'articles-*', format: 'json', bytes: 'b' }))
				.body,
	);
	const aggs = r.aggregations;
	return {
		stage: config.stage,
		index: config.index,
		serverless: isServerless(),
		total,
		coverage: Object.fromEntries(
			Object.entries(
				agg<{ buckets: Record<string, { doc_count: number }> }>(
					aggs,
					'coverage',
				)?.buckets ?? {},
			).map(([k, v]) => [k, v.doc_count]),
		),
		sections: agg<Buckets>(aggs, 'sections')?.buckets ?? [],
		pillars: agg<Buckets>(aggs, 'pillars')?.buckets ?? [],
		tones: agg<Buckets>(aggs, 'tones')?.buckets ?? [],
		keywords: agg<Buckets>(aggs, 'keywords')?.buckets ?? [],
		articleTypes: agg<Buckets>(aggs, 'articleTypes')?.buckets ?? [],
		published: agg<Buckets>(aggs, 'published')?.buckets ?? [],
		stored: agg<Buckets>(aggs, 'stored')?.buckets ?? [],
		wordCount: agg<{ values: Record<string, number> }>(aggs, 'wordCount')
			?.values,
		wordCountHist: agg<Buckets>(aggs, 'wordCountHist')?.buckets ?? [],
		wordCountStats: agg(aggs, 'wordCountStats'),
		revisions: agg(aggs, 'revisions'),
		oldest: agg<{ value_as_string?: string }>(aggs, 'oldest')?.value_as_string,
		newest: agg<{ value_as_string?: string }>(aggs, 'newest')?.value_as_string,
		lastStored: agg<{ value_as_string?: string }>(aggs, 'lastStored')
			?.value_as_string,
		freshness: {
			sampled: lags.length,
			live: live.length,
			lagMinutes: summarise(live.map((l) => l.lagMinutes)),
		},
		latest: latest.hits.slice(0, 15).map((h) => toDoc(h._id, h._source)),
		mapping: mapping.ok
			? abbreviateVectors(mapping.value)
			: { error: mapping.error },
		indices: cat.ok ? cat.value : { error: cat.error },
		timings: { total: performance.now() - start, aggTook: r.tookMs },
	};
}

/** A sample of documents with their vectors. Random needs function_score, so falls back to latest. */
async function sample(
	n: number,
	method: 'random' | 'latest',
	fields: EmbeddedField[],
	filters: Filters = {},
	seed = 7,
) {
	const filter = buildFilter(filters);
	const base = filter.length ? { bool: { filter } } : { match_all: {} };
	if (method === 'random') {
		try {
			return {
				method,
				hits: (
					await search('Sample: random', {
						size: n,
						_source: sourceFilter(fields),
						query: {
							function_score: {
								query: base,
								random_score: { seed },
								boost_mode: 'replace',
							},
						},
					})
				).hits,
			};
		} catch {
			// fall through
		}
	}
	return {
		method: 'latest' as const,
		hits: (
			await search('Sample: latest', {
				size: n,
				_source: sourceFilter(fields),
				query: base,
				sort: [{ webPublicationDate: 'desc' }],
			})
		).hits,
	};
}

export async function vectorStats(params: {
	field?: EmbeddedField;
	n?: number;
	method?: 'random' | 'latest';
	knnK?: number;
}) {
	const start = performance.now();
	const field = params.field ?? 'headlineAndStandfirst';
	const n = Math.min(1500, Math.max(20, params.n ?? 500));
	const s = await sample(n, params.method ?? 'random', [...embeddedFields]);
	const docs = s.hits.flatMap((h) => {
		const v = vectorOf(h._source, field);
		return v ? [{ id: h._id, source: h._source!, v, u: normalize(v) }] : [];
	});
	const m = docs.length;
	const norms = docs.map((d) => Math.hypot(...d.v));

	// All-pairs cosine
	const sims = new Float64Array(m * m);
	const pairCos: number[] = [];
	for (let i = 0; i < m; i++) {
		for (let j = i + 1; j < m; j++) {
			const c = dot(docs[i]!.u, docs[j]!.u);
			sims[i * m + j] = c;
			sims[j * m + i] = c;
			pairCos.push(c);
		}
	}
	// Anisotropy after removing the mean direction, which is often most of the "baseline" similarity
	const mu = normalize(
		docs.reduce(
			(acc, d) => acc.map((x, i) => x + d.u[i]!),
			new Array<number>(docs[0]?.u.length ?? 0).fill(0),
		),
	);
	const centred = docs.map((d) =>
		normalize(d.u.map((x, i) => x - mu[i]! * dot(d.u, mu))),
	);
	const centredCos: number[] = [];
	for (let i = 0; i < Math.min(m, 400); i++) {
		for (let j = i + 1; j < Math.min(m, 400); j++) {
			centredCos.push(dot(centred[i]!, centred[j]!));
		}
	}

	// Hubness: how skewed is the number of times each point appears in others' k-NN lists
	const k = Math.min(params.knnK ?? 10, m - 1);
	const occurrences = new Array<number>(m).fill(0);
	const nnCos: number[] = [];
	for (let i = 0; i < m; i++) {
		const row = Array.from({ length: m }, (_, j) => ({
			j,
			c: i === j ? -Infinity : sims[i * m + j]!,
		}));
		row.sort((a, b) => b.c - a.c);
		nnCos.push(row[0]!.c);
		for (const { j } of row.slice(0, k)) {
			occurrences[j]!++;
		}
	}
	const hubs = occurrences
		.map((c, i) => ({ count: c, doc: toDoc(docs[i]!.id, docs[i]!.source) }))
		.sort((a, b) => b.count - a.count);
	const antiHubs = occurrences.filter((c) => c === 0).length;

	// Intrinsic dimensionality from explained variance
	const p = pca(
		docs.map((d) => d.u),
		64,
		40,
	);
	const explained = p.eigenvalues.map((e) => e / p.totalVariance);
	const cumulative = explained.reduce<number[]>(
		(acc, e) => [...acc, (acc.at(-1) ?? 0) + e],
		[],
	);
	const dimsFor = (t: number) => {
		const i = cumulative.findIndex((c) => c >= t);
		return i === -1 ? `>${cumulative.length}` : i + 1;
	};
	// Participation ratio over the computed spectrum: (sum l)^2 / sum l^2
	const sumL = p.eigenvalues.reduce((a, b) => a + b, 0);
	const sumL2 = p.eigenvalues.reduce((a, b) => a + b * b, 0);

	// Per-dimension statistics
	const dim = docs[0]?.v.length ?? 0;
	const dimMean = Array.from(
		{ length: dim },
		(_, i) => docs.reduce((acc, d) => acc + d.u[i]!, 0) / m,
	);
	const dimStd = dimMean.map((mu_i, i) =>
		Math.sqrt(docs.reduce((acc, d) => acc + (d.u[i]! - mu_i) ** 2, 0) / m),
	);

	// Cross-field alignment: same article vs random pairing
	const alignment = embeddedFields.flatMap((a, ai) =>
		embeddedFields.slice(ai + 1).map((b) => {
			const same: number[] = [];
			const diff: number[] = [];
			s.hits.forEach((h, i) => {
				const va = vectorOf(h._source, a);
				const vb = vectorOf(h._source, b);
				const other = s.hits[(i + 1) % s.hits.length];
				const vbOther = vectorOf(other?._source, b);
				if (va && vb) {
					same.push(cosine(va, vb));
				}
				if (va && vbOther) {
					diff.push(cosine(va, vbOther));
				}
			});
			return {
				a,
				b,
				same: summarise(same),
				random: summarise(diff),
			};
		}),
	);

	return {
		field,
		sampleMethod: s.method,
		n: m,
		dim,
		norms: summarise(norms),
		pairwise: { ...summarise(pairCos), hist: histogram(pairCos, 56, -0.4, 1) },
		centredPairwise: {
			...summarise(centredCos),
			hist: histogram(centredCos, 56, -0.4, 1),
		},
		nearestNeighbour: { ...summarise(nnCos), hist: histogram(nnCos, 40, 0, 1) },
		hubness: {
			k,
			skewness: skewness(occurrences),
			antiHubs,
			antiHubShare: antiHubs / m,
			maxOccurrence: hubs[0]?.count ?? 0,
			hist: histogram(
				occurrences,
				Math.min(30, Math.max(...occurrences) + 1),
				0,
				Math.max(...occurrences) + 1,
			),
			topHubs: hubs.slice(0, 8),
		},
		spectrum: {
			explained: explained.slice(0, 64),
			cumulative: cumulative.slice(0, 64),
			dimsFor50: dimsFor(0.5),
			dimsFor80: dimsFor(0.8),
			dimsFor90: dimsFor(0.9),
			participationRatio: (sumL * sumL) / (sumL2 || 1),
		},
		dimensions: { mean: dimMean, std: dimStd },
		alignment,
		timings: { total: performance.now() - start },
	};
}

const tagLabel = (tag: string) =>
	(tag.split('/').at(-1) ?? tag).replace(/-/g, ' ');

/** Projects documents to 2D (UMAP or PCA), and clusters them in the full space with spherical k-means. */
export async function map(params: {
	source: 'query' | 'random' | 'latest';
	text?: string;
	image?: string;
	n?: number;
	field?: EmbeddedField;
	method?: 'umap' | 'pca';
	clusters?: number;
	nNeighbors?: number;
	minDist?: number;
	filters?: Filters;
}) {
	const start = performance.now();
	const field = params.field ?? 'headlineAndStandfirst';
	const n = Math.min(1500, Math.max(10, params.n ?? 600));
	let hits;
	let query: Vec | undefined;
	if (params.source === 'query') {
		query = (await queryVector({ text: params.text, image: params.image }))
			.vector;
		const s = mergeSettings({ field, k: n, size: n });
		hits = (
			await search(
				'Map: k-NN',
				knnBody(query, field, s, params.filters ?? {}, n, [field]),
			)
		).hits;
	} else {
		hits = (await sample(n, params.source, [field], params.filters)).hits;
	}
	const fetched = performance.now();
	const docs = hits.flatMap((h) => {
		const v = vectorOf(h._source, field);
		return v ? [{ hit: h, v: normalize(v) }] : [];
	});
	const vectors = docs.map((d) => d.v);
	let coords: number[][];
	let queryCoord: number[] | undefined;
	const method = docs.length < 15 ? 'pca' : (params.method ?? 'umap');
	if (method === 'umap') {
		const umap = new UMAP({
			nComponents: 2,
			nNeighbors: Math.min(params.nNeighbors ?? 15, docs.length - 1),
			minDist: params.minDist ?? 0.1,
			distanceFn: (a, b) => 1 - dot(a, b),
			random: seededRandom(1),
		});
		coords = umap.fit(vectors);
		if (query) {
			queryCoord = umap.transform([normalize(query)])[0];
		}
	} else {
		const p = pca(vectors, 2);
		coords = vectors.map((v) => p.project(v));
		if (query) {
			queryCoord = p.project(normalize(query));
		}
	}
	const projected = performance.now();

	const k = Math.max(1, Math.min(params.clusters ?? 8, docs.length));
	const { assignment, centroids } = kmeans(vectors, k);
	// Label clusters by keyword tags over-represented in them (lift x support)
	const globalTags = new Map<string, number>();
	docs.forEach((d) =>
		((d.hit._source?.keywordTagIds as string[] | undefined) ?? []).forEach(
			(t) => globalTags.set(t, (globalTags.get(t) ?? 0) + 1),
		),
	);
	const clusters = centroids.map((c, ci) => {
		const members = docs.filter((_, i) => assignment[i] === ci);
		const tags = new Map<string, number>();
		members.forEach((d) =>
			((d.hit._source?.keywordTagIds as string[] | undefined) ?? []).forEach(
				(t) => tags.set(t, (tags.get(t) ?? 0) + 1),
			),
		);
		const label = [...tags.entries()]
			.filter(([, c2]) => c2 >= Math.min(2, members.length))
			.map(([t, c2]) => ({
				t,
				s:
					(c2 / members.length) *
					Math.log((docs.length + 1) / (globalTags.get(t) ?? 1)) *
					Math.sqrt(c2),
			}))
			.sort((a, b) => b.s - a.s)
			.slice(0, 3)
			.map((x) => tagLabel(x.t));
		const cohesion = members.length
			? members.reduce((acc, d) => acc + dot(d.v, c), 0) / members.length
			: 0;
		const sections = new Map<string, number>();
		members.forEach((d) => {
			const sec = d.hit._source?.sectionId as string;
			sections.set(sec, (sections.get(sec) ?? 0) + 1);
		});
		return {
			id: ci,
			size: members.length,
			label: label.length ? label : ['(unlabelled)'],
			cohesion,
			topSections: [...sections.entries()]
				.sort((a, b) => b[1] - a[1])
				.slice(0, 3),
		};
	});
	// Purity of clusters with respect to section, a quick sanity check of semantic structure
	const purity =
		clusters.reduce((acc, c) => acc + (c.topSections[0]?.[1] ?? 0), 0) /
		(docs.length || 1);

	const xs = coords.map((c) => c[0]!);
	const ys = coords.map((c) => c[1]!);
	const all = queryCoord ? [...coords, queryCoord] : coords;
	const minX = Math.min(...all.map((c) => c[0]!));
	const maxX = Math.max(...all.map((c) => c[0]!));
	const minY = Math.min(...all.map((c) => c[1]!));
	const maxY = Math.max(...all.map((c) => c[1]!));
	const nx = (x: number) => (x - minX) / (maxX - minX || 1);
	const ny = (y: number) => (y - minY) / (maxY - minY || 1);
	return {
		method,
		field,
		points: docs.map((d, i) => ({
			...toDoc(d.hit._id, d.hit._source),
			x: nx(xs[i]!),
			y: ny(ys[i]!),
			cluster: assignment[i],
			score: d.hit._score,
			queryCosine: query ? dot(d.v, normalize(query)) : undefined,
		})),
		query: queryCoord
			? { x: nx(queryCoord[0]!), y: ny(queryCoord[1]!) }
			: undefined,
		clusters,
		purity,
		timings: {
			fetch: fetched - start,
			project: projected - fetched,
			cluster: performance.now() - projected,
			total: performance.now() - start,
		},
	};
}

const seededRandom = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};

/**
 * ANN recall against exact search. Exact uses the k-NN plugin's knn_score script where supported (not on
 * Serverless), otherwise brute force in this process over a filtered subset, fetched whole.
 */
export async function recall(params: {
	field?: EmbeddedField;
	k?: number;
	queries?: number;
	queryTexts?: string[];
	filters?: Filters;
	exact?: 'auto' | 'script' | 'bruteforce';
	efSearch?: number;
}) {
	const start = performance.now();
	const field = params.field ?? 'headlineAndStandfirst';
	const k = Math.min(100, Math.max(1, params.k ?? 10));
	const filters = params.filters ?? {};
	const s = mergeSettings({ field, k, size: k, efSearch: params.efSearch });

	// Queries: given texts (embedded, cached), or stored document vectors (no Bedrock calls)
	let queries: Array<{ label: string; vector: Vec; selfId?: string }>;
	if (params.queryTexts?.length) {
		queries = await Promise.all(
			params.queryTexts.map(async (t) => ({
				label: t,
				vector: (await embedText(t)).vector,
			})),
		);
	} else {
		const sampled = await sample(
			Math.min(50, params.queries ?? 20),
			'random',
			[field],
			{},
			99,
		);
		queries = sampled.hits.flatMap((h) => {
			const v = vectorOf(h._source, field);
			return v
				? [
						{
							label: toDoc(h._id, h._source).headline,
							vector: v,
							selfId: h._id,
						},
					]
				: [];
		});
	}

	const filter = buildFilter(filters);
	let exactMethod = params.exact ?? 'auto';
	let corpus: Array<{ id: string; u: Vec }> | undefined;
	let corpusSize: number | undefined;
	let note: string | undefined;

	const exactScript = async (vector: Vec) =>
		search('Exact: knn_score script', {
			size: k,
			_source: false,
			query: {
				script_score: {
					query: filter.length ? { bool: { filter } } : { match_all: {} },
					script: {
						source: 'knn_score',
						lang: 'knn',
						params: {
							field: vectorPath(field),
							query_value: vector,
							space_type: config.model.spaceType,
						},
					},
				},
			},
		});

	if (exactMethod !== 'bruteforce' && queries[0]) {
		try {
			await exactScript(queries[0].vector);
			exactMethod = 'script';
		} catch (error) {
			if (exactMethod === 'script') {
				throw error;
			}
			exactMethod = 'bruteforce';
			note = `knn_score script unavailable (${String(error).slice(0, 160)}), using brute force over the filtered subset`;
		}
	}
	if (exactMethod === 'bruteforce') {
		corpusSize = await count(
			'Recall: subset size',
			filter.length ? { bool: { filter } } : undefined,
		);
		if (corpusSize > 10_000) {
			throw new Error(
				`Brute force needs the filtered subset to be at most 10,000 documents, it has ${corpusSize}. Narrow the filters (e.g. a date range).`,
			);
		}
		const r = await search('Recall: fetch subset', {
			size: corpusSize,
			_source: [vectorPath(field)],
			query: filter.length ? { bool: { filter } } : { match_all: {} },
		});
		corpus = r.hits.flatMap((h) => {
			const v = vectorOf(h._source, field);
			return v ? [{ id: h._id, u: normalize(v) }] : [];
		});
	}

	const perQuery = [];
	for (const q of queries) {
		const annStart = performance.now();
		const ann = await search('Recall: ANN', {
			...knnBody(q.vector, field, s, filters, k),
			_source: false,
		});
		const annMs = performance.now() - annStart;
		const postStart = performance.now();
		const post = filter.length
			? await search('Recall: ANN post-filter', {
					...knnBody(q.vector, field, { ...s, filterMode: 'post' }, filters, k),
					_source: false,
				})
			: undefined;
		const postMs = performance.now() - postStart;
		let exactIds: string[];
		let exactMs: number;
		const exactStart = performance.now();
		if (exactMethod === 'script') {
			exactIds = (await exactScript(q.vector)).hits.map((h) => h._id);
			exactMs = performance.now() - exactStart;
		} else {
			const u = normalize(q.vector);
			exactIds = corpus!
				.map((d) => ({ id: d.id, c: dot(d.u, u) }))
				.sort((a, b) => b.c - a.c)
				.slice(0, k)
				.map((d) => d.id);
			exactMs = performance.now() - exactStart;
		}
		const truth = new Set(exactIds);
		const annIds = ann.hits.map((h) => h._id);
		perQuery.push({
			label: q.label,
			recall:
				annIds.filter((id) => truth.has(id)).length / (exactIds.length || 1),
			postFilterRecall: post
				? post.hits.filter((h) => truth.has(h._id)).length /
					(exactIds.length || 1)
				: undefined,
			postFilterReturned: post?.hits.length,
			annMs,
			annTook: ann.tookMs,
			postMs: post ? postMs : undefined,
			exactMs,
			selfFirst: q.selfId ? annIds[0] === q.selfId : undefined,
		});
	}
	const recalls = perQuery.map((q) => q.recall);
	const postRecalls = perQuery.flatMap((q) =>
		q.postFilterRecall === undefined ? [] : [q.postFilterRecall],
	);
	return {
		field,
		k,
		exactMethod,
		note,
		corpusSize: corpus?.length ?? corpusSize,
		filtered: filter.length > 0,
		recall: summarise(recalls),
		postFilterRecall: postRecalls.length ? summarise(postRecalls) : undefined,
		annLatency: summarise(perQuery.map((q) => q.annMs)),
		exactLatency: summarise(perQuery.map((q) => q.exactMs)),
		perQuery,
		timings: { total: performance.now() - start },
	};
}

/** Load test of the k-NN or BM25 path only: query vectors are pre-computed, so Bedrock isn't in the loop. */
export async function bench(params: {
	field?: EmbeddedField;
	mode?: 'knn' | 'lexical' | 'filtered-knn';
	requests?: number;
	concurrency?: number;
	k?: number;
	filters?: Filters;
}) {
	const field = params.field ?? 'headlineAndStandfirst';
	const total = Math.min(1000, Math.max(1, params.requests ?? 100));
	const concurrency = Math.min(32, Math.max(1, params.concurrency ?? 4));
	const k = params.k ?? 10;
	const mode = params.mode ?? 'knn';
	const s = mergeSettings({ field, k, size: k });
	const sampled = await sample(Math.min(200, total), 'random', [field], {}, 5);
	const pool = sampled.hits.flatMap((h) => {
		const v = vectorOf(h._source, field);
		return v ? [{ v, text: toDoc(h._id, h._source).headline }] : [];
	});
	if (!pool.length) {
		throw new Error('No documents to build queries from');
	}
	const c = await getClient();
	const samples: Array<{ rtt: number; took: number; ok: boolean; at: number }> =
		[];
	let next = 0;
	const t0 = performance.now();
	const worker = async () => {
		while (next < total) {
			const i = next++;
			const q = pool[i % pool.length]!;
			const body =
				mode === 'lexical'
					? {
							size: k,
							_source: false,
							query: {
								multi_match: {
									query: q.text,
									fields: [
										'headline.value^3',
										'standfirst.value^2',
										'bodyTextPreview.value',
									],
								},
							},
						}
					: {
							...knnBody(
								q.v,
								field,
								s,
								mode === 'filtered-knn' ? (params.filters ?? {}) : {},
								k,
							),
							_source: false,
						};
			const st = performance.now();
			try {
				const r = await c.search({ index: config.index, body: body });
				samples.push({
					rtt: performance.now() - st,
					took: r.body.took,
					ok: true,
					at: performance.now() - t0,
				});
			} catch {
				samples.push({
					rtt: performance.now() - st,
					took: 0,
					ok: false,
					at: performance.now() - t0,
				});
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));
	const elapsed = performance.now() - t0;
	const ok = samples.filter((x) => x.ok);
	const rtts = ok.map((x) => x.rtt);
	return {
		mode,
		field,
		k,
		concurrency,
		requests: total,
		errors: samples.length - ok.length,
		elapsedMs: elapsed,
		qps: (samples.length / elapsed) * 1000,
		rtt: summarise(rtts),
		took: summarise(ok.map((x) => x.took)),
		hist: histogram(rtts, 30),
		timeline: samples.map((x) => [
			Math.round(x.at),
			Math.round(x.rtt * 10) / 10,
			x.ok ? 1 : 0,
		]),
	};
}

/**
 * Runs a raw _search body. Macros: {"$embed": "text"} becomes the text's Marengo vector,
 * {"$vectorOf": {"id": "...", "field": "headline"}} becomes a stored vector.
 */
export async function raw(params: { body: unknown }) {
	const start = performance.now();
	const expansions: string[] = [];
	const expand = async (value: unknown): Promise<unknown> => {
		if (Array.isArray(value)) {
			return Promise.all(value.map(expand));
		}
		if (value && typeof value === 'object') {
			const o = value as Record<string, unknown>;
			if (typeof o.$embed === 'string') {
				expansions.push(`$embed("${o.$embed}")`);
				return (await embedText(o.$embed)).vector;
			}
			if (o.$vectorOf && typeof o.$vectorOf === 'object') {
				const { id, field } = o.$vectorOf as {
					id: string;
					field: EmbeddedField;
				};
				const r = await search('Raw: $vectorOf', {
					size: 1,
					_source: [vectorPath(field)],
					query: { ids: { values: [id] } },
				});
				const v = vectorOf(r.hits[0]?._source, field);
				if (!v) {
					throw new Error(`No ${field} vector for ${id}`);
				}
				expansions.push(`$vectorOf(${id}, ${field})`);
				return v;
			}
			return Object.fromEntries(
				await Promise.all(
					Object.entries(o).map(
						async ([k, v]) => [k, await expand(v)] as const,
					),
				),
			);
		}
		return value;
	};
	const body = (await expand(params.body)) as Record<string, unknown>;
	const r = await search('Raw console', body);
	return {
		expansions,
		request: r.request,
		response: abbreviateVectors(r.raw),
		tookMs: r.tookMs,
		rttMs: r.rttMs,
		timings: { total: performance.now() - start },
	};
}

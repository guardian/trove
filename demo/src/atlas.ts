import { UMAP } from 'umap-js';
import { type EmbeddedField, isEmbeddedField, vectorPath } from './config.ts';
import { buildFilter, type Filters } from './filters.ts';
import { search } from './os.ts';
import { knnBody, mergeSettings, queryVector, vectorOf } from './search.ts';
import { dot, normalize, type Vec } from './vec.ts';

/**
 * A fixed map of the article embedding space: one UMAP fitted over a large sample of articles and cached in
 * memory, so the layout stays put while queries and their results are projected onto it.
 */

export type AtlasParams = {
	field?: EmbeddedField;
	n?: number;
	nNeighbors?: number;
	minDist?: number;
	filters?: Filters;
	rebuild?: boolean;
};

type Point = {
	id: string;
	headline: string;
	sectionId?: string;
	pillarId?: string;
	webPublicationDate?: string;
	x: number;
	y: number;
	/** Coarse and fine region (2D k-means) */
	region: number;
	subregion: number;
};

type Region = { id: number; x: number; y: number; size: number; label: string };

type Atlas = {
	key: string;
	field: EmbeddedField;
	filters: Filters;
	umap: UMAP;
	vectors: Vec[];
	points: Point[];
	byId: Map<string, number>;
	toUnit: (c: number[]) => { x: number; y: number };
	regions: Region[];
	subregions: Region[];
	builtAt: string;
	timings: { fetch: number; project: number; regions: number };
};

type Progress = { stage: string; done: number; total: number };

const PAGE = 500;
const atlases = new Map<string, Promise<Atlas>>();
const progress = new Map<string, Progress>();

const normaliseParams = (p: AtlasParams) => {
	const field = isEmbeddedField(p.field) ? p.field : 'headlineAndStandfirst';
	const n = Math.min(20_000, Math.max(50, Math.round(Number(p.n) || 10_000)));
	const nNeighbors = Math.min(
		100,
		Math.max(2, Math.round(Number(p.nNeighbors) || 15)),
	);
	const minDist = Math.min(1, Math.max(0, Number(p.minDist ?? 0.1)));
	const filters = p.filters ?? {};
	const key = JSON.stringify({ field, n, nNeighbors, minDist, filters });
	return { field, n, nNeighbors, minDist, filters, key };
};

/** The latest n articles with a vector for the field, paged with search_after as it can be over 10k. */
async function fetchSample(
	field: EmbeddedField,
	n: number,
	filters: Filters,
	report: (done: number) => void,
) {
	const filter = buildFilter(filters);
	const docs: Array<{ id: string; source: Record<string, unknown>; v: Vec }> =
		[];
	const seen = new Set<string>();
	let after: unknown[] | undefined;
	while (docs.length < n) {
		const r = await search(
			`Map: sample page ${Math.floor(docs.length / PAGE) + 1}`,
			{
				size: PAGE,
				_source: [
					'headline.value',
					'sectionId',
					'pillarId',
					'webPublicationDate',
					'keywordTagIds',
					vectorPath(field),
				],
				query: { bool: { filter } },
				sort: [{ webPublicationDate: 'desc' }, { storedAt: 'desc' }],
				...(after ? { search_after: after } : {}),
			},
		);
		for (const h of r.hits) {
			const v = vectorOf(h._source, field);
			if (v && !seen.has(h._id) && docs.length < n) {
				seen.add(h._id);
				docs.push({ id: h._id, source: h._source ?? {}, v: normalize(v) });
			}
		}
		report(docs.length);
		after = r.hits.at(-1)?.sort;
		if (r.hits.length < PAGE || !after) {
			break;
		}
	}
	return docs;
}

/** Plain Euclidean k-means++ in 2D, for map regions that are spatially compact so their labels sit on them. */
function kmeans2d(xy: Array<[number, number]>, k: number, iterations = 40) {
	const n = xy.length;
	k = Math.max(1, Math.min(k, n));
	const rand = seededRandom(42);
	const d2 = (a: [number, number], b: [number, number]) =>
		(a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
	const centroids: Array<[number, number]> = [xy[Math.floor(rand() * n)]!];
	const nearest = xy.map((p) => d2(p, centroids[0]!));
	while (centroids.length < k) {
		const total = nearest.reduce((s, x) => s + x, 0);
		let r = rand() * total;
		let idx = 0;
		for (; idx < n - 1; idx++) {
			r -= nearest[idx]!;
			if (r <= 0) {
				break;
			}
		}
		const c = xy[idx]!;
		centroids.push([c[0], c[1]]);
		xy.forEach((p, i) => (nearest[i] = Math.min(nearest[i]!, d2(p, c))));
	}
	const assignment = new Array<number>(n).fill(0);
	for (let it = 0; it < iterations; it++) {
		let changed = false;
		for (let i = 0; i < n; i++) {
			let best = 0;
			let bestD = Infinity;
			for (let ci = 0; ci < centroids.length; ci++) {
				const d = d2(xy[i]!, centroids[ci]!);
				if (d < bestD) {
					bestD = d;
					best = ci;
				}
			}
			if (assignment[i] !== best) {
				assignment[i] = best;
				changed = true;
			}
		}
		const sums = centroids.map(() => ({ x: 0, y: 0, n: 0 }));
		xy.forEach((p, i) => {
			const s = sums[assignment[i]!]!;
			s.x += p[0];
			s.y += p[1];
			s.n++;
		});
		sums.forEach((s, ci) => {
			if (s.n) {
				centroids[ci] = [s.x / s.n, s.y / s.n];
			}
		});
		if (!changed && it > 0) {
			break;
		}
	}
	return { assignment, centroids };
}

const tagLabel = (tag: string) =>
	(tag.split('/').at(-1) ?? tag).replace(/-/g, ' ');

/** Names each region by the keyword tags most over-represented in it (tf-idf), falling back to its top section. */
function regionsOf(
	points: Point[],
	sources: Array<Record<string, unknown>>,
	k: number,
	key: 'region' | 'subregion',
): Region[] {
	const { assignment, centroids } = kmeans2d(
		points.map((p) => [p.x, p.y]),
		k,
	);
	assignment.forEach((a, i) => (points[i]![key] = a));
	const tagsOf = (i: number) =>
		(sources[i]?.keywordTagIds as string[] | undefined) ?? [];
	const docFreq = new Map<string, number>();
	points.forEach((_, i) =>
		new Set(tagsOf(i)).forEach((t) =>
			docFreq.set(t, (docFreq.get(t) ?? 0) + 1),
		),
	);
	return centroids.map(([x, y], ci) => {
		const members = points.flatMap((_, i) => (assignment[i] === ci ? [i] : []));
		const tags = new Map<string, number>();
		const sections = new Map<string, number>();
		members.forEach((i) => {
			new Set(tagsOf(i)).forEach((t) => tags.set(t, (tags.get(t) ?? 0) + 1));
			const s = points[i]!.sectionId ?? '';
			sections.set(s, (sections.get(s) ?? 0) + 1);
		});
		const best = [...tags.entries()]
			.filter(([, c]) => c >= Math.min(3, Math.max(1, members.length / 10)))
			.map(([t, c]) => ({
				t,
				s:
					(c / members.length) *
					Math.log((points.length + 1) / (docFreq.get(t) ?? 1)),
			}))
			.sort((a, b) => b.s - a.s)
			.slice(0, 2)
			.map((x) => tagLabel(x.t));
		const topSection = [...sections.entries()].sort((a, b) => b[1] - a[1])[0];
		return {
			id: ci,
			x,
			y,
			size: members.length,
			label: best.length ? best.join(' · ') : (topSection?.[0] ?? ''),
		};
	});
}

async function build(p: ReturnType<typeof normaliseParams>): Promise<Atlas> {
	const start = performance.now();
	const report = (stage: string, done: number, total: number) =>
		progress.set(p.key, { stage, done, total });
	report('fetching', 0, p.n);
	const docs = await fetchSample(p.field, p.n, p.filters, (done) =>
		report('fetching', done, p.n),
	);
	if (docs.length < 3) {
		throw new Error(
			`Only ${docs.length} articles have a ${p.field} vector (with these filters), too few to map`,
		);
	}
	const fetched = performance.now();
	const vectors = docs.map((d) => d.v);
	const umap = new UMAP({
		nComponents: 2,
		nNeighbors: Math.min(p.nNeighbors, docs.length - 1),
		minDist: p.minDist,
		distanceFn: (a, b) => 1 - dot(a, b),
		random: seededRandom(1),
	});
	report('finding neighbours', 0, 1);
	// Let the progress poll see the stage change before the synchronous nearest-neighbour step
	await new Promise((resolve) => setTimeout(resolve, 0));
	const epochs = umap.initializeFit(vectors);
	await new Promise<void>((resolve) => {
		let epoch = 0;
		const step = () => {
			const end = Math.min(epochs, epoch + 10);
			for (; epoch < end; epoch++) {
				umap.step();
			}
			report('laying out', epoch, epochs);
			if (epoch < epochs) {
				setImmediate(step);
			} else {
				resolve();
			}
		};
		step();
	});
	const coords = umap.getEmbedding();
	const projected = performance.now();

	// Scale to the unit square by the 0.5th-99.5th percentiles, so a few far-flung islands can't squash the
	// rest into a corner. Outliers are clamped to the edge.
	const range = (values: number[]) => {
		const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
		const lo = sorted[Math.floor(0.005 * (sorted.length - 1))] ?? 0;
		const hi = sorted[Math.ceil(0.995 * (sorted.length - 1))] ?? 1;
		const pad = (hi - lo || 1) * 0.03;
		return [lo - pad, hi + pad] as const;
	};
	const [minX, maxX] = range(coords.map((c) => c[0]!));
	const [minY, maxY] = range(coords.map((c) => c[1]!));
	// Keep the aspect ratio, centred in the unit square
	const span = Math.max(maxX - minX, maxY - minY) || 1;
	const ox = (span - (maxX - minX)) / 2;
	const oy = (span - (maxY - minY)) / 2;
	const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
	const toUnit = (c: number[]) => ({
		x: clamp01((c[0]! - minX + ox) / span),
		y: clamp01((c[1]! - minY + oy) / span),
	});

	const points: Point[] = docs.map((d, i) => ({
		id: d.id,
		headline:
			(d.source.headline as { value?: string } | undefined)?.value ?? d.id,
		sectionId: d.source.sectionId as string | undefined,
		pillarId: d.source.pillarId as string | undefined,
		webPublicationDate: d.source.webPublicationDate as string | undefined,
		...toUnit(coords[i]!),
		region: 0,
		subregion: 0,
	}));
	report('labelling regions', 0, 1);
	const sources = docs.map((d) => d.source);
	const coarse = Math.min(
		24,
		Math.max(4, Math.round(Math.sqrt(points.length) / 7)),
	);
	const regions = regionsOf(points, sources, coarse, 'region');
	const subregions = regionsOf(
		points,
		sources,
		Math.min(points.length, coarse * 5),
		'subregion',
	);
	progress.delete(p.key);
	return {
		key: p.key,
		field: p.field,
		filters: p.filters,
		umap,
		vectors,
		points,
		byId: new Map(points.map((pt, i) => [pt.id, i])),
		toUnit,
		regions,
		subregions,
		builtAt: new Date().toISOString(),
		timings: {
			fetch: fetched - start,
			project: projected - fetched,
			regions: performance.now() - projected,
		},
	};
}

const getAtlas = (params: AtlasParams) => {
	const p = normaliseParams(params);
	if (params.rebuild) {
		atlases.delete(p.key);
	}
	let atlas = atlases.get(p.key);
	if (!atlas) {
		atlas = build(p);
		atlases.set(p.key, atlas);
		atlas.catch(() => {
			atlases.delete(p.key);
			progress.delete(p.key);
		});
	}
	return atlas;
};

/** The map's points and regions. Built on first request (tens of seconds for 10k), then cached until restart. */
export async function atlas(params: AtlasParams) {
	const start = performance.now();
	const cached = !params.rebuild && atlases.has(normaliseParams(params).key);
	const a = await getAtlas(params);
	return {
		key: a.key,
		field: a.field,
		builtAt: a.builtAt,
		cached,
		timings: { ...a.timings, total: performance.now() - start },
		points: a.points,
		regions: a.regions,
		subregions: a.subregions,
	};
}

export const atlasProgress = (params: AtlasParams) =>
	progress.get(normaliseParams(params).key);

/**
 * Projects a query onto the map, with its k-NN results from the whole index (with the map's filters). Results
 * outside the sample are placed with UMAP's transform, i.e. near their nearest neighbours in the map.
 */
export async function locate(
	params: AtlasParams & { text?: string; image?: string; k?: number },
) {
	const start = performance.now();
	const a = await getAtlas(params);
	const { vector, embed } = await queryVector({
		text: params.text,
		image: params.image,
	});
	const q = normalize(vector);
	const k = Math.min(200, Math.max(1, Math.round(Number(params.k) || 50)));
	const r = await search(
		'Map: query k-NN',
		knnBody(
			q,
			a.field,
			mergeSettings({ field: a.field, k, size: k }),
			a.filters,
			k,
			[a.field],
		),
	);
	const searched = performance.now();
	const outside = r.hits.filter(
		(h) => !a.byId.has(h._id) && vectorOf(h._source, a.field),
	);
	const transformed = a.umap.transform([
		q,
		...outside.map((h) => normalize(vectorOf(h._source, a.field)!)),
	]);
	const placed = new Map(
		outside.map((h, i) => [h._id, a.toUnit(transformed[i + 1]!)]),
	);
	const results = r.hits.flatMap((h, i) => {
		const v = vectorOf(h._source, a.field);
		const inMap = a.byId.get(h._id);
		const at = inMap !== undefined ? a.points[inMap] : placed.get(h._id);
		if (!v || !at) {
			return [];
		}
		return [
			{
				id: h._id,
				rank: i + 1,
				cosine: dot(q, normalize(v)),
				headline:
					(h._source?.headline as { value?: string } | undefined)?.value ??
					h._id,
				sectionId: h._source?.sectionId as string | undefined,
				pillarId: h._source?.pillarId as string | undefined,
				webPublicationDate: h._source?.webPublicationDate as string | undefined,
				x: at.x,
				y: at.y,
				inMap: inMap !== undefined,
			},
		];
	});
	const query = a.toUnit(transformed[0]!);
	const nearestRegion = (regions: Region[]) =>
		regions.reduce((best, rg) =>
			(rg.x - query.x) ** 2 + (rg.y - query.y) ** 2 <
			(best.x - query.x) ** 2 + (best.y - query.y) ** 2
				? rg
				: best,
		);
	return {
		key: a.key,
		query: {
			...query,
			region: nearestRegion(a.regions).id,
			subregion: nearestRegion(a.subregions).id,
		},
		results,
		// Cosine of the query to every point on the map, rounded to keep the payload small
		cosines: a.vectors.map((v) => Math.round(dot(q, v) * 1000) / 1000),
		embed,
		timings: {
			embed: embed.ms,
			search: r.tookMs,
			project: performance.now() - searched,
			total: performance.now() - start,
		},
	};
}

function seededRandom(seed: number) {
	return () => {
		seed = (seed * 1664525 + 1013904223) % 4294967296;
		return seed / 4294967296;
	};
}

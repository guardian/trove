/** Small, dependency-free vector maths for the demo. Vectors are plain number arrays. */

export type Vec = number[];

export const dot = (a: Vec, b: Vec): number => {
	let s = 0;
	for (let i = 0; i < a.length; i++) {
		s += a[i]! * b[i]!;
	}
	return s;
};

export const norm = (a: Vec): number => Math.sqrt(dot(a, a));

export const normalize = (a: Vec): Vec => {
	const n = norm(a) || 1;
	return a.map((x) => x / n);
};

export const cosine = (a: Vec, b: Vec): number =>
	dot(a, b) / ((norm(a) || 1) * (norm(b) || 1));

export const add = (a: Vec, b: Vec, scaleB = 1): Vec =>
	a.map((x, i) => x + b[i]! * scaleB);

export const mean = (vectors: Vec[]): Vec => {
	const dim = vectors[0]?.length ?? 0;
	const m = new Array<number>(dim).fill(0);
	for (const v of vectors) {
		for (let i = 0; i < dim; i++) {
			m[i]! += v[i]!;
		}
	}
	return m.map((x) => x / (vectors.length || 1));
};

/** Spherical interpolation between two directions, so every step stays on the unit sphere. */
export const slerp = (a: Vec, b: Vec, t: number): Vec => {
	const na = normalize(a);
	const nb = normalize(b);
	const omega = Math.acos(Math.min(1, Math.max(-1, dot(na, nb))));
	if (omega < 1e-6) {
		return na;
	}
	const s = Math.sin(omega);
	const wa = Math.sin((1 - t) * omega) / s;
	const wb = Math.sin(t * omega) / s;
	return na.map((x, i) => wa * x + wb * nb[i]!);
};

/** OpenSearch's cosinesimil score is (1 + cos) / 2. */
export const scoreToCosine = (score: number): number => 2 * score - 1;

export const percentile = (sorted: number[], p: number): number => {
	if (sorted.length === 0) {
		return NaN;
	}
	const idx = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
	);
	return sorted[idx]!;
};

export const summarise = (values: number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	const n = sorted.length;
	const avg = sorted.reduce((s, x) => s + x, 0) / (n || 1);
	const variance = sorted.reduce((s, x) => s + (x - avg) ** 2, 0) / (n || 1);
	return {
		n,
		min: sorted[0] ?? NaN,
		max: sorted[n - 1] ?? NaN,
		mean: avg,
		std: Math.sqrt(variance),
		p50: percentile(sorted, 50),
		p90: percentile(sorted, 90),
		p95: percentile(sorted, 95),
		p99: percentile(sorted, 99),
	};
};

export const histogram = (
	values: number[],
	bins: number,
	min?: number,
	max?: number,
) => {
	const lo = min ?? Math.min(...values);
	const hi = max ?? Math.max(...values);
	const width = (hi - lo) / bins || 1;
	const counts = new Array<number>(bins).fill(0);
	for (const v of values) {
		const i = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / width)));
		counts[i]!++;
	}
	return { min: lo, max: hi, width, counts };
};

/**
 * Top principal components by power iteration with deflation on the covariance matrix.
 * Returns the components, their eigenvalues and the total variance, for explained-variance stats.
 */
export const pca = (vectors: Vec[], components: number, iterations = 60) => {
	const n = vectors.length;
	const dim = vectors[0]?.length ?? 0;
	const mu = mean(vectors);
	const centred = vectors.map((v) => v.map((x, i) => x - mu[i]!));
	// Covariance as a flat dim x dim matrix
	const cov = new Float64Array(dim * dim);
	for (const v of centred) {
		for (let i = 0; i < dim; i++) {
			const vi = v[i]!;
			if (vi === 0) {
				continue;
			}
			const row = i * dim;
			for (let j = i; j < dim; j++) {
				cov[row + j]! += vi * v[j]!;
			}
		}
	}
	for (let i = 0; i < dim; i++) {
		for (let j = i; j < dim; j++) {
			const value = cov[i * dim + j]! / Math.max(1, n - 1);
			cov[i * dim + j] = value;
			cov[j * dim + i] = value;
		}
	}
	let totalVariance = 0;
	for (let i = 0; i < dim; i++) {
		totalVariance += cov[i * dim + i]!;
	}
	const eigenvectors: Vec[] = [];
	const eigenvalues: number[] = [];
	const k = Math.min(components, dim, Math.max(1, n - 1));
	for (let c = 0; c < k; c++) {
		let v: Vec = Array.from({ length: dim }, (_, i) => Math.sin(i * 7.3 + c));
		v = normalize(v);
		let lambda = 0;
		for (let it = 0; it < iterations; it++) {
			const w = new Array<number>(dim).fill(0);
			for (let i = 0; i < dim; i++) {
				let s = 0;
				const row = i * dim;
				for (let j = 0; j < dim; j++) {
					s += cov[row + j]! * v[j]!;
				}
				w[i] = s;
			}
			lambda = norm(w);
			if (lambda === 0) {
				break;
			}
			v = w.map((x) => x / lambda);
		}
		eigenvectors.push(v);
		eigenvalues.push(lambda);
		// Deflate
		for (let i = 0; i < dim; i++) {
			for (let j = 0; j < dim; j++) {
				cov[i * dim + j]! -= lambda * v[i]! * v[j]!;
			}
		}
	}
	const project = (vec: Vec, dims = 2): number[] =>
		eigenvectors
			.slice(0, dims)
			.map((e) => e.reduce((s, x, i) => s + x * (vec[i]! - mu[i]!), 0));
	return { eigenvectors, eigenvalues, totalVariance, mean: mu, project };
};

/** k-means++ on unit-normalised vectors, i.e. spherical k-means. */
export const kmeans = (vectors: Vec[], k: number, iterations = 30) => {
	const data = vectors.map(normalize);
	const n = data.length;
	k = Math.max(1, Math.min(k, n));
	// Deterministic seeded random, so the same sample clusters the same way
	let seed = 42;
	const rand = () => {
		seed = (seed * 1664525 + 1013904223) % 4294967296;
		return seed / 4294967296;
	};
	const centroids: Vec[] = [data[Math.floor(rand() * n)]!];
	while (centroids.length < k) {
		const d2 = data.map((v) =>
			Math.min(...centroids.map((c) => 1 - dot(v, c))),
		);
		const total = d2.reduce((s, x) => s + x, 0);
		let r = rand() * total;
		let idx = 0;
		for (; idx < n - 1; idx++) {
			r -= d2[idx]!;
			if (r <= 0) {
				break;
			}
		}
		centroids.push(data[idx]!);
	}
	const assignment = new Array<number>(n).fill(0);
	for (let it = 0; it < iterations; it++) {
		let changed = false;
		for (let i = 0; i < n; i++) {
			let best = 0;
			let bestSim = -Infinity;
			for (let c = 0; c < k; c++) {
				const s = dot(data[i]!, centroids[c]!);
				if (s > bestSim) {
					bestSim = s;
					best = c;
				}
			}
			if (assignment[i] !== best) {
				assignment[i] = best;
				changed = true;
			}
		}
		for (let c = 0; c < k; c++) {
			const members = data.filter((_, i) => assignment[i] === c);
			if (members.length) {
				centroids[c] = normalize(mean(members));
			}
		}
		if (!changed && it > 0) {
			break;
		}
	}
	return { assignment, centroids };
};

/** Maximal Marginal Relevance: trades relevance to the query against similarity to what's already picked. */
export const mmr = <T extends { vector: Vec; relevance: number }>(
	candidates: T[],
	lambda: number,
	size: number,
): T[] => {
	const picked: T[] = [];
	const remaining = [...candidates];
	while (picked.length < size && remaining.length) {
		let bestIdx = 0;
		let bestScore = -Infinity;
		remaining.forEach((c, i) => {
			const redundancy = picked.length
				? Math.max(...picked.map((p) => cosine(c.vector, p.vector)))
				: 0;
			const score = lambda * c.relevance - (1 - lambda) * redundancy;
			if (score > bestScore) {
				bestScore = score;
				bestIdx = i;
			}
		});
		picked.push(remaining.splice(bestIdx, 1)[0]!);
	}
	return picked;
};

/** Rank-biased overlap (Webber et al.), extrapolated, for comparing two ranked lists. */
export const rbo = (a: string[], b: string[], p = 0.9): number => {
	const depth = Math.min(a.length, b.length);
	if (depth === 0) {
		return 0;
	}
	const seenA = new Set<string>();
	const seenB = new Set<string>();
	let overlap = 0;
	let sum = 0;
	for (let d = 1; d <= depth; d++) {
		const x = a[d - 1]!;
		const y = b[d - 1]!;
		if (x === y) {
			overlap++;
		} else {
			if (seenB.has(x)) {
				overlap++;
			}
			if (seenA.has(y)) {
				overlap++;
			}
		}
		seenA.add(x);
		seenB.add(y);
		sum += (overlap / d) * p ** d;
	}
	return ((1 - p) / p) * sum + (overlap / depth) * p ** depth;
};

export const jaccard = (a: string[], b: string[]): number => {
	const sa = new Set(a);
	const sb = new Set(b);
	const inter = [...sa].filter((x) => sb.has(x)).length;
	return inter / (new Set([...sa, ...sb]).size || 1);
};

/** Sample skewness, used for hubness (skew of k-occurrence counts). */
export const skewness = (values: number[]): number => {
	const n = values.length;
	const m = values.reduce((s, x) => s + x, 0) / n;
	const m2 = values.reduce((s, x) => s + (x - m) ** 2, 0) / n;
	const m3 = values.reduce((s, x) => s + (x - m) ** 3, 0) / n;
	return m2 === 0 ? 0 : m3 / m2 ** 1.5;
};

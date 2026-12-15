import path from 'node:path';
import express, {
	type NextFunction,
	type Request,
	type Response,
} from 'express';
import { bench, overview, raw, recall, vectorStats } from './analytics.ts';
import { atlas, atlasProgress, locate } from './atlas.ts';
import { baseline } from './baseline.ts';
import { capiAvailable, capiInfo, fetchImageBase64 } from './capi.ts';
import { config, embeddedFields, vectorPath } from './config.ts';
import {
	cacheEnabled,
	cacheSize,
	clearCache,
	embedStats,
	setCacheEnabled,
} from './embed.ts';
import { filterFields } from './filters.ts';
import { guardianRelated } from './onwards.ts';
import {
	endpoint,
	getClient,
	isServerless,
	logSummary,
	queryLog,
	search,
} from './os.ts';
import {
	algebra,
	article,
	compare,
	defaultSettings,
	interpolate,
	runSearch,
	similar,
	sourceFilter,
	toDoc,
} from './search.ts';
import { suggest } from './suggest.ts';
import { summarise } from './vec.ts';

const host = '127.0.0.1';
const allowedHosts = new Set([
	`localhost:${config.port}`,
	`${host}:${config.port}`,
]);

const app = express();
// Every route acts with the developer's AWS credentials, so reject anything
// that isn't from this machine's own UI (guards against DNS rebinding and CSRF).
app.use((req: Request, res: Response, next: NextFunction) => {
	const origin = req.get('origin');
	const originHost = origin ? URL.parse(origin)?.host : undefined;
	if (
		!allowedHosts.has(req.get('host') ?? '') ||
		(origin !== undefined && !allowedHosts.has(originHost ?? ''))
	) {
		res.status(403).json({ error: 'Forbidden host or origin' });
		return;
	}
	next();
});
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(import.meta.dirname, '..', 'public')));

type Handler = (body: Record<string, unknown>, req: Request) => unknown;

/** JSON in, JSON out, with errors reported to the UI rather than crashing. */
const route = (method: 'get' | 'post', url: string, handler: Handler) =>
	app[method](url, async (req: Request, res: Response, next: NextFunction) => {
		try {
			const body =
				method === 'get'
					? (req.query as Record<string, unknown>)
					: (req.body as Record<string, unknown>);
			res.json(await handler(body, req));
		} catch (error) {
			console.error(`${method.toUpperCase()} ${url} failed`, error);
			if (res.headersSent) {
				next(error);
				return;
			}
			res.status(500).json({
				error: error instanceof Error ? error.message : String(error),
			});
		}
	});

/** Resolves an uploaded image (data URL) or a Guardian image URL to base64 for Marengo. */
const withImage = async (body: Record<string, unknown>) => {
	if (typeof body.imageUrl === 'string' && body.imageUrl) {
		return { ...body, image: await fetchImageBase64(body.imageUrl) };
	}
	if (typeof body.image === 'string' && body.image.startsWith('data:')) {
		return { ...body, image: await fetchImageBase64(body.image) };
	}
	return body;
};

route('get', '/api/config', async () => {
	await getClient();
	return {
		stage: config.stage,
		endpoint: endpoint.replace(/^https?:\/\//, ''),
		serverless: isServerless(),
		index: config.index,
		model: config.model,
		fields: embeddedFields,
		defaults: defaultSettings,
		filterFields,
		capi: await capiAvailable(),
	};
});

route('post', '/api/search', async (body) =>
	runSearch((await withImage(body)) as never),
);
route('post', '/api/compare', async (body) => compare(await withImage(body)));
route('post', '/api/baseline', async (body) => baseline(body));
route('post', '/api/similar', async (body) => similar(body as never));
route('get', '/api/guardian-related', async (q) =>
	guardianRelated(String(q.id)),
);
route('post', '/api/algebra', async (body) => algebra(body as never));
route('post', '/api/interpolate', async (body) => interpolate(body as never));
route('post', '/api/atlas', async (body) => atlas(body));
route('post', '/api/atlas/progress', (body) => atlasProgress(body) ?? {});
route('post', '/api/atlas/locate', async (body) =>
	locate(await withImage(body)),
);
route('post', '/api/recall', async (body) => recall(body));
route('post', '/api/bench', async (body) => bench(body));
route('post', '/api/raw', async (body) => raw(body as never));
route('get', '/api/suggest', async (q) => suggest(q));
route('get', '/api/overview', async () => overview());
route('get', '/api/vector-stats', async (q) =>
	vectorStats({
		field: q.field as never,
		n: Number(q.n ?? 500),
		method: q.method as never,
		knnK: Number(q.k ?? 10),
	}),
);

route('get', '/api/article', async (q) => {
	const a = await article(String(q.id));
	if (!a) {
		throw new Error(`Article not found: ${String(q.id)}`);
	}
	return a;
});

route('get', '/api/random', async (q) => {
	const r = await search('Random article', {
		size: Number(q.n ?? 1),
		_source: sourceFilter(),
		query: {
			function_score: {
				query:
					typeof q.field === 'string'
						? { exists: { field: `${q.field}.value` } }
						: { match_all: {} },
				random_score: { seed: Date.now() },
				boost_mode: 'replace',
			},
		},
	});
	return r.hits.map((h) => toDoc(h._id, h._source));
});

/** Newest embedded articles, optionally only those whose headline has every typed word (the last as a prefix), for typeaheads. */
route('get', '/api/recent', async (q) => {
	const text = typeof q.q === 'string' ? q.q.trim() : '';
	const embedded = {
		exists: { field: vectorPath('headlineAndStandfirst') },
	};
	const r = await search('Recent articles', {
		size: Math.min(Number(q.n ?? 12), 50),
		_source: {
			includes: ['headline.value', 'sectionId', 'webPublicationDate'],
		},
		query: text
			? {
					bool: {
						must: {
							match_bool_prefix: {
								'headline.value': { query: text, operator: 'and' },
							},
						},
						filter: embedded,
					},
				}
			: embedded,
		sort: [{ webPublicationDate: { order: 'desc' } }],
	});
	return r.hits.map((h) => toDoc(h._id, h._source));
});

route('post', '/api/capi', (body) =>
	capiInfo((body.ids as string[] | undefined) ?? []),
);

route('get', '/api/telemetry', () => ({
	embed: {
		...embedStats,
		latencies: undefined,
		latency: summarise(embedStats.latencies),
		cacheEnabled,
		cacheSize: cacheSize(),
		estimatedCostUsd:
			(embedStats.estimatedTokens / 1000) * config.usdPer1kTokens,
	},
	summary: logSummary(),
	log: queryLog().slice(-300).reverse(),
}));

route('post', '/api/cache', (body) => {
	if (typeof body.enabled === 'boolean') {
		setCacheEnabled(body.enabled);
	}
	if (body.clear) {
		clearCache();
	}
	return { cacheEnabled, cacheSize: cacheSize() };
});

app.listen(config.port, host, () => {
	console.log(
		`Trove demo on http://localhost:${config.port} (stage ${config.stage}, index ${config.index})`,
	);
});

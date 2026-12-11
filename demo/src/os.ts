import type { Client } from '@opensearch-project/opensearch';
import { createClient } from 'datastore/client';
import { config, resolveEndpoint } from './config.ts';
import { summarise } from './vec.ts';

let client: Client | undefined;
export let endpoint = '';

export const getClient = async (): Promise<Client> => {
	if (!client) {
		endpoint = await resolveEndpoint();
		client = createClient(endpoint, { requestTimeout: 60_000 });
	}
	return client;
};

export const isServerless = () => endpoint.includes('.aoss.');

export type LogEntry = {
	id: number;
	at: string;
	label: string;
	op: string;
	tookMs?: number;
	rttMs: number;
	hits?: number;
	ok: boolean;
	error?: string;
	request?: unknown;
};

const log: LogEntry[] = [];
let nextId = 1;

export const queryLog = () => log;

/** Replaces long numeric arrays (vectors) with a short preview, so request bodies stay readable. */
export const abbreviateVectors = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		if (value.length > 16 && value.every((x) => typeof x === 'number')) {
			const head = value.slice(0, 4).map((x) => x.toFixed(4));
			return `[${head.join(', ')}, … ${value.length} dims]`;
		}
		return value.map(abbreviateVectors);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, abbreviateVectors(v)]),
		);
	}
	return value;
};

const record = (entry: Omit<LogEntry, 'id' | 'at'>): LogEntry => {
	const full = { id: nextId++, at: new Date().toISOString(), ...entry };
	log.push(full);
	if (log.length > 2000) {
		log.shift();
	}
	return full;
};

export type SearchBody = Record<string, unknown>;

export type Hit = {
	_id: string;
	_score: number | null;
	_source?: Record<string, unknown>;
	sort?: unknown[];
};

export type SearchResult = {
	hits: Hit[];
	total?: number;
	tookMs?: number;
	rttMs: number;
	aggregations?: Record<string, unknown>;
	request: unknown;
	raw: Record<string, unknown>;
};

const errorMessage = (error: unknown): string => {
	const body = (error as { meta?: { body?: unknown } }).meta?.body;
	if (body) {
		return JSON.stringify(body).slice(0, 2000);
	}
	return error instanceof Error ? error.message : String(error);
};

/** Read-only: the demo only ever searches, counts and gets. */
export async function search(
	label: string,
	body: SearchBody,
	index = config.index,
): Promise<SearchResult> {
	const c = await getClient();
	const start = performance.now();
	const request = abbreviateVectors(body);
	try {
		const response = await c.search({ index, body: body });
		const rttMs = performance.now() - start;
		const raw = response.body as unknown as Record<string, unknown>;
		const hitsObj = raw.hits as {
			hits: Hit[];
			total?: { value: number } | number;
		};
		const total =
			typeof hitsObj.total === 'number' ? hitsObj.total : hitsObj.total?.value;
		const tookMs = raw.took as number | undefined;
		record({
			label,
			op: '_search',
			tookMs,
			rttMs,
			hits: hitsObj.hits.length,
			ok: true,
			request,
		});
		return {
			hits: hitsObj.hits,
			total,
			tookMs,
			rttMs,
			aggregations: raw.aggregations as Record<string, unknown> | undefined,
			request,
			raw,
		};
	} catch (error) {
		record({
			label,
			op: '_search',
			rttMs: performance.now() - start,
			ok: false,
			error: errorMessage(error),
			request,
		});
		throw new Error(`${label}: ${errorMessage(error)}`, { cause: error });
	}
}

export async function count(label: string, query?: unknown): Promise<number> {
	const c = await getClient();
	const start = performance.now();
	try {
		const response = await c.count({
			index: config.index,
			body: query ? { query } : undefined,
		});
		record({
			label,
			op: '_count',
			rttMs: performance.now() - start,
			ok: true,
			request: query,
		});
		return response.body.count;
	} catch (error) {
		record({
			label,
			op: '_count',
			rttMs: performance.now() - start,
			ok: false,
			error: errorMessage(error),
		});
		throw error;
	}
}

export async function getDoc(
	id: string,
): Promise<Record<string, unknown> | undefined> {
	const c = await getClient();
	const start = performance.now();
	try {
		const response = await c.get({ index: config.index, id });
		record({
			label: 'Get article',
			op: '_doc',
			rttMs: performance.now() - start,
			ok: true,
		});
		return response.body._source as Record<string, unknown>;
	} catch (error) {
		const status = (error as { statusCode?: number }).statusCode;
		record({
			label: 'Get article',
			op: '_doc',
			rttMs: performance.now() - start,
			ok: status === 404,
			error: errorMessage(error),
		});
		if (status === 404) {
			return undefined;
		}
		throw error;
	}
}

/** Best-effort extras, which Serverless may not support. */
export async function tryCall<T>(
	label: string,
	fn: (c: Client) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
	const c = await getClient();
	const start = performance.now();
	try {
		const value = await fn(c);
		record({ label, op: 'admin', rttMs: performance.now() - start, ok: true });
		return { ok: true, value };
	} catch (error) {
		record({
			label,
			op: 'admin',
			rttMs: performance.now() - start,
			ok: false,
			error: errorMessage(error),
		});
		return { ok: false, error: errorMessage(error) };
	}
}

export const logSummary = () => {
	const byLabel = new Map<string, LogEntry[]>();
	for (const e of log) {
		byLabel.set(e.label, [...(byLabel.get(e.label) ?? []), e]);
	}
	return [...byLabel.entries()].map(([label, entries]) => ({
		label,
		count: entries.length,
		errors: entries.filter((e) => !e.ok).length,
		rtt: summarise(entries.map((e) => e.rttMs)),
		took: summarise(
			entries.flatMap((e) => (e.tookMs === undefined ? [] : [e.tookMs])),
		),
	}));
};

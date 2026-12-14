import {
	$,
	activeFilters,
	api,
	busy,
	esc,
	fieldOptions,
	fmt,
	inspect,
	int,
	kpi,
	ms,
	pct,
	spinner,
} from '../core.js';
import { filterPanel } from '../filters.js';
import { hist, line, scatter } from '../charts.js';

let el;

const recallBody = (efSearch) => {
	const texts = $('.rtexts', el)
		.value.split('\n')
		.map((s) => s.trim())
		.filter(Boolean);
	return {
		field: $('.rfield', el).value,
		k: Number($('.rk', el).value),
		queries: Number($('.rq', el).value),
		queryTexts: texts.length ? texts : undefined,
		exact: $('.rexact', el).value,
		efSearch,
		filters: $('.rfilt', el).checked ? activeFilters() : {},
	};
};

async function recall() {
	const out = $('.rout', el);
	const ef = $('.ref', el).value;
	await busy($('button.rgo', el), out, async () => {
		const r = await api('recall', recallBody(ef ? Number(ef) : undefined));
		const missed = r.perQuery.filter((q) => q.recall < 1);
		out.innerHTML = `<div class="kpis">
			${kpi(`Recall@${r.k}`, fmt(r.recall.mean, 3), `min ${fmt(r.recall.min, 2)} · ${r.perQuery.length} queries`)}
			${r.postFilterRecall ? kpi('Post-filter recall', fmt(r.postFilterRecall.mean, 3), `vs ${fmt(r.recall.mean, 3)} efficient filtering`) : ''}
			${r.postFilterRecall ? kpi('Post-filter returned', fmt(r.perQuery.reduce((a, q) => a + (q.postFilterReturned ?? 0), 0) / r.perQuery.length, 1), `of k=${r.k} on average`) : ''}
			${kpi('ANN latency p50', ms(r.annLatency.p50), `p95 ${ms(r.annLatency.p95)}`)}
			${kpi('Exact latency p50', ms(r.exactLatency.p50), r.exactMethod === 'script' ? 'knn_score script' : 'brute force, in process')}
			${kpi('Ground truth', r.exactMethod, r.corpusSize ? `${int(r.corpusSize)} docs` : 'exact k-NN in OpenSearch')}
			${r.perQuery[0]?.selfFirst !== undefined ? kpi('Self at rank 1', pct(r.perQuery.filter((q) => q.selfFirst).length / r.perQuery.length), 'query = a stored doc vector') : ''}
		</div>
		${r.note ? `<p class="small muted">${esc(r.note)}</p>` : ''}
		<details class="mt"><summary class="small muted">${missed.length} of ${r.perQuery.length} queries below perfect recall</summary><table>
			<tr><th>query</th><th class="num">recall</th><th class="num">post-filter</th><th class="num">ANN</th><th class="num">exact</th></tr>
			${r.perQuery
				.slice()
				.sort((a, b) => a.recall - b.recall)
				.map(
					(q) =>
						`<tr><td>${esc(q.label)}</td><td class="num">${fmt(q.recall, 2)}</td><td class="num">${q.postFilterRecall === undefined ? '–' : `${fmt(q.postFilterRecall, 2)} (${q.postFilterReturned})`}</td><td class="num">${ms(q.annMs)}</td><td class="num">${ms(q.exactMs)}</td></tr>`,
				)
				.join('')}</table></details>`;
		inspect([], { total: r.timings.total });
	});
}

async function efSweep() {
	const out = $('.sweep', el);
	const values = [8, 16, 32, 64, 128, 256, 512];
	const rows = [];
	await busy($('button.efgo', el), out, async () => {
		for (const ef of values) {
			out.innerHTML = `${spinner(`ef_search=${ef}…`)}${rows.length ? sweepTable(rows) : ''}`;
			const r = await api('recall', recallBody(ef));
			rows.push({
				ef,
				recall: r.recall.mean,
				p50: r.annLatency.p50,
				p95: r.annLatency.p95,
			});
		}
		out.innerHTML = `<h4>Recall vs ef_search</h4>${line(
			[
				{
					values: rows.map((r) => r.recall),
					colour: '#e6a800',
					label: `recall@${$('.rk', el).value}`,
					dots: true,
					width: 2,
				},
				{
					values: rows.map((r) => r.p50 / Math.max(...rows.map((x) => x.p50))),
					colour: '#4fc3f7',
					label: 'ANN p50 (relative)',
					dots: true,
				},
			],
			{
				yMin: 0,
				yMax: 1,
				xLabels: rows.map((r, i) => ({ i, label: `ef ${r.ef}` })),
			},
		)}${sweepTable(rows)}<p class="small muted">On a small index HNSW is near-exact at any ef. The trade-off appears at scale, so run this against PROD.</p>`;
	});
}

const sweepTable = (rows) =>
	`<table class="mt"><tr><th class="num">ef_search</th><th class="num">recall</th><th class="num">p50</th><th class="num">p95</th></tr>${rows
		.map(
			(r) =>
				`<tr><td class="num">${r.ef}</td><td class="num">${fmt(r.recall, 3)}</td><td class="num">${ms(r.p50)}</td><td class="num">${ms(r.p95)}</td></tr>`,
		)
		.join('')}</table>`;

const benchBody = (concurrency) => ({
	mode: $('.bmode', el).value,
	field: $('.bfield', el).value,
	requests: Number($('.bn', el).value),
	concurrency,
	k: Number($('.bk', el).value),
	filters: activeFilters(),
});

async function bench() {
	const out = $('.bout', el);
	await busy($('button.bgo', el), out, async () => {
		const r = await api('bench', benchBody(Number($('.bc', el).value)));
		out.innerHTML = `<div class="kpis">
			${kpi('Throughput', `${fmt(r.qps, 0)} QPS`, `${r.requests} req · c=${r.concurrency}`)}
			${kpi('RTT p50', ms(r.rtt.p50), `mean ${ms(r.rtt.mean)}`)}
			${kpi('RTT p95', ms(r.rtt.p95), `p99 ${ms(r.rtt.p99)}`)}
			${kpi('Server took p50', ms(r.took.p50), `p99 ${ms(r.took.p99)}`)}
			${kpi('Errors', r.errors, r.errors ? 'throttled or failed' : 'none')}
			${kpi('Wall time', ms(r.elapsedMs), `${r.mode} · ${r.field}`)}
		</div>
		<div class="grid cols-2 mt"><div><h4 class="small muted">RTT distribution (ms)</h4>${hist(
			r.hist,
			{
				width: 360,
				height: 120,
				digits: 1,
				colour: '#4fc3f7',
				markers: [
					{ x: r.rtt.p50, label: 'p50', colour: '#e6a800' },
					{ x: r.rtt.p95, label: 'p95', colour: '#ff6b6b' },
				],
			},
		)}</div>
		<div><h4 class="small muted">RTT over time (red = error)</h4>${scatter(r.timeline, { width: 360, height: 120, xLabel: 'ms', yLabel: 'ms' })}</div></div>
		<p class="small muted">Query vectors are stored document vectors, so Bedrock isn't in the loop. RTT is from this laptop, so includes the network; “took” is OpenSearch's own timing.</p>`;
	});
}

async function concurrencySweep() {
	const out = $('.csweep', el);
	const values = [1, 2, 4, 8, 16, 32];
	const rows = [];
	await busy($('button.cgo', el), out, async () => {
		for (const c of values) {
			out.innerHTML = spinner(`concurrency ${c}…`);
			const r = await api('bench', benchBody(c));
			rows.push({
				c,
				qps: r.qps,
				p50: r.rtt.p50,
				p95: r.rtt.p95,
				errors: r.errors,
			});
		}
		const maxQ = Math.max(...rows.map((r) => r.qps));
		const maxL = Math.max(...rows.map((r) => r.p95));
		out.innerHTML = `<h4>Throughput vs latency</h4>${line(
			[
				{
					values: rows.map((r) => r.qps / maxQ),
					colour: '#3ddc97',
					label: `QPS (max ${fmt(maxQ, 0)})`,
					dots: true,
					width: 2,
				},
				{
					values: rows.map((r) => r.p95 / maxL),
					colour: '#ff6b6b',
					label: `p95 (max ${ms(maxL)})`,
					dots: true,
				},
				{
					values: rows.map((r) => r.p50 / maxL),
					colour: '#4fc3f7',
					label: 'p50',
					dots: true,
				},
			],
			{
				yMin: 0,
				yMax: 1,
				xLabels: rows.map((r, i) => ({ i, label: `c=${r.c}` })),
			},
		)}<table class="mt"><tr><th class="num">concurrency</th><th class="num">QPS</th><th class="num">p50</th><th class="num">p95</th><th class="num">errors</th></tr>${rows
			.map(
				(r) =>
					`<tr><td class="num">${r.c}</td><td class="num">${fmt(r.qps, 0)}</td><td class="num">${ms(r.p50)}</td><td class="num">${ms(r.p95)}</td><td class="num">${r.errors}</td></tr>`,
			)
			.join('')}</table>`;
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="filter-slot"></div>
	<div class="grid cols-2" style="align-items:start">
	<div class="panel"><h3>ANN recall vs exact k-NN</h3>
		<div class="grid cols-3"><label class="field">Field<select class="rfield">${fieldOptions('headlineAndStandfirst')}</select></label>
		<label class="field">k<input type="number" class="rk" value="10" min="1" max="100"/></label>
		<label class="field">Sampled queries<input type="number" class="rq" value="20" min="1" max="50"/></label>
		<label class="field">Ground truth<select class="rexact"><option value="auto">auto</option><option value="script">knn_score script</option><option value="bruteforce">brute force</option></select></label>
		<label class="field">ef_search<input type="number" class="ref" placeholder="default"/></label>
		<label class="field">&nbsp;<label class="check"><input type="checkbox" class="rfilt" checked/> use global filters</label></label></div>
		<label class="field mt">Query texts (optional, one per line; otherwise stored doc vectors are used)<textarea class="rtexts" rows="3"></textarea></label>
		<div class="row mt"><span class="small muted">With filters set, also measures post-filtering on the same queries.</span><span class="spacer"></span>
		<button class="efgo">ef_search sweep</button><button class="primary rgo">Measure recall</button></div>
		<div class="rout mt"></div><div class="sweep mt"></div></div>
	<div class="panel"><h3>Load test</h3>
		<div class="grid cols-3"><label class="field">Mode<select class="bmode"><option value="knn">k-NN</option><option value="filtered-knn">filtered k-NN (global filters)</option><option value="lexical">BM25</option></select></label>
		<label class="field">Field<select class="bfield">${fieldOptions('headlineAndStandfirst')}</select></label>
		<label class="field">k<input type="number" class="bk" value="10"/></label>
		<label class="field">Requests<input type="number" class="bn" value="200" max="1000"/></label>
		<label class="field">Concurrency<input type="number" class="bc" value="8" max="32"/></label></div>
		<div class="row mt"><span class="small muted">⚠ On PROD this is real load on the live collection: keep it modest.</span><span class="spacer"></span>
		<button class="cgo">Concurrency sweep</button><button class="primary bgo">Run</button></div>
		<div class="bout mt"></div><div class="csweep mt"></div></div>
	</div>`;
	filterPanel($('.filter-slot', el), {
		id: 'quality',
		note: 'Used by recall (with “use global filters”) and the filtered k-NN load test.',
	});
	$('button.rgo', el).onclick = recall;
	$('button.efgo', el).onclick = efSweep;
	$('button.bgo', el).onclick = bench;
	$('button.cgo', el).onclick = concurrencySweep;
}

export default {
	id: 'quality',
	title: 'Quality & perf',
	hint: 'Recall, ef_search, load testing',
	mount,
};

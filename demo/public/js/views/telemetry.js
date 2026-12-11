import {
	$,
	api,
	esc,
	fmt,
	inspect,
	int,
	json,
	kpi,
	ms,
	pct,
	state,
	toast,
} from '../core.js';

let el;
let timer;
let selectedLog;

async function refresh() {
	if (state.current !== 'telemetry') {
		clearInterval(timer);
		timer = undefined;
		return;
	}
	const t = await api('telemetry');
	const e = t.embed;
	const lookups = e.calls + e.cacheHits;
	$('.tk', el).innerHTML = `<div class="kpis">
		${kpi(
			'Bedrock calls',
			int(e.calls),
			Object.entries(e.byType)
				.map(([k, v]) => `${k} ${v}`)
				.join(' · '),
		)}
		${kpi('Cache hit rate', pct(lookups ? e.cacheHits / lookups : 0), `${int(e.cacheHits)} hits · ${int(e.cacheSize)} cached`)}
		${kpi('Embed p50', ms(e.latency.p50), `p95 ${ms(e.latency.p95)} · max ${ms(e.latency.max)}`)}
		${kpi('Throttles', int(e.throttles), `${int(e.errors)} errors · retried with backoff`)}
		${kpi('Est. tokens', int(e.estimatedTokens), `≈ $${fmt(e.estimatedCostUsd, 5)}`)}
		${kpi('OpenSearch requests', int(t.summary.reduce((a, s) => a + s.count, 0)), `${int(t.summary.reduce((a, s) => a + s.errors, 0))} errors`)}
	</div>
	<div class="row mt"><label class="check"><input type="checkbox" class="cache" ${e.cacheEnabled ? 'checked' : ''}/> Embedding cache (turn off to show true Bedrock latency)</label>
	<button class="small clear">Clear cache</button></div>`;
	$('.cache', el).onchange = async (ev) => {
		await api('cache', { enabled: ev.target.checked });
		toast(`Cache ${ev.target.checked ? 'on' : 'off'}`);
	};
	$('.clear', el).onclick = async () => {
		await api('cache', { clear: true });
		toast('Cache cleared');
		refresh();
	};
	$('.tsum', el).innerHTML =
		`<table><tr><th>request type</th><th class="num">n</th><th class="num">err</th><th class="num">took p50</th><th class="num">took p95</th><th class="num">rtt p50</th><th class="num">rtt p95</th><th class="num">rtt max</th></tr>${t.summary
			.sort((a, b) => b.count - a.count)
			.map(
				(s) =>
					`<tr><td>${esc(s.label)}</td><td class="num">${s.count}</td><td class="num">${s.errors || ''}</td><td class="num">${ms(s.took.p50)}</td><td class="num">${ms(s.took.p95)}</td><td class="num">${ms(s.rtt.p50)}</td><td class="num">${ms(s.rtt.p95)}</td><td class="num">${ms(s.rtt.max)}</td></tr>`,
			)
			.join('')}</table>`;
	const log = t.log.filter((l) => !l.label.startsWith('Telemetry'));
	$('.tlog', el).innerHTML =
		`<table><tr><th>time</th><th>request</th><th class="num">took</th><th class="num">rtt</th><th class="num">hits</th><th></th></tr>${log
			.slice(0, 150)
			.map(
				(l) =>
					`<tr class="click" data-log="${l.id}"><td class="mono">${l.at.slice(11, 23)}</td><td>${esc(l.label)}</td><td class="num">${ms(l.tookMs)}</td><td class="num">${ms(l.rttMs)}</td><td class="num">${l.hits ?? ''}</td><td>${l.ok ? '' : `<span style="color:var(--bad)" title="${esc(l.error)}">✕</span>`}</td></tr>`,
			)
			.join('')}</table>`;
	el.querySelectorAll('[data-log]').forEach(
		(row) =>
			(row.onclick = () => {
				selectedLog = log.find((l) => l.id === Number(row.dataset.log));
				$('.tdetail', el).innerHTML =
					`<h4>${esc(selectedLog.label)} · ${esc(selectedLog.op)}</h4>${selectedLog.error ? `<div class="error">${esc(selectedLog.error)}</div>` : ''}<pre class="json">${json(selectedLog.request)}</pre>`;
				inspect([{ ...selectedLog, request: selectedLog.request }]);
			}),
	);
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="panel tk"></div>
	<div class="grid cols-2 mt" style="align-items:start">
		<div class="stack"><div class="panel"><h4>Latency by request type (this session)</h4><div class="tsum"></div></div>
		<div class="panel"><h4>Request log <span class="muted">(live, click for body)</span></h4><div class="tlog" style="max-height:480px;overflow:auto"></div></div></div>
		<div class="panel tdetail"><div class="muted small">Select a request</div></div>
	</div>`;
}

function show() {
	refresh();
	clearInterval(timer);
	timer = setInterval(refresh, 2000);
}

export default {
	id: 'telemetry',
	title: 'Telemetry',
	hint: 'Bedrock and OpenSearch telemetry for this session',
	mount,
	show,
};

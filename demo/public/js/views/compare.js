import {
	$,
	$$,
	activeFilters,
	api,
	busy,
	card,
	esc,
	fmt,
	hydrateThumbs,
	inspect,
	ms,
	state,
	store,
} from '../core.js';
import { filterPanel, onFiltersChange } from '../filters.js';

const presets = [
	'kids glued to their phones',
	'Trump',
	'interest rates',
	'sad news from the world of music',
	'Champions League',
	'AI',
];
const cols = [
	{ key: 'semantic', title: 'Semantic (k-NN)', colour: '#4fc3f7' },
	{ key: 'hybrid', title: 'Hybrid', colour: '#ffe500' },
	{ key: 'lexical', title: 'Keyword (BM25)', colour: '#ff9f43' },
];
let el;
let ran = false;
let debounce;

async function run() {
	const text = $('input.cq', el).value.trim();
	if (!text) return;
	ran = true;
	state.lastQuery = text;
	const out = $('.out', el);
	await busy($('button.go', el), out, async () => {
		const r = await api('compare', {
			text,
			settings: store.settings,
			filters: activeFilters(),
		});
		const pair = (a, b) =>
			r.overlap.find(
				(o) => (o.a === a && o.b === b) || (o.a === b && o.b === a),
			);
		out.innerHTML = `<div class="panel" style="margin-bottom:16px"><div class="row mono small">
			${r.overlap.map((o) => `<span><b>${o.a} ↔ ${o.b}</b> Jaccard ${fmt(o.jaccard, 2)} · RBO ${fmt(o.rbo, 2)}</span>`).join('<span class="muted">|</span>')}
			<span class="spacer"></span><span class="muted">lines link the same article across columns</span></div></div>
			<div class="compare"><svg class="links"></svg>${cols
				.map((c) => {
					const res = r[c.key];
					return `<div class="col" data-col="${c.key}"><h3><span style="color:${c.colour}">${c.title}</span><span class="muted mono small">${ms(res.timings.total)}</span></h3>
					<div class="results">${res.results.map((x) => card(x, { compact: true, actions: false })).join('') || '<div class="empty">No results</div>'}</div></div>`;
				})
				.join('')}</div>
			<p class="small muted">Semantic ∩ keyword: <b>${fmt(pair('semantic', 'lexical').jaccard * 100, 0)}%</b> of results shared. RBO weights agreement at the top of the lists more heavily (p = 0.9).</p>`;
		hydrateThumbs(out);
		requestAnimationFrame(() => drawLinks(out));
		inspect([...r.semantic.traces, ...r.hybrid.traces, ...r.lexical.traces], {
			embed: r.semantic.timings.embed,
			cached: r.semantic.embed?.cached,
			total: r.semantic.timings.total,
		});
	});
}

function drawLinks(out) {
	const wrap = $('.compare', out);
	const svg = $('svg.links', wrap);
	const box = wrap.getBoundingClientRect();
	const pos = (colKey) =>
		new Map(
			$$(`[data-col="${colKey}"] .card`, wrap).map((c) => {
				const r = c.getBoundingClientRect();
				return [
					c.dataset.id,
					{
						l: r.left - box.left,
						r: r.right - box.left,
						y: r.top - box.top + r.height / 2,
					},
				];
			}),
		);
	const [a, b, c] = cols.map((x) => pos(x.key));
	const link = (from, to, colour) =>
		[...from.entries()]
			.filter(([id]) => to.has(id))
			.map(([id, p]) => {
				const q = to.get(id);
				const mx = (p.r + q.l) / 2;
				return `<path d="M${p.r},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.l},${q.y}" stroke="${colour}" stroke-width="1.5" fill="none" opacity="0.65"><title>${esc(id)}</title></path>`;
			})
			.join('');
	svg.innerHTML = link(a, b, '#4fc3f7') + link(b, c, '#ff9f43');
	$$('.card', wrap).forEach((cardEl) => {
		cardEl.onmouseenter = () =>
			$$(`.card[data-id="${CSS.escape(cardEl.dataset.id)}"]`, wrap).forEach(
				(x) => x.classList.add('hl'),
			);
		cardEl.onmouseleave = () =>
			$$('.card.hl', wrap).forEach((x) => x.classList.remove('hl'));
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero"><div class="searchbar">
		<input class="q cq" placeholder="Compare semantic, hybrid and keyword retrieval for the same query"/>
		<button class="primary go">Compare</button></div>
		<div class="chips">${presets.map((p) => `<span class="chip">${esc(p)}</span>`).join('')}</div>
		<div class="filter-slot"></div></div>
		<div class="out"><div class="empty">Same query, same filters, three retrieval strategies. Hybrid uses the fusion settings in ⚙ Tuning.</div></div>`;
	filterPanel($('.filter-slot', el), { id: 'compare' });
	onFiltersChange(() => {
		if (state.current !== 'compare' || !ran) return;
		clearTimeout(debounce);
		debounce = setTimeout(run, 350);
	});
	$('button.go', el).onclick = run;
	$('input.cq', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && run(),
	);
	$$('.chip', el).forEach(
		(c) =>
			(c.onclick = () => {
				$('input.cq', el).value = c.textContent;
				run();
			}),
	);
	window.addEventListener(
		'resize',
		() => $('.compare', el) && drawLinks($('.out', el)),
	);
}

function show(params) {
	if (params.text) {
		$('input.cq', el).value = params.text;
		run();
	}
}

export default {
	id: 'compare',
	title: 'Compare',
	hint: 'Semantic vs hybrid vs keyword, side by side',
	mount,
	show,
};

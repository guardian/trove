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
	pillarColour,
	state,
	store,
} from '../core.js';
import { filterPanel, onFiltersChange } from '../filters.js';
import { matrix } from '../charts.js';

const presets = [
	{
		label: 'football − men + women',
		terms: [
			{ text: 'football', weight: 1 },
			{ text: 'men', weight: -1 },
			{ text: 'women', weight: 1 },
		],
	},
	{
		label: 'obituary − sport + music',
		terms: [
			{ text: 'obituary', weight: 1 },
			{ text: 'sport', weight: -1 },
			{ text: 'music', weight: 1 },
		],
	},
	{
		label: 'Trump − USA + UK',
		terms: [
			{ text: 'Donald Trump', weight: 1 },
			{ text: 'United States', weight: -1 },
			{ text: 'United Kingdom', weight: 1 },
		],
	},
	{
		label: 'climate + food',
		terms: [
			{ text: 'climate change', weight: 1 },
			{ text: 'food', weight: 1 },
		],
	},
	{
		label: 'technology − optimism',
		terms: [
			{ text: 'technology', weight: 1 },
			{ text: 'exciting optimistic future', weight: -0.7 },
		],
	},
];
const interpPresets = [
	['football', 'politics'],
	['war', 'Christmas'],
	['obituary', 'celebration'],
	['climate science', 'cooking'],
];

let el;
// The last action, run again when the filters change
let last;
let terms = structuredClone(presets[0].terms);

const termLabel = (t) =>
	t.articleId ? `📄 ${t.articleId.split('/').at(-1)}` : t.text;

function renderTerms() {
	$('.terms', el).innerHTML = terms
		.map(
			(t, i) => `<div class="term" data-i="${i}">
			<input type="number" step="0.1" value="${t.weight}" class="w mono" title="Weight (negative to subtract)"/>
			${t.articleId ? `<div class="chip on" title="${esc(t.articleId)}">${esc(termLabel(t))}</div>` : `<input class="t" value="${esc(t.text ?? '')}" placeholder="text concept"/>`}
			<button class="small ghost rm" title="Remove">✕</button></div>`,
		)
		.join('');
	$$('.term', el).forEach((row) => {
		const t = terms[Number(row.dataset.i)];
		$('.w', row).oninput = (e) => (t.weight = Number(e.target.value));
		const txt = $('.t', row);
		if (txt) {
			txt.oninput = (e) => (t.text = e.target.value);
			txt.onkeydown = (e) => e.key === 'Enter' && run();
		}
		$('.rm', row).onclick = () => {
			terms.splice(Number(row.dataset.i), 1);
			renderTerms();
		};
	});
	$('.formula', el).innerHTML = terms
		.map(
			(t, i) =>
				`${i === 0 ? (t.weight < 0 ? '−' : '') : t.weight < 0 ? ' − ' : ' + '}${Math.abs(t.weight) === 1 ? '' : `${Math.abs(t.weight)}·`}<b>${esc(termLabel(t))}</b>`,
		)
		.join('');
}

async function run() {
	last = run;
	const valid = terms.filter((t) => t.articleId || t.text?.trim());
	if (!valid.length) return;
	const out = $('.out', el);
	await busy($('button.go', el), out, async () => {
		const r = await api('algebra', {
			terms: valid,
			settings: store.settings,
			filters: activeFilters(),
		});
		const labels = valid.map((t) => termLabel(t).slice(0, 14));
		out.innerHTML = `<div class="layout-results"><div class="results">${r.results.map((x) => card(x)).join('')}</div>
		<div class="stack"><div class="panel"><h4>cos(term, combined query)</h4><table>${valid
			.map(
				(t, i) =>
					`<tr><td>${t.weight < 0 ? '−' : '+'} ${esc(termLabel(t))}</td><td class="num">${fmt(r.termCosines[i], 3)}</td></tr>`,
			)
			.join('')}</table>
		<p class="small muted">Negative terms should end up negatively aligned. Vectors are L2-normalised before weighting, and the sum is renormalised.</p></div>
		<div class="panel"><h4>Term-to-term cosine</h4>${matrix(labels, r.termPairCosines, { lo: 0, hi: 1, digits: 2 })}</div></div></div>`;
		hydrateThumbs(out);
		inspect(r.traces, { embed: r.timings.embed, total: r.timings.total });
	});
}

async function interpolate() {
	last = interpolate;
	const a = $('.ia', el).value.trim();
	const b = $('.ib', el).value.trim();
	if (!a || !b) return;
	const steps = Number($('.isteps', el).value);
	const out = $('.iout', el);
	await busy($('button.igo', el), out, async () => {
		const r = await api('interpolate', {
			a: { text: a, weight: 1 },
			b: { text: b, weight: 1 },
			steps,
			settings: { ...store.settings, size: Number($('.isize', el).value) },
			filters: activeFilters(),
		});
		out.innerHTML = `<p class="small muted mono">cos(A, B) = ${fmt(r.abCosine, 3)} · spherical interpolation (slerp) along the great circle between the two query embeddings. Tint: yellow ≈ closer to A, blue ≈ closer to B.</p>
		<div class="interp" style="grid-template-columns:repeat(${r.columns.length}, minmax(0,1fr))">${r.columns
			.map(
				(
					c,
				) => `<div class="col"><div class="mono small" style="text-align:center;color:${c.t < 0.5 ? 'var(--accent-ink)' : c.t > 0.5 ? 'var(--accent-2)' : 'var(--text)'}">t=${c.t.toFixed(2)}</div>
				${c.results
					.map((x) => {
						const lean = x.cosA !== undefined ? x.cosA - x.cosB : 0;
						const bg =
							lean > 0
								? `rgba(255,229,0,${Math.min(0.35, lean * 1.5)})`
								: `rgba(79,195,247,${Math.min(0.35, -lean * 1.5)})`;
						return `<div class="mini" data-id="${esc(x.id)}" style="--pillar:${pillarColour(x.pillarId)};background-image:linear-gradient(${bg},${bg})" title="cos A ${fmt(x.cosA, 3)} · cos B ${fmt(x.cosB, 3)} · cos query ${fmt(x.cosine, 3)}">
							<a href="https://www.theguardian.com/${esc(x.id)}" target="_blank" rel="noreferrer">${esc(x.headline)}</a>
							<div class="muted mono" style="font-size:10px">${esc(x.sectionId)} · A ${fmt(x.cosA, 2)} · B ${fmt(x.cosB, 2)}</div></div>`;
					})
					.join('')}</div>`,
			)
			.join('')}</div>`;
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="filter-slot"></div>
	<div class="grid cols-2" style="align-items:start">
		<div class="panel"><h3>Vector algebra</h3>
			<div class="chips" style="margin-bottom:10px">${presets.map((p, i) => `<span class="chip" data-p="${i}">${esc(p.label)}</span>`).join('')}</div>
			<div class="stack terms"></div>
			<div class="row mt"><button class="small add">+ Text term</button><span class="small muted">or use “± Algebra” on any result card to add an article</span>
			<span class="spacer"></span><button class="primary go">Search</button></div>
			<div class="formula mono mt" style="font-size:15px"></div></div>
		<div class="panel"><h3>Interpolation</h3>
			<div class="chips" style="margin-bottom:10px">${interpPresets.map((p, i) => `<span class="chip" data-ip="${i}">${esc(p[0])} → ${esc(p[1])}</span>`).join('')}</div>
			<div class="grid cols-2"><label class="field">A<input class="ia" value="football"/></label><label class="field">B<input class="ib" value="politics"/></label></div>
			<div class="row mt"><label class="field">Steps<input type="number" class="isteps" value="7" min="2" max="11" style="width:70px"/></label>
			<label class="field">Results per step<input type="number" class="isize" value="5" min="1" max="20" style="width:70px"/></label>
			<span class="spacer"></span><button class="primary igo">Walk</button></div></div>
	</div>
	<div class="out mt"></div>
	<div class="iout mt"></div>`;
	$$('[data-p]', el).forEach(
		(c) =>
			(c.onclick = () => {
				terms = structuredClone(presets[Number(c.dataset.p)].terms);
				renderTerms();
				run();
			}),
	);
	$$('[data-ip]', el).forEach(
		(c) =>
			(c.onclick = () => {
				[$('.ia', el).value, $('.ib', el).value] =
					interpPresets[Number(c.dataset.ip)];
				interpolate();
			}),
	);
	$('.add', el).onclick = () => {
		terms.push({ text: '', weight: 1 });
		renderTerms();
		$$('.term .t', el).at(-1)?.focus();
	};
	$('button.go', el).onclick = run;
	$('button.igo', el).onclick = interpolate;
	filterPanel($('.filter-slot', el), { id: 'algebra' });
	onFiltersChange(() => state.current === 'algebra' && last?.());
	renderTerms();
}

function show(params) {
	if (params.addArticle) {
		terms.push({ articleId: params.addArticle, weight: 1 });
		renderTerms();
	}
}

export default {
	id: 'algebra',
	title: 'Algebra',
	hint: 'Add and subtract concepts, walk between them',
	mount,
	show,
};

import {
	$,
	activeFilters,
	api,
	busy,
	card,
	errorBox,
	esc,
	hydrateThumbs,
	inspect,
	int,
	onSettingsChange,
	readImageFile,
	state,
	store,
	tooltip,
} from '../core.js';
import { filterPanel } from '../filters.js';

let el;
/** An embedded field for k-NN, or `lexical` for BM25. As on "Like this", it overrides the Tuning drawer's field. */
let side = 'headlineAndStandfirst';
let image; // { dataUrl } | { url }
let lastRun;
let debounce;
const searchActions = ['like', 'image'];

const setImage = (img) => {
	image = img;
	const dz = $('.dropzone', el);
	dz.style.backgroundImage = img ? `url("${img.dataUrl ?? img.url}")` : '';
	dz.innerHTML = img
		? '<button class="clear" title="Remove image">✕</button>'
		: '◫';
	dz.title = img
		? 'Image query (combined with text if present)'
		: 'Drop, paste or click to search by image';
	$('.dropzone .clear', el)?.addEventListener('click', (e) => {
		e.stopPropagation();
		setImage(undefined);
	});
};

async function run() {
	const text = $('input.q', el).value.trim();
	if (/^https?:\/\/(i|media)\.guim\.co\.uk\//.test(text)) {
		setImage({ url: text });
		$('input.q', el).value = '';
		return run();
	}
	if (!text && !image) return;
	if (side === 'lexical' && !text) return toastMode();
	state.lastQuery = text;
	const out = $('.out', el);
	const body = {
		mode: side === 'lexical' && !image ? 'lexical' : 'semantic',
		text: text || undefined,
		image: image?.dataUrl,
		imageUrl: image?.url,
		settings:
			side === 'lexical'
				? store.settings
				: { ...store.settings, field: side, ensemble: [] },
		filters: activeFilters(),
	};
	lastRun = body;
	await busy($('button.go', el), out, async () => {
		const [r, b] = await Promise.all([
			api('search', body),
			// CAPI is the comparison, so a failure there shouldn't hide Trove's results
			text && state.config?.capi
				? api('baseline', {
						text,
						settings: body.settings,
						filters: body.filters,
					}).catch((e) => ({ error: e.message }))
				: undefined,
		]);
		render(r, b, body);
	});
}

const toastMode = () =>
	($('.out', el).innerHTML =
		'<div class="empty">Keyword search needs text</div>');

const sideOptions = () => [
	...(state.config?.fields ?? []).map((f) => [f, `via ${f}`]),
	['lexical', 'Keyword (BM25)'],
];

const day = (iso) => iso?.slice(0, 10);

/** The CAPI search behind the left column, shown on hover so it stays out of the way. */
function capiQueryTip(b) {
	const rows = Object.entries(b.params ?? {})
		.map(
			([k, v]) =>
				`<tr><td class="mono">${esc(k)}</td><td class="mono" style="word-break:break-all">${esc(v)}</td></tr>`,
		)
		.join('');
	const c = b.coverage;
	return `<b>CAPI /search</b> · ${int(b.total)} matches<table class="small" style="margin:4px 0">${rows}</table>
		<div class="small muted">Restricted to ${esc(c.types.join(' and '))}s published ${esc(day(c.from))} to ${esc(day(c.to))}, the span Trove has backfilled (${int(c.articlesInRange)} of ${int(c.total)} indexed articles).${
			b.unapplied.length
				? ` Only applied to Trove, as CAPI can’t filter on ${b.unapplied.length === 1 ? 'it' : 'them'}: ${esc(b.unapplied.join(', '))}.`
				: ''
		}</div>`;
}

function capiColumn(b, troveRanks) {
	const links =
		b && !b.error && b.params
			? ` <span class="capi-params muted" tabindex="0" style="cursor:help;text-transform:none;font-weight:400">ⓘ params</span>${
					b.url
						? ` <a class="muted" href="${esc(b.url)}" target="_blank" rel="noreferrer" style="text-transform:none;font-weight:400" title="The raw CAPI response, with the API key">raw ↗</a>`
						: ''
				}`
			: '';
	const head = `<h4 class="small" style="text-transform:uppercase">Guardian search today · <span class="muted">CAPI</span>${links}</h4>`;
	if (!b)
		return `<div data-col="capi">${head}<div class="empty">${
			state.config?.capi
				? 'CAPI can’t search by image'
				: 'No CAPI key, so no CAPI results to compare'
		}</div></div>`;
	if (b.error)
		return `<div data-col="capi">${head}${errorBox(new Error(b.error))}</div>`;
	const cards = b.results.map((x) => {
		const trove = troveRanks.get(x.id);
		return card(x, {
			actions: x.inIndex ? searchActions : false,
			extra: [
				trove
					? `<span class="sig up" title="Also in Trove's column">Trove #${trove}</span>`
					: '',
				x.bm25Rank
					? `<span class="sig lex" title="Rank in the same keyword search in Trove">BM25 #${x.bm25Rank}</span>`
					: '',
				x.inIndex
					? ''
					: `<span class="sig down" title="CAPI has it but the Trove index doesn't">not indexed</span>`,
			].join(''),
		});
	});
	return `<div data-col="capi">${head}
		<div class="small muted" style="margin-bottom:6px">CAPI’s own relevance ranking, over what Trove has ingested${b.unapplied.length ? ` · <span title="CAPI can’t filter on these">⚠ Trove only: ${esc(b.unapplied.join(', '))}</span>` : ''}</div>
		<div class="results">${cards.join('') || '<div class="empty">No CAPI results</div>'}</div></div>`;
}

function troveColumn(r, body, capiRanks) {
	const s = r.settings;
	const cards = r.results.map((x) => {
		const c = capiRanks.get(x.id);
		return card(x, {
			actions: searchActions,
			extra: c
				? `<span class="sig up" title="Also in CAPI's column">CAPI #${c}</span>`
				: '',
		});
	});
	const options = sideOptions()
		.map(
			([v, label]) =>
				`<option value="${v}" ${v === side ? 'selected' : ''}>${esc(label)}</option>`,
		)
		.join('');
	return `<div data-col="trove"><h4 class="small" style="text-transform:uppercase;color:var(--accent-ink);margin-bottom:0">Trove <select class="side">${options}</select></h4>
		<div class="small muted" style="margin-bottom:6px">${body.mode === 'lexical' ? 'BM25 in OpenSearch, with the Tuning drawer’s boosts' : `k-NN on the query’s ${esc(s.field)} vector, embedded by Marengo${side === 'lexical' ? ' (keyword search needs text, so this image query is semantic)' : ''}`}</div>
		<div class="results">${
			cards.join('') ||
			`<div class="empty">No results${s.retrieval === 'radial' ? ` above cosine ${s.minCosine}` : ''}${Object.keys(body.filters).length ? ' with these filters' : ''}</div>`
		}</div></div>`;
}

function render(r, b, body) {
	const out = $('.out', el);
	const capiResults = b?.results ?? [];
	const capiRanks = new Map(capiResults.map((x) => [x.id, x.rank]));
	const troveRanks = new Map(r.results.map((x) => [x.id, x.rank]));
	const shared = r.results.filter((x) => capiRanks.has(x.id)).length;
	out.innerHTML = `${capiResults.length && r.results.length ? `<div class="small muted mt">${shared} of Trove’s ${r.results.length} are in CAPI’s top ${capiResults.length}</div>` : ''}
		<div class="grid mt" style="grid-template-columns:repeat(2, minmax(0,1fr));align-items:start">
			${capiColumn(b, troveRanks)}
			${troveColumn(r, body, capiRanks)}
		</div>`;
	const tip = $('.capi-params', out);
	if (tip) {
		tip.onmouseenter = (e) =>
			tooltip.show(capiQueryTip(b), e.clientX, e.clientY);
		tip.onfocus = () => {
			const r = tip.getBoundingClientRect();
			tooltip.show(capiQueryTip(b), r.left, r.bottom);
		};
		tip.onmouseleave = tip.onblur = () => tooltip.hide();
	}
	$('select.side', out).onchange = (e) => {
		side = e.target.value;
		run();
	};
	hydrateThumbs(out);
	inspect([...r.traces, ...(b?.traces ?? [])], {
		embed: r.timings.embed,
		cached: r.embed?.cached,
		total: Math.max(r.timings.total, b?.timings?.total ?? 0),
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero">
		<div class="searchbar">
			<input class="q" placeholder="Search by meaning… try a vague description, another language, or drop an image →" autofocus/>
			<div class="dropzone" tabindex="0">◫</div>
			<input type="file" accept="image/*" hidden/>
			<button class="primary go">Search</button>
		</div>
		<div class="filter-slot"></div>
	</div><div class="out"><div class="empty">Guardian search today (CAPI) on the left, Trove on the right. Trove embeds every query with Marengo 3.0 (Bedrock), then searches with k-NN in OpenSearch.<br>Open <b>⚙ Tuning</b> (t) to change the retrieval pipeline, and the <b>Inspector</b> (i) to see every request.</div></div>`;

	filterPanel($('.filter-slot', el), { id: 'search' });
	const q = $('input.q', el);
	const file = $('input[type=file]', el);
	const dz = $('.dropzone', el);
	$('button.go', el).onclick = run;
	q.addEventListener('keydown', (e) => e.key === 'Enter' && run());
	dz.onclick = () => file.click();
	file.onchange = async () => {
		if (file.files[0]) {
			setImage({ dataUrl: await readImageFile(file.files[0]) });
			run();
		}
	};
	const onDrop = async (e) => {
		e.preventDefault();
		dz.classList.remove('over');
		const f = [...(e.dataTransfer?.files ?? [])].find((x) =>
			x.type.startsWith('image/'),
		);
		if (f) {
			setImage({ dataUrl: await readImageFile(f) });
			return run();
		}
		// Images dragged from another page come through as URLs
		const url =
			e.dataTransfer?.getData('text/uri-list') ||
			e.dataTransfer?.getData('text/plain');
		if (url) {
			setImage({ url: url.trim() });
			run();
		}
	};
	$('.hero', el).addEventListener('dragover', (e) => {
		e.preventDefault();
		dz.classList.add('over');
	});
	$('.hero', el).addEventListener('dragleave', () =>
		dz.classList.remove('over'),
	);
	$('.hero', el).addEventListener('drop', onDrop);
	q.addEventListener('paste', async (e) => {
		const f = [...(e.clipboardData?.files ?? [])].find((x) =>
			x.type.startsWith('image/'),
		);
		if (f) {
			e.preventDefault();
			setImage({ dataUrl: await readImageFile(f) });
			run();
		}
	});
	// Live tuning: re-run the last query whenever a knob changes
	onSettingsChange(() => {
		if (state.current !== 'search' || !lastRun) return;
		clearTimeout(debounce);
		debounce = setTimeout(run, 350);
	});
}

function show(params) {
	if (params.imageUrl) setImage({ url: params.imageUrl });
	if (params.text !== undefined) $('input.q', el).value = params.text;
	if (params.run) run();
	else $('input.q', el).focus();
}

export default {
	id: 'search',
	title: 'Search',
	hint: 'CAPI search next to Trove’s semantic, keyword and image search',
	mount,
	show,
};

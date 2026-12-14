import {
	$,
	$$,
	activeFilters,
	api,
	busy,
	card,
	go,
	hydrateThumbs,
	inspect,
	onSettingsChange,
	readImageFile,
	state,
	store,
} from '../core.js';
import { filterPanel } from '../filters.js';

let el;
let mode = 'semantic';
let image; // { dataUrl } | { url }
let lastRun;
let debounce;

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
	// A Guardian article URL: show its neighbours rather than searching for the URL
	const articleUrl = text.match(
		/^https?:\/\/www\.theguardian\.com\/(.+?)(\?|#|$)/,
	);
	if (articleUrl) return go('similar', { id: articleUrl[1] });
	if (/^https?:\/\/(i|media)\.guim\.co\.uk\//.test(text)) {
		setImage({ url: text });
		$('input.q', el).value = '';
		return run();
	}
	if (!text && !image) return;
	if (mode === 'lexical' && !text) return toastMode();
	state.lastQuery = text;
	const out = $('.out', el);
	const body = {
		mode: image && mode === 'lexical' ? 'semantic' : mode,
		text: text || undefined,
		image: image?.dataUrl,
		imageUrl: image?.url,
		settings: store.settings,
		filters: activeFilters(),
	};
	lastRun = body;
	await busy($('button.go', el), out, async () => {
		const r = await api('search', body);
		render(r, body);
	});
}

const toastMode = () =>
	($('.out', el).innerHTML =
		'<div class="empty">Keyword search needs text</div>');

function render(r, body) {
	const out = $('.out', el);
	const s = r.settings;
	out.innerHTML = `<div class="results">${
		r.results.length
			? r.results.map((x) => card(x)).join('')
			: `<div class="empty">No results${s.retrieval === 'radial' ? ` above cosine ${s.minCosine}` : ''}${Object.keys(body.filters).length ? ' with these filters' : ''}</div>`
	}</div>`;
	hydrateThumbs(out);
	inspect(r.traces, {
		embed: r.timings.embed,
		cached: r.embed?.cached,
		total: r.timings.total,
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
		<div class="row">
			<div class="segmented">${['semantic', 'hybrid', 'lexical']
				.map(
					(m) =>
						`<button data-mode="${m}" class="${m === mode ? 'on' : ''}">${{ semantic: 'Semantic', hybrid: 'Hybrid', lexical: 'Keyword (BM25)' }[m]}</button>`,
				)
				.join('')}</div>
			<span class="spacer"></span>
			<span class="small muted">Paste an article URL for “more like this”, or a Guardian image URL to search by image</span>
		</div>
		<div class="filter-slot"></div>
	</div><div class="out"><div class="empty">Every query is embedded by Marengo 3.0 (Bedrock), then searched with k-NN in OpenSearch.<br>Open <b>⚙ Tuning</b> (t) to change the retrieval pipeline, and the <b>Inspector</b> (i) to see every request.</div></div>`;

	filterPanel($('.filter-slot', el), { id: 'search' });
	const q = $('input.q', el);
	const file = $('input[type=file]', el);
	const dz = $('.dropzone', el);
	$('button.go', el).onclick = run;
	q.addEventListener('keydown', (e) => e.key === 'Enter' && run());
	$$('[data-mode]', el).forEach(
		(b) =>
			(b.onclick = () => {
				mode = b.dataset.mode;
				$$('[data-mode]', el).forEach((x) => x.classList.toggle('on', x === b));
				run();
			}),
	);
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
	hint: 'Semantic, hybrid, keyword and image search',
	mount,
	show,
};

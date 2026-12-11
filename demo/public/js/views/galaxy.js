import {
	$,
	$$,
	activeFilters,
	ago,
	api,
	busy,
	esc,
	fieldOptions,
	fmt,
	hydrateThumbs,
	int,
	ms,
	palette,
	pillarHex,
	state,
	thumbnailOf,
	tooltip,
} from '../core.js';

let el;
let data;
let colourBy = 'cluster';
let view = { scale: 1, x: 0, y: 0 };
let hidden = new Set();
let hover;
let selected;
let anim = 1;
let prev = new Map();
let raf;

const sectionColours = new Map();
const colourOf = (p) => {
	if (colourBy === 'pillar') return pillarHex(p.pillarId);
	if (colourBy === 'section') {
		if (!sectionColours.has(p.sectionId))
			sectionColours.set(
				p.sectionId,
				palette[sectionColours.size % palette.length],
			);
		return sectionColours.get(p.sectionId);
	}
	if (colourBy === 'similarity' && p.queryCosine !== undefined) {
		const t = Math.max(0, Math.min(1, (p.queryCosine - 0.1) / 0.5));
		return `hsl(${200 - t * 150}, 90%, ${45 + t * 20}%)`;
	}
	return palette[p.cluster % palette.length];
};

function canvasSize(c) {
	const dpr = window.devicePixelRatio || 1;
	const r = c.getBoundingClientRect();
	if (c.width !== Math.round(r.width * dpr)) {
		c.width = Math.round(r.width * dpr);
		c.height = Math.round(r.height * dpr);
	}
	return { w: r.width, h: r.height, dpr };
}

const PAD = 40;
const toScreen = (x, y, w, h) => [
	PAD + (x * (w - 2 * PAD) - w / 2) * view.scale + w / 2 + view.x,
	PAD + (y * (h - 2 * PAD) - h / 2) * view.scale + h / 2 + view.y,
];

function draw() {
	const c = $('canvas#galaxy', el);
	if (!c || !data) return;
	const { w, h, dpr } = canvasSize(c);
	const ctx = c.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);
	const e = 1 - (1 - anim) ** 3;
	const r = Math.max(
		2,
		Math.min(
			7,
			2.5 *
				Math.sqrt(view.scale) *
				(900 / Math.max(300, data.points.length)) ** 0.35,
		),
	);
	data.screen = data.points.map((p) => {
		const from = prev.get(p.id) ?? { x: 0.5, y: 0.5 };
		const [sx, sy] = toScreen(
			from.x + (p.x - from.x) * e,
			from.y + (p.y - from.y) * e,
			w,
			h,
		);
		return { p, sx, sy };
	});
	// Glow pass then crisp points
	ctx.globalCompositeOperation = 'lighter';
	for (const { p, sx, sy } of data.screen) {
		if (hidden.has(p.cluster)) continue;
		ctx.fillStyle = colourOf(p);
		ctx.globalAlpha = 0.12;
		ctx.beginPath();
		ctx.arc(sx, sy, r * 3, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.globalCompositeOperation = 'source-over';
	for (const { p, sx, sy } of data.screen) {
		if (hidden.has(p.cluster)) continue;
		ctx.globalAlpha = 0.95;
		ctx.fillStyle = colourOf(p);
		ctx.beginPath();
		ctx.arc(sx, sy, p === hover || p === selected ? r * 2 : r, 0, Math.PI * 2);
		ctx.fill();
		if (p === selected) {
			ctx.strokeStyle = '#fff';
			ctx.lineWidth = 2;
			ctx.stroke();
		}
	}
	ctx.globalAlpha = 1;
	// Cluster labels at member centroids, in projected space
	if ($('.labels', el).checked && anim >= 1) {
		ctx.font = '600 12px Inter, sans-serif';
		ctx.textAlign = 'center';
		for (const cl of data.clusters) {
			if (hidden.has(cl.id)) continue;
			const members = data.screen.filter((s) => s.p.cluster === cl.id);
			if (!members.length) continue;
			const cx = members.reduce((a, s) => a + s.sx, 0) / members.length;
			const cy = members.reduce((a, s) => a + s.sy, 0) / members.length;
			const label = cl.label.slice(0, 2).join(' · ');
			ctx.lineWidth = 4;
			ctx.strokeStyle = 'rgba(0,0,0,0.75)';
			ctx.strokeText(label, cx, cy);
			ctx.fillStyle =
				colourBy === 'cluster' ? palette[cl.id % palette.length] : '#fff';
			ctx.fillText(label, cx, cy);
		}
	}
	// The query, as a star, with rays to its nearest neighbours
	if (data.query) {
		const [qx, qy] = toScreen(data.query.x, data.query.y, w, h);
		const near = [...data.screen]
			.sort((a, b) => (b.p.queryCosine ?? 0) - (a.p.queryCosine ?? 0))
			.slice(0, 10);
		ctx.strokeStyle = 'rgba(255,229,0,0.35)';
		ctx.lineWidth = 1;
		near.forEach((n) => {
			ctx.beginPath();
			ctx.moveTo(qx, qy);
			ctx.lineTo(n.sx, n.sy);
			ctx.stroke();
		});
		star(ctx, qx, qy, 11 * e + 1);
	}
}

function star(ctx, x, y, r) {
	ctx.save();
	ctx.shadowColor = '#ffe500';
	ctx.shadowBlur = 20;
	ctx.fillStyle = '#ffe500';
	ctx.beginPath();
	for (let i = 0; i < 10; i++) {
		const a = (Math.PI / 5) * i - Math.PI / 2;
		const rr = i % 2 ? r / 2.4 : r;
		ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
	}
	ctx.closePath();
	ctx.fill();
	ctx.restore();
}

const animate = () => {
	cancelAnimationFrame(raf);
	anim = 0;
	const t0 = performance.now();
	const step = (t) => {
		anim = Math.min(1, (t - t0) / 900);
		draw();
		if (anim < 1) raf = requestAnimationFrame(step);
	};
	raf = requestAnimationFrame(step);
};

const nearest = (mx, my) => {
	let best;
	let bd = 144;
	for (const s of data?.screen ?? []) {
		if (hidden.has(s.p.cluster)) continue;
		const d = (s.sx - mx) ** 2 + (s.sy - my) ** 2;
		if (d < bd) {
			bd = d;
			best = s.p;
		}
	}
	return best;
};

function legend() {
	const L = $('.legend', el);
	if (colourBy === 'cluster') {
		L.innerHTML = data.clusters
			.slice()
			.sort((a, b) => b.size - a.size)
			.map(
				(
					c,
				) => `<div class="item ${hidden.has(c.id) ? 'off' : ''}" data-c="${c.id}" title="cohesion (mean cos to centroid) ${fmt(c.cohesion, 3)} · top sections ${c.topSections.map((s) => `${s[0]} ${s[1]}`).join(', ')}">
				<span class="dot" style="background:${palette[c.id % palette.length]}"></span><span>${esc(c.label.join(' · '))}</span><span class="spacer"></span><span class="muted mono">${c.size}</span></div>`,
			)
			.join('');
		$$('.item', L).forEach(
			(it) =>
				(it.onclick = () => {
					const id = Number(it.dataset.c);
					hidden.has(id) ? hidden.delete(id) : hidden.add(id);
					it.classList.toggle('off');
					draw();
				}),
		);
	} else if (colourBy === 'similarity') {
		L.innerHTML =
			'<div class="small muted">Colour = cosine to the query (blue → yellow)</div>';
	} else {
		const counts = new Map();
		data.points.forEach((p) => {
			const k = colourBy === 'pillar' ? p.pillarId : p.sectionId;
			counts.set(k, (counts.get(k) ?? 0) + 1);
		});
		L.innerHTML = [...counts.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 24)
			.map(
				([k, n]) =>
					`<div class="item"><span class="dot" style="background:${colourOf(data.points.find((p) => (colourBy === 'pillar' ? p.pillarId : p.sectionId) === k))}"></span><span>${esc(k ?? '(none)')}</span><span class="spacer"></span><span class="muted mono">${n}</span></div>`,
			)
			.join('');
	}
}

function details(p) {
	$('.sel', el).innerHTML = p
		? `<div class="thumb" data-thumb="${esc(p.id)}" style="height:120px"></div>
		<a class="headline" href="https://www.theguardian.com/${esc(p.id)}" target="_blank" rel="noreferrer">${esc(p.headline)}</a>
		<div class="meta"><span>${esc(p.sectionId)}</span><span>${ago(p.webPublicationDate)}</span><span>cluster ${p.cluster}</span>${p.queryCosine !== undefined ? `<span class="mono">cos ${fmt(p.queryCosine)}</span>` : ''}</div>
		<div class="row mt" data-id="${esc(p.id)}"><button class="small" data-act="like">≈ Like this</button><button class="small" data-act="vectors">⌗ Vectors</button></div>`
		: '';
	hydrateThumbs($('.sel', el));
}

async function run() {
	const source = $('.src', el).value;
	const text = $('.gq', el).value.trim();
	if (source === 'query' && !text) return;
	const out = $('.stats', el);
	await busy($('button.go', el), out, async () => {
		const r = await api('map', {
			source,
			text: source === 'query' ? text : undefined,
			n: Number($('.gn', el).value),
			field: $('.gfield', el).value,
			method: $('.gmethod', el).value,
			clusters: Number($('.gk', el).value),
			nNeighbors: Number($('.gnn', el).value),
			minDist: Number($('.gmd', el).value),
			filters: activeFilters(),
		});
		prev = new Map((data?.points ?? []).map((p) => [p.id, p]));
		data = r;
		hidden = new Set();
		selected = undefined;
		view = { scale: 1, x: 0, y: 0 };
		if (colourBy === 'similarity' && !r.query) colourBy = 'cluster';
		$('.gcolour', el).value = colourBy;
		const t = r.timings;
		out.innerHTML = `<div class="mono small">${int(r.points.length)} points · ${r.method.toUpperCase()} of ${esc(r.field)} · k-means k=${r.clusters.length} (spherical, full 512-d)<br>
		section purity ${fmt(r.purity * 100, 1)}% · fetch ${ms(t.fetch)} · project ${ms(t.project)} · cluster ${ms(t.cluster)}</div>`;
		legend();
		details();
		animate();
		// Prefetch thumbnails for hover tooltips
		const pre = document.createElement('div');
		pre.innerHTML = r.points
			.map((p) => `<i data-thumb="${esc(p.id)}"></i>`)
			.join('');
		hydrateThumbs(pre);
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="row" style="margin-bottom:12px">
		<select class="src"><option value="query">Neighbourhood of a query</option><option value="random">Random sample</option><option value="latest">Latest articles</option></select>
		<input class="gq" placeholder="query, e.g. sport" value="politics" style="width:260px"/>
		<label class="small muted">n <input type="number" class="gn" value="600" min="20" max="1500" style="width:70px"/></label>
		<select class="gfield">${fieldOptions('headlineAndStandfirst')}</select>
		<select class="gmethod"><option value="umap">UMAP (cosine)</option><option value="pca">PCA</option></select>
		<label class="small muted">clusters <input type="number" class="gk" value="10" min="1" max="16" style="width:55px"/></label>
		<label class="small muted">nNeighbors <input type="number" class="gnn" value="15" min="2" max="100" style="width:55px"/></label>
		<label class="small muted">minDist <input type="number" class="gmd" value="0.1" step="0.05" min="0" max="1" style="width:60px"/></label>
		<button class="primary go">Map</button>
	</div>
	<div class="galaxy-wrap"><div><canvas id="galaxy"></canvas><div class="stats small mt"></div></div>
	<div class="stack"><div class="panel"><div class="row"><label class="small muted">colour by</label>
		<select class="gcolour"><option value="cluster">k-means cluster</option><option value="section">section</option><option value="pillar">pillar</option><option value="similarity">similarity to query</option></select>
		<label class="check small"><input type="checkbox" class="labels" checked/> labels</label></div>
		<div class="legend mt" style="max-height:38vh;overflow:auto"></div></div>
		<div class="panel sel"></div>
		<div class="small muted">Scroll to zoom, drag to pan, double-click to reset. Click a point for details. Cluster labels are the keyword tags most over-represented in each cluster (tf-idf).</div>
	</div></div>`;
	const c = $('canvas#galaxy', el);
	$('button.go', el).onclick = run;
	$('.gq', el).addEventListener('keydown', (e) => e.key === 'Enter' && run());
	$('.src', el).onchange = (e) =>
		($('.gq', el).disabled = e.target.value !== 'query');
	$('.gcolour', el).onchange = (e) => {
		colourBy = e.target.value;
		if (data) {
			legend();
			draw();
		}
	};
	$('.labels', el).onchange = draw;
	c.addEventListener('wheel', (e) => {
		e.preventDefault();
		const r = c.getBoundingClientRect();
		const mx = e.clientX - r.left - r.width / 2;
		const my = e.clientY - r.top - r.height / 2;
		const f = Math.exp(-e.deltaY * 0.0015);
		view.x = mx - (mx - view.x) * f;
		view.y = my - (my - view.y) * f;
		view.scale *= f;
		draw();
	});
	let drag;
	c.addEventListener(
		'mousedown',
		(e) =>
			(drag = {
				x: e.clientX,
				y: e.clientY,
				vx: view.x,
				vy: view.y,
				moved: false,
			}),
	);
	window.addEventListener('mouseup', (e) => {
		if (drag && !drag.moved && e.target === c) {
			const r = c.getBoundingClientRect();
			selected = nearest(e.clientX - r.left, e.clientY - r.top);
			details(selected);
			draw();
		}
		drag = undefined;
	});
	c.addEventListener('mousemove', (e) => {
		const r = c.getBoundingClientRect();
		if (drag) {
			if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3)
				drag.moved = true;
			view.x = drag.vx + e.clientX - drag.x;
			view.y = drag.vy + e.clientY - drag.y;
			draw();
			return;
		}
		const p = nearest(e.clientX - r.left, e.clientY - r.top);
		if (p !== hover) {
			hover = p;
			draw();
		}
		if (p) {
			const thumb = thumbnailOf(p.id);
			tooltip.show(
				`${thumb ? `<img src="${esc(thumb)}" style="width:100%;border-radius:4px;margin-bottom:4px"/>` : ''}<b>${esc(p.headline)}</b><div class="muted small">${esc(p.sectionId)} · cluster ${p.cluster}${p.queryCosine !== undefined ? ` · cos ${fmt(p.queryCosine)}` : ''}</div>`,
				e.clientX,
				e.clientY,
			);
		} else tooltip.hide();
	});
	c.addEventListener('mouseleave', () => {
		tooltip.hide();
		hover = undefined;
		draw();
	});
	c.addEventListener('dblclick', () => {
		view = { scale: 1, x: 0, y: 0 };
		draw();
	});
	window.addEventListener('resize', draw);
}

function show(params) {
	if (params.text) {
		$('.src', el).value = 'query';
		$('.gq', el).value = params.text;
		run();
	} else if (!data) {
		$('.gq', el).value = state.lastQuery || 'politics';
		run();
	} else draw();
}

export default {
	id: 'galaxy',
	title: 'Galaxy',
	hint: 'UMAP/PCA map of the embedding space, clustered',
	mount,
	show,
};

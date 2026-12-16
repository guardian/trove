// The filter panel: one shared set of filters over every stored field, shown wherever articles are searched.
import { bindCombobox, comboboxHtml } from './combobox.js';
import { $, $$, api, esc, pruneFilters, state, store } from './core.js';

const panels = new Set();
const listeners = new Set();
/** Called after any panel changes the filters. Settings listeners are called too. */
export const onFiltersChange = (fn) => listeners.add(fn);

const fields = () => state.config?.filterFields ?? [];
const byKind = (...kinds) => fields().filter((f) => kinds.includes(f.kind));
const fieldOf = (path) => fields().find((f) => f.path === path);

// CAPI titles for chosen ids, for tooltips
const titles = new Map();
const suggestions = new Map();
const suggest = (path) => async (q) => {
	const key = `${path}\n${q}`;
	if (!suggestions.has(key)) {
		const request = api(
			`suggest?field=${encodeURIComponent(path)}&q=${encodeURIComponent(q)}`,
		).then((r) => r.items);
		suggestions.set(key, request);
		request.catch(() => suggestions.delete(key));
	}
	return suggestions.get(key);
};

function commit(source, mutate, rerenderSource = true) {
	const f = structuredClone(store.filters ?? {});
	f.fields ??= {};
	f.exists ??= {};
	mutate(f);
	store.filters = pruneFilters(f);
	store.save();
	panels.forEach((p) =>
		p === source && !rerenderSource ? p.renderSummary() : p.render(),
	);
	listeners.forEach((fn) => fn());
}

const keywordOf = (f, path) => (f.fields[path] ??= {});

/** One removable pill per active condition. */
export function describeFilters(f = store.filters ?? {}) {
	const pills = [];
	for (const [path, v] of Object.entries(f.fields ?? {})) {
		const field = fieldOf(path);
		const label = field?.label ?? path;
		if (typeof v === 'string') {
			pills.push({
				text: `${label} ~ ${v}`,
				remove: (x) => delete x.fields[path],
			});
		} else if (typeof v === 'boolean') {
			pills.push({
				text: `${label} = ${v}`,
				remove: (x) => delete x.fields[path],
			});
		} else if (field?.kind === 'keyword') {
			(v.include ?? []).forEach((value) =>
				pills.push({
					text: `${label}: ${value}`,
					title: titles.get(value),
					remove: (x) => {
						x.fields[path].include = x.fields[path].include.filter(
							(i) => i !== value,
						);
					},
				}),
			);
			(v.exclude ?? []).forEach((value) =>
				pills.push({
					text: `${label} ≠ ${value}`,
					title: titles.get(value),
					remove: (x) => {
						x.fields[path].exclude = x.fields[path].exclude.filter(
							(i) => i !== value,
						);
					},
				}),
			);
		} else {
			const has = (b) => b !== undefined && b !== '';
			pills.push({
				text: `${label} ${
					has(v.gte) && has(v.lte)
						? `${v.gte} – ${v.lte}`
						: has(v.gte)
							? `≥ ${v.gte}`
							: `≤ ${v.lte}`
				}`,
				remove: (x) => delete x.fields[path],
			});
		}
	}
	for (const [path, present] of Object.entries(f.exists ?? {})) {
		pills.push({
			text: `${present ? 'Has' : 'No'} ${(fieldOf(path)?.label ?? path).toLowerCase()}`,
			remove: (x) => delete x.exists[path],
		});
	}
	return pills;
}

const placeholders = {
	sections: 'Search CAPI sections…',
	'tags:keyword': 'Search CAPI keyword tags…',
	'tags:tone': 'Search CAPI tone tags…',
	contributors: 'Words, or search CAPI contributors…',
	index: 'Values in the index…',
};
const sourceNote = (field) =>
	field.options
		? 'schema'
		: field.suggest === 'index'
			? 'index'
			: state.config?.capi
				? 'CAPI'
				: 'index (no CAPI key)';

/**
 * Renders a collapsible filter panel into `root`. Every panel edits the same filters, so they stay in sync.
 * `note` explains how this view uses them. Collapsed by default; the open state is remembered per `id`.
 */
export function filterPanel(root, { id, note = '' }) {
	const openKey = `trove-demo-filter-panel-${id}`;
	let open = localStorage.getItem(openKey) === 'open';
	const panel = { render, renderSummary };
	panels.add(panel);

	function renderSummary() {
		const pills = describeFilters();
		const head = $('.filters-pills', root);
		if (!head) return;
		head.innerHTML = pills.length
			? pills
					.map(
						(p, i) =>
							`<span class="fpill"${p.title ? ` title="${esc(p.title)}"` : ''}>${esc(p.text)}<button type="button" data-pill="${i}" aria-label="Remove filter ${esc(p.text)}">×</button></span>`,
					)
					.join('') +
				`<button type="button" class="small ghost" data-clear>Clear all</button>`
			: `<span class="muted small">None: every article</span>`;
		$$('[data-pill]', head).forEach(
			(b) =>
				(b.onclick = () =>
					commit(panel, (f) => pills[Number(b.dataset.pill)].remove(f))),
		);
		$('[data-clear]', head)?.addEventListener('click', () =>
			commit(panel, (f) => {
				f.fields = {};
				f.exists = {};
			}),
		);
		$('.filters-toggle .count', root).textContent = pills.length
			? ` (${pills.length})`
			: '';
	}

	function keywordControl(field, f) {
		const v = f.fields?.[field.path] ?? {};
		const include = v.include ?? [];
		const chips = [
			...include.map((value) => ({ value, title: titles.get(value) })),
			...(v.exclude ?? []).map((value) => ({
				value,
				negated: true,
				title: titles.get(value),
			})),
		];
		return `<div class="ffield" data-keyword="${esc(field.path)}">
			<div class="ffield-head"><span>${esc(field.label)}</span><span class="muted mono">${esc(field.path)} · ${sourceNote(field)}</span>
			${
				field.multiValued && include.length > 1
					? `<label class="check small"><input type="checkbox" data-all ${v.all ? 'checked' : ''}/> all of</label>`
					: ''
			}</div>
			${comboboxHtml({
				chips,
				label: field.label,
				focus: `kw:${field.path}`,
				placeholder: chips.length
					? ''
					: field.options
						? 'Choose…'
						: (placeholders[field.suggest] ?? 'Type a value…'),
			})}
		</div>`;
	}

	function textControl(field, f) {
		const value = f.fields?.[field.path] ?? '';
		const focus = `text:${field.path}`;
		return `<div class="ffield" data-text="${esc(field.path)}">
			<div class="ffield-head"><span>${esc(field.label)}</span><span class="muted mono">${esc(field.path)}</span></div>
			${
				field.suggest
					? comboboxHtml({
							single: true,
							value,
							label: field.label,
							focus,
							placeholder: placeholders[field.suggest],
						})
					: `<input type="text" data-focus="${focus}" aria-label="${esc(field.label)}" value="${esc(value)}" placeholder='words, "a phrase", -not, a | b'/>`
			}
		</div>`;
	}

	function rangeControl(field, f) {
		const v = f.fields?.[field.path] ?? {};
		const type = field.kind === 'date' ? 'date' : 'number';
		const input = (bound, label) =>
			`<input type="${type}" data-bound="${bound}" data-focus="range:${field.path}:${bound}" aria-label="${esc(field.label)} ${label}" value="${esc(v[bound] ?? '')}" placeholder="${label}"/>`;
		return `<div class="ffield" data-range="${esc(field.path)}">
			<div class="ffield-head"><span>${esc(field.label)}</span><span class="muted mono">${esc(field.path)}</span></div>
			<div class="frange">${input('gte', 'from')}<span class="muted">–</span>${input('lte', 'to')}</div>
		</div>`;
	}

	function booleanControl(field, f) {
		const v = f.fields?.[field.path];
		return `<div class="ffield"><div class="ffield-head"><span>${esc(field.label)}</span></div>
			<select data-boolean="${esc(field.path)}" data-focus="bool:${field.path}">
				${[
					['', 'any'],
					['true', 'true'],
					['false', 'false'],
				]
					.map(
						([value, label]) =>
							`<option value="${value}" ${String(v ?? '') === value ? 'selected' : ''}>${label}</option>`,
					)
					.join('')}
			</select></div>`;
	}

	function render() {
		if (!root.isConnected) {
			panels.delete(panel);
			return;
		}
		if (!fields().length) {
			root.innerHTML = '';
			return;
		}
		const f = store.filters ?? {};
		const focused = root.contains(document.activeElement)
			? document.activeElement.dataset.focus
			: undefined;
		const group = (title, html) =>
			html
				? `<div class="fgroup"><h5>${title}</h5><div class="fgrid">${html}</div></div>`
				: '';
		const optional = fields().filter((x) => x.optional);
		root.innerHTML = `<div class="filters ${open ? 'open' : ''}">
			<div class="filters-head">
				<button type="button" class="filters-toggle" aria-expanded="${open}" data-focus="toggle">${open ? '▾' : '▸'} Filters<span class="count"></span></button>
				<div class="filters-pills"></div>
			</div>
			<div class="filters-body" ${open ? '' : 'hidden'}>
				${note ? `<p class="help">${note}</p>` : ''}
				${group(
					'Tags and taxonomy',
					byKind('keyword')
						.map((x) => keywordControl(x, f))
						.join(''),
				)}
				${group(
					'Text',
					byKind('text')
						.map((x) => textControl(x, f))
						.join(''),
				)}
				${group(
					'Dates and numbers',
					byKind('date', 'number')
						.map((x) => rangeControl(x, f))
						.join(''),
				)}
				${group(
					'Other',
					byKind('boolean')
						.map((x) => booleanControl(x, f))
						.join(''),
				)}
				${
					optional.length
						? `<div class="fgroup"><h5>Presence <span class="help">click to cycle: any → has → missing</span></h5><div class="chips">${optional
								.map((x) => {
									const v = f.exists?.[x.path];
									return `<button type="button" class="chip ${v === true ? 'on' : v === false ? 'neg' : ''}" data-exists="${esc(x.path)}" data-focus="exists:${x.path}" title="${esc(x.path)}">${v === false ? 'no ' : v === true ? 'has ' : ''}${esc(x.label.toLowerCase())}</button>`;
								})
								.join('')}</div></div>`
						: ''
				}
				<p class="help">Values in a field are ORed, fields are ANDed. Click a chosen value to exclude it instead. Shared by every view, and shown verbatim in the inspector (<b>i</b>).</p>
			</div>
		</div>`;
		bind();
		renderSummary();
		if (focused) $(`[data-focus="${CSS.escape(focused)}"]`, root)?.focus();
	}

	function bind() {
		$('.filters-toggle', root).onclick = () => {
			open = !open;
			localStorage.setItem(openKey, open ? 'open' : 'closed');
			render();
		};
		$$('[data-keyword]', root).forEach((wrap) => {
			const path = wrap.dataset.keyword;
			const v = store.filters?.fields?.[path] ?? {};
			bindCombobox($('.combo', wrap), {
				suggest: suggest(path),
				exclude: [...(v.include ?? []), ...(v.exclude ?? [])],
				onPick: (value, item) => {
					if (item.label) titles.set(value, item.label);
					commit(panel, (f) => {
						const k = keywordOf(f, path);
						k.include = [...new Set([...(k.include ?? []), value])];
						k.exclude = (k.exclude ?? []).filter((x) => x !== value);
					});
				},
				onRemove: (value) =>
					commit(panel, (f) => {
						const k = keywordOf(f, path);
						k.include = (k.include ?? []).filter((x) => x !== value);
						k.exclude = (k.exclude ?? []).filter((x) => x !== value);
					}),
				onToggle: (value) =>
					commit(panel, (f) => {
						const k = keywordOf(f, path);
						const excluded = (k.exclude ?? []).includes(value);
						k.include = (k.include ?? []).filter((x) => x !== value);
						k.exclude = (k.exclude ?? []).filter((x) => x !== value);
						(excluded ? k.include : k.exclude).push(value);
					}),
			});
			const all = $('[data-all]', wrap);
			if (all)
				all.onchange = () =>
					commit(panel, (f) => (keywordOf(f, path).all = all.checked));
		});
		$$('[data-text]', root).forEach((wrap) => {
			const path = wrap.dataset.text;
			const set = (value) =>
				(store.filters?.fields?.[path] ?? '') !== value.trim() &&
				commit(panel, (f) => (f.fields[path] = value.trim()), false);
			const combo = $('.combo', wrap);
			if (combo) {
				bindCombobox(combo, {
					single: true,
					suggest: suggest(path),
					onCommit: set,
				});
			} else {
				$('input', wrap).onchange = (e) => set(e.target.value);
			}
		});
		$$('[data-range]', root).forEach((wrap) => {
			const path = wrap.dataset.range;
			const field = fieldOf(path);
			$$('input', wrap).forEach(
				(input) =>
					(input.onchange = () =>
						commit(
							panel,
							(f) => {
								const r = (f.fields[path] ??= {});
								r[input.dataset.bound] =
									input.value === ''
										? undefined
										: field.kind === 'number'
											? Number(input.value)
											: input.value;
							},
							false,
						)),
			);
		});
		$$('[data-boolean]', root).forEach(
			(select) =>
				(select.onchange = () =>
					commit(
						panel,
						(f) =>
							(f.fields[select.dataset.boolean] =
								select.value === '' ? undefined : select.value === 'true'),
						false,
					)),
		);
		$$('[data-exists]', root).forEach(
			(chip) =>
				(chip.onclick = () =>
					commit(panel, (f) => {
						const path = chip.dataset.exists;
						const v = f.exists[path];
						if (v === undefined) f.exists[path] = true;
						else if (v === true) f.exists[path] = false;
						else delete f.exists[path];
					})),
		);
	}

	render();
	return panel;
}

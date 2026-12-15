// An accessible typeahead combobox: chips plus a text input in `multi` mode, or a plain input with suggestions.
import { $, $$, esc, int } from './core.js';

let nextId = 1;

/**
 * `chips`: [{ value, negated, title }] in multi mode. `value`: the input's text in single mode.
 * `focus` identifies the input, so focus survives a re-render.
 */
export const comboboxHtml = ({
	chips = [],
	value = '',
	placeholder = '',
	focus,
	label,
	single = false,
	inputClass = '',
}) => {
	const id = `combo-${nextId++}`;
	return `<div class="combo ${single ? 'single' : ''}" data-combo="${id}">
		<div class="combo-box">${chips
			.map(
				(c) =>
					`<span class="fchip ${c.negated ? 'neg' : ''}" data-value="${esc(c.value)}"${c.title ? ` title="${esc(c.title)}"` : ''}><button type="button" class="fchip-toggle" data-toggle aria-label="${c.negated ? 'Include' : 'Exclude'} ${esc(c.value)}">${c.negated ? '≠ ' : ''}${esc(c.value)}</button><button type="button" class="fchip-x" data-remove aria-label="Remove ${esc(c.value)}">×</button></span>`,
			)
			.join('')}
			<input type="text" role="combobox" autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"
				${inputClass ? `class="${esc(inputClass)}"` : ''} ${label ? `aria-label="${esc(label)}"` : ''} data-focus="${esc(focus)}" value="${esc(value)}" placeholder="${esc(placeholder)}"/>
		</div>
		<ul class="combo-list" role="listbox" id="${id}-list" hidden></ul>
	</div>`;
};

/**
 * Wires up a combobox rendered by comboboxHtml.
 * `suggest(q)` resolves to [{ value, label, detail, count }]. Multi mode calls `onPick(value, item)`,
 * `onRemove(value)` and `onToggle(value)`; single mode calls `onCommit(text)`, on blur too unless `commitOnChange` is false.
 */
export function bindCombobox(
	wrap,
	{
		suggest,
		onPick,
		onRemove,
		onToggle,
		onCommit,
		single = false,
		commitOnChange = true,
		exclude = [],
	},
) {
	const input = $('input', wrap);
	const list = $('.combo-list', wrap);
	const id = wrap.dataset.combo;
	let items = [];
	let active = -1;
	let loading = false;
	let seq = 0;
	let timer;

	const close = () => {
		list.hidden = true;
		input.setAttribute('aria-expanded', 'false');
		input.removeAttribute('aria-activedescendant');
		active = -1;
	};
	const render = () => {
		list.hidden = false;
		input.setAttribute('aria-expanded', 'true');
		list.innerHTML = items.length
			? items
					.map((x, i) => {
						const sub = [
							x.label && x.label !== x.value ? x.value : '',
							x.detail,
						]
							.filter((s, j, all) => s && all.indexOf(s) === j)
							.join(' · ');
						return `<li role="option" id="${id}-${i}" data-i="${i}" aria-selected="${i === active}" class="${i === active ? 'active' : ''}">
						<span class="combo-text"><span>${esc(x.label ?? x.value)}</span>${sub ? `<span class="combo-sub">${esc(sub)}</span>` : ''}</span>
						${x.count !== undefined ? `<span class="combo-count ${x.count ? '' : 'zero'}" title="Articles in the index">${int(x.count)}</span>` : ''}</li>`;
					})
					.join('')
			: `<li class="combo-empty" aria-disabled="true">${
					loading
						? 'Searching…'
						: `No suggestions${input.value.trim() ? ', press Enter to use it as typed' : ''}`
				}</li>`;
		if (active >= 0) {
			input.setAttribute('aria-activedescendant', `${id}-${active}`);
			$(`#${id}-${active}`, list)?.scrollIntoView({ block: 'nearest' });
		} else {
			input.removeAttribute('aria-activedescendant');
		}
	};
	const load = async () => {
		const mine = ++seq;
		loading = true;
		if (!items.length) render();
		try {
			const found = await suggest(input.value.trim());
			if (mine !== seq) return;
			items = found.filter((x) => !exclude.includes(x.value));
		} catch (e) {
			if (mine !== seq) return;
			console.warn(e);
			items = [];
		}
		loading = false;
		active = -1;
		if (document.activeElement === input) render();
	};
	const pick = (item) => {
		close();
		if (single) {
			input.value = item.value;
			onCommit(item.value);
		} else {
			input.value = '';
			onPick(item.value, item);
		}
	};

	input.addEventListener('focus', load);
	input.addEventListener('input', () => {
		clearTimeout(timer);
		timer = setTimeout(load, 180);
	});
	input.addEventListener('blur', () => setTimeout(close, 150));
	if (single && commitOnChange) {
		input.addEventListener('change', () => onCommit(input.value));
	}
	input.addEventListener('keydown', (e) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (list.hidden) return load();
			if (!items.length) return;
			active =
				e.key === 'ArrowDown'
					? (active + 1) % items.length
					: (active - 1 + items.length) % items.length;
			render();
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (!list.hidden && items[active]) pick(items[active]);
			else if (single) {
				close();
				onCommit(input.value);
			} else if (input.value.trim()) pick({ value: input.value.trim() });
		} else if (e.key === 'Escape') {
			if (!list.hidden) {
				e.stopPropagation();
				close();
			}
		} else if (e.key === 'Backspace' && !single && !input.value) {
			const last = $$('.fchip', wrap).at(-1);
			if (last) onRemove(last.dataset.value);
		}
	});
	list.addEventListener('mousedown', (e) => {
		e.preventDefault();
		const li = e.target.closest('[data-i]');
		if (li) pick(items[Number(li.dataset.i)]);
	});
	$('.combo-box', wrap).addEventListener('click', (e) => {
		const chip = e.target.closest('.fchip');
		if (!chip) return input.focus();
		if (e.target.closest('[data-remove]')) onRemove(chip.dataset.value);
		else if (e.target.closest('[data-toggle]')) onToggle(chip.dataset.value);
	});
}

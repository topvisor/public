'use strict';

/** @typedef {'gray' | 'yellow' | 'green' | 'red'} Light */
/** @typedef {'empty' | 'raw' | 'decision' | 'retry' | 'stored'} Phase */
/** @typedef {{day: number, date: string, bad: boolean, short: boolean, domains: string[], full: string[], lights: Light[]}} Serp */
/** @typedef {{day: number, date: string, age: number, n: number, matches: number, score: number, threshold: number, reject: boolean}} Comparison */
/** @typedef {{total: number, suspect: number, bad: number, fp: number, fn: number, fixed: number}} Sample */
/** @typedef {{day: number, hist: Serp[], current: Serp | null, phase: Phase, comparisons: Comparison[], sample: Sample, passed?: number, required?: number, failures?: number, reject?: boolean, shortRequired?: boolean, shortExempt?: boolean, primaryBad?: boolean, correct?: boolean}} Frame */
/** @typedef {{key: string, scenario: string, index: number, columns: (Serp | null)[], phase: Phase, hist: Serp[], comparing: boolean, comparisons: Comparison[]}} View */
/** @typedef {{type: 'enter' | 'leave' | 'shift' | 'exit-shift', dx?: number, delay?: number}} Motion */

const LIMIT = 200;
const COLORS = { gray: '#a3a3a3', yellow: '#ca8a04', green: '#16a34a', red: '#dc2626' };
const SVG_NS = 'http://www.w3.org/2000/svg';
const MODULUS = 2147483647;

/** @param {number} day @param {boolean} [full] @returns {string} */
const dateLabel = (day, full = false) => {
	const date = new Date(Date.UTC(2026, 10, day));
	const label = `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
	return full ? `${label}.${date.getUTCFullYear()}` : label;
};

/** @param {number} initial @returns {() => number} */
const rng = (initial) => {
	let seed = initial;
	return () => {
		seed = seed * 16807 % MODULUS;
		return seed / MODULUS;
	};
};

/** Count domain occurrences, preserving duplicate search results.
 * @param {string[]} domains @returns {Map<string, number>}
 */
const countByDomain = domains => {
	const counts = new Map();
	for (const domain of domains) counts.set(domain, (counts.get(domain) ?? 0) + 1);
	return counts;
};

/** Count multiset intersection, without using search result positions.
 * @param {string[]} previousDomains @param {Map<string, number>} counts @returns {number}
 */
const countMatches = (previousDomains, counts) => {
	let matches = 0;
	for (const [domain, count] of countByDomain(previousDomains)) {
		matches += Math.min(count, counts.get(domain) ?? 0);
	}
	return matches;
};

/** Compare a previous SERP to the current SERP using the age-adjusted threshold.
 * @param {string[]} previousDomains @param {Map<string, number>} currentCounts @param {number} age
 * @returns {{n: number, matches: number, score: number, threshold: number, reject: boolean}}
 */
const compareDomains = (previousDomains, currentCounts, age) => {
	const n = previousDomains.length;
	const matches = countMatches(previousDomains, currentCounts);
	const score = n ? 100 * matches / n : (currentCounts.size ? 0 : 100);
	const threshold = 50 - Math.min(.7 * age, 25);
	const reject = n ? 1000 * matches <= n * (500 - Math.min(7 * age, 250)) : currentCounts.size > 0;
	return { n, matches, score, threshold, reject };
};

/** Generate the original simulator's deterministic, synthetic SERP scenario.
 * @param {number} seed @param {number} probability @param {number} storm @returns {Frame[]}
 */
const build = (seed, probability, storm) => {
	let poisoned = 0;
	const primary = rng(seed);
	const retry = rng(seed * 48271 % MODULUS || 1);
	const rand = rng(seed * 69621 % MODULUS || 1);
	/** @template T @param {T[]} values @returns {T[]} */
	const shuffle = (values) => {
		const a = [...values];
		for (let i = a.length - 1; i > 0; i--) {
			const j = Math.floor(rand() * (i + 1));
			[a[i], a[j]] = [a[j], a[i]];
		}
		return a;
	};
	const common = ['a.com', 'b.com'];
	const max = Math.floor(storm / 10);
	const pools = ['c d e f g h i j k l m n o p q r', 's t u v w x y z aa ab ac ad ae af ag ah'].map((value, i) => [
		...common,
		...value.split(' ').map(d => `${d}.com`),
		...(max > 8 ? (i ? ['am.com', 'an.com', 'ao.com', 'ap.com'] : ['ai.com', 'aj.com', 'ak.com', 'al.com']) : [])
	]);
	/** @type {(string[] | null)[]} */
	const templates = [null, null];
	/** @param {number} day @param {boolean} bad @returns {Serp} */
	const make = (day, bad) => {
		const type = Number(bad);
		const pool = pools[type];
		const old = templates[type];
		let full;
		if (!old) {
			full = [...common, ...shuffle(pool.filter(d => !common.includes(d))).slice(0, 8)];
		} else {
			const count = Math.floor(rand() * (max + 1));
			if (!count) full = [...old];
			else {
				const removed = shuffle(old.filter(d => !common.includes(d))).slice(0, count);
				if (removed.length < count) removed.push(...shuffle(old.filter(d => common.includes(d))).slice(0, count - removed.length));
				const added = shuffle(pool.filter(d => !old.includes(d))).slice(0, count);
				const next = [...old.filter(d => !removed.includes(d)), ...added];
				full = [...common.filter(d => next.includes(d)), ...shuffle(next.filter(d => !common.includes(d)))];
			}
		}
		templates[type] = full;
		if (bad) poisoned++;
		const short = bad && poisoned % 10 === 0;
		const n = short ? 3 + Math.floor(rand() * 4) : 8 + Math.floor(rand() * 3);
		return { day, date: dateLabel(day), bad, short, domains: full.slice(0, n), full, lights: ['yellow', 'gray'] };
	};
	/** @type {Serp[]} */
	let hist = [];
	/** @type {Sample} */
	let sample = { total: 0, suspect: 0, bad: 0, fp: 0, fn: 0, fixed: 0 };
	/** @type {Frame[]} */
	const frames = [{ day: 1, hist: [], current: null, phase: 'empty', comparisons: [], sample }];
	for (let day = 1; frames.length < LIMIT; day++) {
		const randomBad = primary() < probability / 100;
		const raw = make(day, day <= 3 || (day > 4 && randomBad));
		const currentCounts = countByDomain(raw.domains);
		const comparisons = hist.map(h => {
			const age = day - h.day;
			return { day: h.day, date: dateLabel(h.day, true), age, ...compareDomains(h.domains, currentCounts, age) };
		});
		const failures = comparisons.filter(c => c.reject).length;
		const passed = comparisons.length - failures;
		const required = Math.min(2, hist.length);
		const shortRequired = raw.domains.length < 8 && hist.length === 0;
		const shortExempt = raw.domains.length < 8 && hist.length > 0;
		const reject = shortRequired || (hist.length > 0 && passed < required);
		const base = { day, hist, comparisons, passed, required, failures, reject, shortRequired, shortExempt, primaryBad: raw.bad, correct: reject === raw.bad };
		frames.push({ ...base, current: raw, phase: 'raw', sample });
		if (day > 3) sample = {
			...sample, total: sample.total + 1, suspect: sample.suspect + Number(reject), bad: sample.bad + Number(raw.bad),
			fp: sample.fp + Number(reject && !raw.bad), fn: sample.fn + Number(!reject && raw.bad)
		};
		/** @type {Serp} */
		const decided = { ...raw, lights: reject ? ['red', 'gray'] : ['green', 'gray'] };
		frames.push({ ...base, current: decided, phase: 'decision', sample });
		let saved = decided;
		if (reject) {
			saved = { ...make(day, retry() < probability / 100), lights: ['red', 'green'] };
			if (day > 3 && raw.bad && !saved.bad) sample = { ...sample, fixed: sample.fixed + 1 };
			frames.push({ ...base, current: saved, phase: 'retry', sample });
		}
		hist = [...hist, saved].slice(-3);
		frames.push({ ...base, hist, current: null, phase: 'stored', sample });
	}
	return frames.slice(0, LIMIT);
};

/** @param {string} id @returns {HTMLElement} */
const $ = id => /** @type {HTMLElement} */ (document.getElementById(id));
/** @param {string} tag @param {string} [value] @param {string} [className] @returns {HTMLElement} */
const element = (tag, value = '', className = '') => {
	const el = document.createElement(tag);
	el.textContent = value;
	el.className = className;
	return el;
};
/** @param {string} tag @param {Record<string, string | number>} attrs @param {Element} parent @param {string} [value] @returns {SVGElement} */
const node = (tag, attrs, parent, value) => {
	const el = document.createElementNS(SVG_NS, tag);
	for (const [key, val] of Object.entries(attrs)) el.setAttribute(key, String(val));
	if (value !== undefined) el.textContent = value;
	parent.appendChild(el);
	return el;
};
/** @param {Element} parent @param {number} x @param {number} y @param {string} value @param {Record<string, string | number>} [attrs] */
const svgText = (parent, x, y, value, attrs = {}) => node('text', { x, y, fill: 'currentColor', 'font-size': 11, ...attrs }, parent, value);
/** @param {Element} el @param {Motion | null} motion @param {number} [i] */
const animate = (el, motion, i = 0) => {
	if (!motion || matchMedia('(prefers-reduced-motion: reduce)').matches || !el.animate) return;
	const dx = motion.dx || 0;
	let duration = 120;
	let delay = motion.delay || 0;
	let easing = 'ease-out';
	/** @type {Keyframe[]} */
	let keyframes;
	if (motion.type === 'enter') keyframes = [{ opacity: 0 }, { opacity: 1 }];
	else if (motion.type === 'leave') {
		keyframes = [{ opacity: 1 }, { opacity: 0 }];
		easing = 'ease-in';
	} else if (motion.type === 'shift') {
		keyframes = [
			{ transform: `translate(${dx}px,0px)`, offset: 0 },
			{ transform: `translate(${dx}px,-8px)`, offset: .22 },
			{ transform: 'translate(0px,-8px)', offset: .77 },
			{ transform: 'translate(0px,0px)', offset: 1 }
		];
		duration = 480;
		delay += i * 12;
		easing = 'cubic-bezier(.22,.61,.36,1)';
	} else {
		keyframes = [{ transform: 'translate(0px,0px)', opacity: 1 }, { transform: `translate(${dx}px,-8px)`, opacity: 0 }];
		duration = 300;
	}
	const animation = el.animate(keyframes, { duration, delay, easing, fill: 'both' });
	if (motion.type === 'leave' || motion.type === 'exit-shift') animation.finished.then(() => el.remove()).catch(() => {});
};
const board = document.getElementById('board');
/** @type {View | null} */
let previous = null;
/** @param {Serp} c @param {number} j @param {View} view @param {Motion | null} motion */
const paintColumn = (c, j, view, motion) => {
	const x = j * 120;
	const group = node('g', {}, board);
	const shifting = motion?.type === 'shift';
	const header = node('g', {}, group);
	svgText(header, x + 17, 50, c.bad ? '🧪' : '🍃', { 'font-size': 13, 'text-anchor': 'middle' });
	svgText(header, x + 47, 49, c.date + (c.day <= 3 ? '*' : ''), { 'text-anchor': 'middle' });
	c.lights.forEach((light, i) => node('circle', { cx: x + 87 + i * 15, cy: 45, r: 5.5, fill: COLORS[light] }, header));
	if (shifting) animate(header, motion);
	const current = view.columns[3];
	const availableCounts = j === 3 ? new Map() : countByDomain(current?.domains ?? []);
	if (j === 3) {
		for (const h of view.hist) {
			for (const [domain, count] of countByDomain(h.domains)) {
				availableCounts.set(domain, Math.max(count, availableCounts.get(domain) ?? 0));
			}
		}
	}
	c.domains.forEach((domain, i) => {
		const y = 58 + i * 24;
		const row = node('g', {}, group);
		const available = availableCounts.get(domain) ?? 0;
		const match = view.comparing && available > 0;
		if (match) availableCounts.set(domain, available - 1);
		const missing = view.comparing && j < 3 && !match;
		const color = match ? '#16a34a' : missing ? '#e68a20' : '#929292';
		node('rect', { x: x + 10, y, width: 100, height: 21, rx: 4, fill: color, 'fill-opacity': match || missing ? .16 : .14,
			stroke: color, 'stroke-opacity': match || missing ? .65 : .2 }, row);
		svgText(row, x + 60, y + 14.5, domain, { 'font-size': 11.5, 'text-anchor': 'middle' });
		if (missing) node('path', { d: `M${x + 96} ${y + 11} h7`, stroke: '#e68a20', 'stroke-width': 2, 'stroke-linecap': 'round' }, row);
		if (shifting) animate(row, motion, i + 1);
	});
	if (!shifting) animate(group, motion);
};
/** @param {View} view */
const renderBoard = (view) => {
	if (previous?.key === view.key) return;
	const old = previous;
	const adjacent = old && old.scenario === view.scenario && Math.abs(old.index - view.index) === 1;
	const forward = adjacent && view.index > old.index;
	const retry = adjacent && ((old.phase === 'decision' && view.phase === 'retry') || (old.phase === 'retry' && view.phase === 'decision'));
	board.replaceChildren();
	view.columns.forEach((c, j) => {
		const x = j * 120;
		const comp = view.comparing && c && j < 3 ? view.comparisons.find(a => a.day === c.day) : null;
		const border = comp ? COLORS[comp.reject ? 'red' : 'green'] : 'currentColor';
		svgText(board, x + 60, 12, j === 3 ? 'Текущая' : 'Предыдущая', { 'text-anchor': 'middle', 'font-weight': 600 });
		svgText(board, x + 60, 25, j === 3 ? 'проверка' : `проверка −${3 - j}`, { 'text-anchor': 'middle' });
		node('rect', { x: x + 4, y: 33, width: 112, height: 271, rx: 6, fill: 'none', stroke: border,
			'stroke-opacity': comp ? .8 : .25, 'stroke-dasharray': j === 3 ? 'none' : '4 4' }, board);
		if (!c) {
			const placeholder = node('g', {}, board);
			if (j === 3) [87, 102].forEach(dx => node('circle', { cx: x + dx, cy: 45, r: 5.5, fill: COLORS.gray }, placeholder));
			svgText(placeholder, x + 60, 169, 'Пусто', { 'text-anchor': 'middle', opacity: .3 });
			if (adjacent && !forward && j === 3 && old.columns[j]) animate(placeholder, { type: 'enter', delay: 100 });
		} else {
			for (let i = c.domains.length; i < 10; i++) svgText(board, x + 60, 72 + i * 24, '—', { 'text-anchor': 'middle', opacity: .15 });
		}
	});
	if (adjacent && !matchMedia('(prefers-reduced-motion: reduce)').matches) old.columns.forEach((c, j) => {
		if (!c) return;
		const removed = !view.columns.some(n => n && n.day === c.day);
		if (removed || (retry && j === 3)) paintColumn(c, j, old, removed && forward && view.phase === 'stored' ? { type: 'exit-shift', dx: -120 } : { type: 'leave' });
	});
	view.columns.forEach((c, j) => {
		if (!c) return;
		/** @type {Motion | null} */
		let motion = null;
		if (adjacent) {
			const oldJ = old.columns.findIndex(n => n && n.day === c.day);
			if (retry && j === 3) motion = { type: 'enter', delay: 100 };
			else if (oldJ >= 0 && oldJ !== j) motion = { type: 'shift', dx: (oldJ - j) * 120 };
			else if (oldJ < 0) motion = !forward && old.phase === 'stored' && j === 0 ? { type: 'shift', dx: -120 } : { type: 'enter' };
		}
		paintColumn(c, j, view, motion);
	});
	previous = view;
};

let seed = 689;
let probability = 15;
let storm = 30;
let frames = build(seed, probability, storm);
let index = Math.max(0, frames.findIndex(f => f.phase === 'decision' && f.reject) - 1);
/** @type {{key: keyof Sample, label: string}[]} */
const metrics = [
	{ key: 'suspect', label: 'Подозрительные' }, { key: 'bad', label: 'Отравлено' }, { key: 'fp', label: 'Лишние перепроверки' },
	{ key: 'fixed', label: 'Исправленные' }, { key: 'fn', label: 'Пропущенные' }
];
/** @param {Frame} frame */
const renderMetrics = (frame) => {
	const warmup = frame.day < 4;
	$('warmup').hidden = !warmup;
	$('metrics').classList.toggle('faded', warmup);
	$('metrics').replaceChildren();
	for (const { key, label } of metrics) {
		const denominator = key === 'fixed' || key === 'fn' ? frame.sample.bad : frame.sample.total;
		const count = frame.sample[key];
		const metric = element('div', '', 'metric');
		const heading = element('div', '', 'metric-heading');
		heading.append(element('span', label, 'metric-label'));
		if (key !== 'bad') {
			const help = /** @type {HTMLButtonElement} */ (element('button', '', 'help'));
			help.type = 'button';
			help.dataset.dialog = `metric-help-${key}`;
			help.setAttribute('aria-label', `Что означает показатель «${label}»?`);
			help.setAttribute('aria-haspopup', 'dialog');
			help.setAttribute('aria-controls', help.dataset.dialog);
			help.disabled = warmup;
			const icon = node('svg', { viewBox: '0 0 24 24', class: 'help-icon', 'aria-hidden': 'true' }, help);
			node('circle', { cx: 12, cy: 12, r: 10 }, icon);
			node('path', { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01' }, icon);
			heading.append(help);
		}
		const value = element('div', `${(denominator ? 100 * count / denominator : 0).toFixed(1)}%`, 'metric-value');
		if (key === 'fixed' && count > 0) value.style.color = 'var(--green)';
		metric.append(heading, value, element('div', `${count}/${denominator}`, 'metric-count'));
		$('metrics').append(metric);
	}
	$('warmup-storm').textContent = `Максимальный шторм — ${storm}% (до ${storm / 10} из 10 доменов).`;
};
/** @param {Frame} f */
const renderStatus = (f) => {
	const comparing = f.phase === 'decision' && f.hist.length > 0;
	const judged = ['decision', 'retry', 'stored'].includes(f.phase);
	$('check-count').textContent = `Проверка ${f.day} из ${frames.at(-1).day}`;
	$('check-date').textContent = dateLabel(f.day, true);
	$('face').textContent = !judged ? '🤔' : f.correct ? '😊' : '😞';
	$('face-label').textContent = !judged ? 'Ожидает' : f.correct ? 'Верно' : f.reject ? 'Лишняя перепроверка' : 'Ошибка';
	$('face-label').style.color = !judged ? 'var(--muted)' : f.correct ? 'var(--green)' : 'var(--red)';
	const [title, color] = f.phase === 'empty' ? ['Ожидаем первую проверку', 'muted']
		: f.phase === 'raw' ? ['Ожидаем сравнения', 'yellow']
			: f.phase === 'decision' ? [f.reject ? 'Требуется перезапрос' : 'Выдача принята', f.reject ? 'red' : 'green']
				: f.phase === 'retry' ? ['Перезапрос принят', 'green'] : ['Сохранено в историю', 'muted'];
	$('status-title').textContent = title;
	$('status-title').style.color = `var(--${color})`;
	const detail = $('status-detail');
	detail.replaceChildren();
	if (comparing) {
		const grid = element('div', '', 'comparisons');
		for (const label of ['', 'Пересечение', '', 'Порог', '']) grid.append(element('div', label, 'heading'));
		for (const c of f.comparisons) {
			const score = element('div', `${c.matches}/${c.n} (${c.score.toFixed(2)}%)`, 'score');
			const sign = element('div', c.reject ? '≤' : '>', 'sign');
			score.style.color = sign.style.color = c.reject ? 'var(--red)' : 'var(--green)';
			const mark = element('div', c.reject ? '×' : '✓', `result-mark ${c.reject ? 'fail' : 'pass'}`);
			mark.setAttribute('aria-label', c.reject ? 'Не пройдено' : 'Пройдено');
			grid.append(element('div', c.date), score, sign, element('div', `${c.threshold.toFixed(2)}%`, 'threshold'), mark);
		}
		detail.append(grid, element('div', `${f.passed} из ${f.comparisons.length} · минимум ${f.required}`, 'summary'));
		if (f.shortExempt) detail.append(element('div', `Получено ${f.current.domains.length} результатов. Есть история — количество не проверяем.`, 'short-note'));
	} else {
		const message = element('div', '', 'message');
		if (f.phase === 'empty') message.textContent = 'История отсутствует.';
		else if (f.phase === 'raw') message.textContent = `Получено результатов: ${f.current.domains.length}.`;
		else if (f.phase === 'decision') {
			const result = element('div', f.shortRequired ? `Недостаточно результатов: ${f.current.domains.length} из 8.` : 'Принимаем без сравнения.');
			result.style.color = f.shortRequired ? 'var(--red)' : 'var(--green)';
			message.append(element('div', 'История отсутствует.'), result);
		} else if (f.phase === 'retry') message.append(element('div', 'Принимаем без сравнения.'), element('div', 'Лимит перезапросов исчерпан (1 из 1).'));
		else message.append(element('div', 'Результат перемещён в историю.'), element('div', 'Текущий столбец освобождён.'));
		detail.append(message);
	}
};
/** Render a single frame without advancing the random generator. */
const render = () => {
	const f = frames[index];
	const done = index === frames.length - 1;
	renderMetrics(f);
	renderStatus(f);
	const refreshPath = 'M3 12a9 9 0 1 1 3 6.7M3 12V5m0 7h7';
	const arrowPath = 'm9 18 6-6-6-6';
	const [label, path] = done ? ['Симуляция завершена', 'm5 12 4 4L19 6']
		: !f.current ? ['Запустить проверку', refreshPath]
			: f.phase === 'raw' ? ['Сравнить', arrowPath]
				: f.phase === 'decision' && f.reject ? ['Бесплатная автопроверка', refreshPath] : ['Далее', arrowPath];
	$('next-label').textContent = label;
	$('next-icon').setAttribute('d', path);
	/** @type {HTMLButtonElement} */ ($('next')).disabled = done;
	/** @type {HTMLButtonElement} */ ($('previous')).disabled = index === 0;
	/** @type {HTMLInputElement} */ ($('timeline')).value = String(index);
	$('timeline-count').textContent = `${index + 1} / ${frames.length}`;
	const scenario = `majority:intersection:${seed}:${probability}:${storm}`;
	renderBoard({ key: `${scenario}:${index}`, scenario, index, columns: [...Array(3 - f.hist.length).fill(null), ...f.hist, f.current],
		phase: f.phase, hist: f.hist, comparing: f.phase === 'decision' && f.hist.length > 0, comparisons: f.comparisons });
};
/** @param {number} next */
const go = (next) => {
	index = Math.max(0, Math.min(next, frames.length - 1));
	render();
};
/** Rebuild the scenario after a settings change. */
const rebuild = () => {
	$('settings-summary').textContent = `K = ${probability}% · Шторм ≤ ${storm}%`;
	$('probability-output').textContent = `${probability}%`;
	$('storm-output').textContent = `${storm}%`;
	$('storm-description').textContent = `Заменяется от 0 до ${storm / 10} доменов из 10 за проверку.`;
	/** @type {HTMLInputElement} */ ($('probability')).value = String(probability);
	/** @type {HTMLInputElement} */ ($('storm')).value = String(storm);
	frames = build(seed, probability, storm);
	go(0);
};
/** @param {boolean} open */
const setSettings = (open) => {
	$('settings').hidden = !open;
	$('settings-toggle').setAttribute('aria-expanded', String(open));
};
$('settings-toggle').addEventListener('click', () => setSettings($('settings').hidden));
$('new-scenario').addEventListener('click', () => { seed = seed * 48271 % MODULUS; rebuild(); });
$('probability').addEventListener('input', e => { probability = Number(/** @type {HTMLInputElement} */ (e.target).value); rebuild(); });
$('storm').addEventListener('input', e => { storm = Number(/** @type {HTMLInputElement} */ (e.target).value); rebuild(); });
$('reset-settings').addEventListener('click', () => { probability = 15; storm = 30; rebuild(); });
$('restart').addEventListener('click', () => go(0));
$('previous').addEventListener('click', () => go(index - 1));
$('next').addEventListener('click', () => go(index + 1));
$('timeline').addEventListener('input', e => go(Number(/** @type {HTMLInputElement} */ (e.target).value)));
document.addEventListener('click', e => {
	const target = /** @type {HTMLElement} */ (e.target);
	const dialogButton = target.closest('[data-dialog]');
	if (dialogButton) {
		const dialog = /** @type {HTMLDialogElement} */ (document.getElementById(dialogButton.dataset.dialog));
		setSettings(false);
		dialog.showModal();
	}
	const close = target.closest('.close');
	if (close) close.closest('dialog').close();
	if (!target.closest('.settings-wrap')) setSettings(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') setSettings(false); });
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
$('settings-summary').textContent = `K = ${probability}% · Шторм ≤ ${storm}%`;
$('probability-output').textContent = `${probability}%`;
$('storm-output').textContent = `${storm}%`;
$('storm-description').textContent = `Заменяется от 0 до ${storm / 10} доменов из 10 за проверку.`;
render();

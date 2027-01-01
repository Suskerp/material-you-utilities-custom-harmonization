import { inputs } from '../../models/constants/inputs';
import { THEME_NAME } from '../../models/constants/theme';
import { HassElement } from '../../models/interfaces';
import { InputField } from '../../models/interfaces/Input';
import { querySelectorAsync } from '../async';
import { getEntityIdAndValue } from '../common';
import { refreshCustomColors } from './json';

/** Everything the page-level theme is built from, in application order. */
const FIELDS: InputField[] = [
	'mode',
	'image_url',
	'base_color',
	'card_type',
	'css_file',
	'json_file',
	'appbar',
	'appbar_title',
	'navbar',
	'navbar_labels',
	'navrail_labels',
];

/** Inputs read by a handler that are not in FIELDS themselves. */
const EXTRA_KEY_FIELDS: InputField[] = [
	'scheme',
	'contrast',
	'spec',
	'platform',
	'harmonize',
];

function getHass(): HassElement['hass'] | undefined {
	return (document.querySelector('home-assistant') as HassElement | null)?.hass;
}

/**
 * What a full pass depends on: the effective theme, who is logged in, and
 * every input value as it resolves right now. Home Assistant delivers these
 * separately while the page starts (the user, the saved theme preference and
 * the entity states each arrive on their own), so a single pass at "first
 * load" can run on an incomplete picture: before the user is known it reads
 * the settings for everyone instead of the user's own, and before the saved
 * theme preference arrives the theme is not Material You yet and nothing is
 * applied at all. Admins get no initial subscription result that would
 * correct this afterwards.
 */
function currentKey(hass: HassElement['hass']): string {
	return JSON.stringify([
		hass.themes?.theme ?? '',
		hass.user?.id ?? '',
		window.browser_mod?.browserID ?? '',
		...[...FIELDS, ...EXTRA_KEY_FIELDS].map(
			(field) => getEntityIdAndValue(field).value,
		),
	]);
}

let appliedKey: string | undefined;
let wasValid = false;
let running = false;
let again = false;
let backgroundFixed = false;

/** Keep the html background on the surface color (upstream first-load fix). */
function fixBackground(html: HTMLElement) {
	if (backgroundFixed) return;
	backgroundFixed = true;
	const fix = () =>
		html.style.setProperty('background-color', 'var(--md-sys-color-surface)');
	const observer = new MutationObserver(() => {
		observer.disconnect();
		fix();
		observe();
	});
	const observe = () =>
		observer.observe(html, { attributes: true, attributeFilter: ['style'] });
	fix();
	observe();
}

/**
 * Bring the page in line with the current theme, user and inputs. Runs the
 * full pass only when something it depends on changed since the last pass, so
 * it is cheap to call on every signal that the page may have settled further.
 */
export async function reconcile() {
	if (running) {
		again = true;
		return;
	}
	running = true;
	try {
		do {
			again = false;
			const hass = getHass();
			if (!hass?.themes?.theme || !hass.states) continue;

			const valid = hass.themes.theme == THEME_NAME;
			const key = currentKey(hass);
			if (key != appliedKey && (valid || wasValid)) {
				const html = await querySelectorAsync(document, 'html');
				const args = { targets: [html] };
				for (const field of FIELDS) {
					try {
						await inputs[field].handler({
							...args,
							...getEntityIdAndValue(field),
						});
					} catch (e) {
						console.error(e);
					}
				}
				if (valid) fixBackground(html);
				appliedKey = key;
				wasValid = valid;
			}

			// Dark mode and the primary color are not inputs, check them apart
			await refreshCustomColors();
		} while (again);
	} finally {
		running = false;
	}
}

let timer: ReturnType<typeof setTimeout> | undefined;

/** Reconcile shortly after the last of a burst of signals. */
export function scheduleReconcile(delay = 300) {
	clearTimeout(timer);
	timer = setTimeout(() => reconcile(), delay);
}

/**
 * Watch every signal that the theme, the mode or the session changed.
 * Home Assistant writes the theme as inline styles on <html> and the mode in
 * the color-scheme meta tag, so both change on a live theme or dark mode
 * switch. The timed checks cover a slow start, where the user, the saved
 * theme preference or the states arrive after the first pass without any
 * change to the page itself.
 */
export function watchSettle() {
	const schedule = () => scheduleReconcile();

	new MutationObserver(schedule).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['style'],
	});
	const head = document.head;
	if (head) {
		new MutationObserver(schedule).observe(head, {
			subtree: true,
			attributes: true,
			attributeFilter: ['content'],
		});
	}
	window
		.matchMedia?.('(prefers-color-scheme: dark)')
		.addEventListener?.('change', schedule);
	window.addEventListener('visibilitychange', () => {
		if (!document.hidden) schedule();
	});
	window.addEventListener('pageshow', schedule);
	window.addEventListener('online', schedule);
	window.addEventListener('connection-status', () => {
		schedule();
		// The states arrive some time after the connection is back
		for (const ms of [1000, 3000, 8000]) {
			setTimeout(() => reconcile(), ms);
		}
	});

	for (const ms of [250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000]) {
		setTimeout(() => reconcile(), ms);
	}
}

import { HassElement } from '../../models/interfaces';
import { IHandlerArguments } from '../../models/interfaces/Input';
import { getEntityIdAndValue, getTargets, isThemeValid } from '../common';
import { debugToast } from '../logging';
import { harmonizeCustomColors, unsetCustomColors } from './harmonizeCustom';

export async function setCustomColorsFromJson(args: IHandlerArguments) {
	const hass = (document.querySelector('home-assistant') as HassElement).hass;
	const targets = args.targets ?? (await getTargets());

	try {
		if (!isThemeValid()) {
			await unsetCustomColors(args);
			return;
		}

		// Upstream handlers receive the helper value in args (initial calls and
		// subscriptions); fall back to looking it up for direct calls.
		const path = (args.value ??
			getEntityIdAndValue('json_file', args.id).value) as string;
		if (!path) {
			await unsetCustomColors(args);
			return;
		}

		const text = await fetchJsonText(hass, path);

		const isDark = getDarkMode(hass);
		const customColors = extractVariablesFromJsonForMode(text, isDark);
		if (!Object.keys(customColors).length) {
			await unsetCustomColors(args);
			return;
		}

		await harmonizeCustomColors(customColors, args, targets);
		applied = { path, isDark, primary: currentPrimary() };
	} catch (e) {
		console.error('Failed to apply custom colors from JSON:', e);
		debugToast(String(e));
	}
}

/**
 * What the custom colors were last computed for. They depend on the mode
 * (light or dark section of the file) and on the primary color they are
 * harmonized against, and both are read once per application. On a phone the
 * app often settles dark mode and the theme only after that first pass, which
 * left the custom colors on the wrong set until the helper changed.
 */
let applied: { path: string; isDark: boolean; primary: string } | undefined;

function currentPrimary(): string {
	return getComputedStyle(document.documentElement)
		.getPropertyValue('--primary-color')
		.trim();
}

/**
 * Re-apply the custom colors when the mode or the primary color changed since
 * they were last applied. Cheap when nothing changed, so it can run on every
 * theme update Home Assistant makes to the page.
 */
export async function refreshCustomColorsIfStale() {
	if (!applied) return;
	const hass = (document.querySelector('home-assistant') as HassElement)
		?.hass;
	if (!hass) return;
	if (
		getDarkMode(hass) == applied.isDark &&
		currentPrimary() == applied.primary
	) {
		return;
	}
	await setCustomColorsFromJson({});
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Home Assistant writes the theme (including a dark mode switch) as inline
 * styles on <html>, so watch that attribute and the system color scheme, and
 * re-check the custom colors shortly after either settles.
 */
export function watchCustomColors() {
	const schedule = () => {
		clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => refreshCustomColorsIfStale(), 300);
	};
	new MutationObserver(schedule).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['style'],
	});
	window
		.matchMedia?.('(prefers-color-scheme: dark)')
		.addEventListener?.('change', schedule);
	window.addEventListener('visibilitychange', () => {
		if (!document.hidden) schedule();
	});
}

const FETCH_ATTEMPTS = 4;

/**
 * Fetch the custom colors file, retrying with backoff (1 s, 2 s, 4 s).
 * On a phone the first request often runs while the app is still
 * (re)connecting, and a single failure used to leave the custom colors
 * missing until the helper changed. A missing file (4xx other than
 * 408/429) is not retried.
 */
async function fetchJsonText(
	hass: HassElement['hass'],
	path: string,
): Promise<string> {
	let lastError: unknown;
	for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt++) {
		try {
			const res = path.includes('://')
				? await fetch(path, { mode: 'cors', cache: 'no-cache' })
				: await hass.fetchWithAuth(path, {
						mode: 'cors',
						cache: 'no-cache',
					});
			if (res.ok) return await res.text();

			lastError = new Error(await res.text().catch(() => `HTTP ${res.status}`));
			const permanent =
				res.status >= 400 &&
				res.status < 500 &&
				res.status != 408 &&
				res.status != 429;
			if (permanent) break;
		} catch (e) {
			lastError = e;
		}
		if (attempt < FETCH_ATTEMPTS - 1) {
			await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
		}
	}
	throw lastError;
}

function getDarkMode(hass: HassElement['hass']): boolean {
	if (hass?.themes && typeof hass.themes.darkMode === 'boolean')
		return hass.themes.darkMode;
	return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export function extractVariablesFromJsonForMode(
	src: string,
	isDark: boolean,
): Record<string, string> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(src);
	} catch {
		return {};
	}
	const root: Record<string, unknown> =
		parsed && typeof parsed === 'object'
			? (parsed as Record<string, unknown>)
			: {};

	const section = pickSection(root, isDark);
	const map = resolveColorsMap(section);

	const out: Record<string, string> = {};
	for (const [rawKey, rawVal] of Object.entries(map)) {
		const key = normalizeVarName(String(rawKey));
		if (!key) continue;

		const val =
			typeof rawVal === 'string' ? rawVal.trim() : String(rawVal ?? '').trim();
		const normHex = normalizeHex(val);
		if (normHex) out[key] = normHex;
	}
	return out;
}

function pickSection(
	root: Record<string, unknown>,
	isDark: boolean,
): Record<string, unknown> {
	if (root && typeof root === 'object' && ('light' in root || 'dark' in root)) {
		const section = isDark ? root.dark : root.light;
		return section && typeof section === 'object'
			? (section as Record<string, unknown>)
			: {};
	}
	return root;
}

function resolveColorsMap(
	node: Record<string, unknown>,
): Record<string, unknown> {
	if (
		node &&
		typeof node === 'object' &&
		node.colors &&
		typeof node.colors === 'object'
	)
		return node.colors as Record<string, unknown>;
	return node && typeof node === 'object' ? node : {};
}

function normalizeVarName(k: string): string | null {
	k = k.trim();
	if (!/^[a-zA-Z0-9_-]+$/.test(k)) return null;
	const bare = k.startsWith('--') ? k.slice(2) : k;
	return bare ? `--${bare}` : null;
}

function normalizeHex(s: string): string | null {
	// #RGB
	let m = s.match(/^#([0-9a-fA-F]{3})$/);
	if (m) {
		const [r, g, b] = m[1].split('').map((ch) => ch + ch);
		return `#${(r + g + b).toUpperCase()}`;
	}
	// #RRGGBB
	m = s.match(/^#([0-9a-fA-F]{6})$/);
	if (m) return `#${m[1].toUpperCase()}`;
	return null;
}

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
			applied = undefined;
			return;
		}

		// Upstream handlers receive the helper value in args (initial calls and
		// subscriptions); fall back to looking it up for direct calls.
		const path = (args.value ??
			getEntityIdAndValue('json_file', args.id).value) as string;
		if (!path) {
			await unsetCustomColors(args);
			applied = { path: '', isDark: getDarkMode(hass), primary: '' };
			return;
		}

		// The last known file at once, so the colors never wait for the network
		// and nothing that awaits this can get stuck on a request that hangs.
		const known = readStored(path);
		if (known != undefined) {
			await applyText(known, path, args, targets);
		}
		loadJsonText(hass, path)
			.then(async (text) => {
				if (text == known && applied?.path == path) return;
				// The helper may point to another file by now
				if (getEntityIdAndValue('json_file', args.id).value != path) return;
				await applyText(text, path, args, targets);
			})
			.catch((e) => {
				if (known == undefined) applied = undefined;
				console.error('Failed to load custom colors from JSON:', e);
				debugToast(String(e));
			});
	} catch (e) {
		applied = undefined;
		console.error('Failed to apply custom colors from JSON:', e);
		debugToast(String(e));
	}
}

async function applyText(
	text: string,
	path: string,
	args: IHandlerArguments,
	targets: HTMLElement[],
) {
	const hass = (document.querySelector('home-assistant') as HassElement).hass;
	// Read the mode now: it may have settled while the file was loading
	const isDark = getDarkMode(hass);
	const customColors = extractVariablesFromJsonForMode(text, isDark);
	if (!Object.keys(customColors).length) {
		await unsetCustomColors(args);
	} else {
		await harmonizeCustomColors(customColors, args, targets);
	}
	applied = { path, isDark, primary: currentPrimary() };
}

const STORAGE_KEY = 'material-you-custom-colors';

/** The file as it was last loaded on this device. */
function readStored(path: string): string | undefined {
	try {
		const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
		return stored?.path == path ? stored.text : undefined;
	} catch {
		return undefined;
	}
}

function writeStored(path: string, text: string) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify({ path, text }));
	} catch {
		// Storage full or blocked: the colors then wait for the file again
	}
}

const loading = new Map<string, Promise<string>>();

/** Load the file, one request at a time however many callers want it. */
function loadJsonText(
	hass: HassElement['hass'],
	path: string,
): Promise<string> {
	let request = loading.get(path);
	if (!request) {
		request = fetchJsonText(hass, path)
			.then((text) => {
				writeStored(path, text);
				return text;
			})
			.finally(() => loading.delete(path));
		loading.set(path, request);
	}
	return request;
}

/**
 * What the custom colors were last computed for. They depend on the mode
 * (light or dark section of the file) and on the primary color they are
 * harmonized against, and both are read once per application. Unset while
 * nothing was applied successfully, so a failed load is tried again.
 */
let applied: { path: string; isDark: boolean; primary: string } | undefined;

function currentPrimary(): string {
	return getComputedStyle(document.documentElement)
		.getPropertyValue('--primary-color')
		.trim();
}

/**
 * Re-apply the custom colors when the file, the mode or the primary color
 * changed since they were last applied, or when they never loaded. Cheap when
 * nothing changed, so it can run on every theme update Home Assistant makes
 * to the page, including a live switch between light and dark.
 */
export async function refreshCustomColors() {
	const hass = (document.querySelector('home-assistant') as HassElement)?.hass;
	if (!hass?.themes || !isThemeValid()) return;

	const path = getEntityIdAndValue('json_file').value as string;
	if (applied && applied.path == path) {
		if (!path) return;
		if (
			getDarkMode(hass) == applied.isDark &&
			currentPrimary() == applied.primary
		) {
			return;
		}
	}
	await setCustomColorsFromJson({});
}

const FETCH_ATTEMPTS = 4;
const FETCH_TIMEOUT = 8000;

/**
 * One request, given up after FETCH_TIMEOUT. A phone that is waking up can
 * leave a request (or the token refresh fetchWithAuth waits for) pending
 * forever. Files under /local and /hacsfiles are public, so those skip the
 * token altogether.
 */
async function fetchWithTimeout(
	hass: HassElement['hass'],
	path: string,
): Promise<{ ok: boolean; status: number; text: string }> {
	const controller = new AbortController();
	const init: RequestInit = {
		mode: 'cors',
		cache: 'no-cache',
		signal: controller.signal,
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			(async () => {
				const res = /:\/\/|^\/(local|hacsfiles)\//.test(path)
					? await fetch(path, init)
					: await hass.fetchWithAuth(path, init);
				return { ok: res.ok, status: res.status, text: await res.text() };
			})(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					reject(new Error(`Timeout loading ${path}`));
					controller.abort();
				}, FETCH_TIMEOUT);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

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
			const res = await fetchWithTimeout(hass, path);
			if (res.ok) return res.text;

			lastError = new Error(res.text || `HTTP ${res.status}`);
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

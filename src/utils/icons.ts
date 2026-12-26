const ICON_SETS = ['m3o', 'm3of', 'm3s', 'm3sf', 'm3r', 'm3rf'];
const BASE_URL = '/material_symbols';
const RETRY_DELAYS = [1000, 3000];

interface CustomIcon {
	path: string;
	viewBox?: string;
}

interface CustomIconSet {
	getIcon: (name: string) => Promise<CustomIcon>;
	getIconList: () => Promise<{ name: string }[]>;
}

const requests: Record<string, Promise<CustomIcon | undefined>> = {};

async function fetchIcon(url: string): Promise<CustomIcon | undefined> {
	for (let attempt = 0; ; attempt++) {
		try {
			const response = await fetch(url);
			if (response.ok) {
				const svg = new DOMParser()
					.parseFromString(await response.text(), 'image/svg+xml')
					.querySelector('svg');
				const path = Array.from(svg?.querySelectorAll('path') ?? [])
					.map((element) => element.getAttribute('d'))
					.filter(Boolean)
					.join(' ');
				return path
					? { path, viewBox: svg?.getAttribute('viewBox') ?? '0 0 24 24' }
					: undefined;
			}
			// No such icon, or the integration is not installed: asking again
			// will not help
			if (response.status < 500) return undefined;
		} catch {
			// Connection trouble, common while a phone wakes up
		}
		if (attempt >= RETRY_DELAYS.length) return undefined;
		await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]));
	}
}

async function getIcon(set: string, name: string): Promise<CustomIcon> {
	const url = `${BASE_URL}/${set}/${encodeURIComponent(name)}.svg`;
	requests[url] ??= fetchIcon(url);
	const icon = await requests[url];
	if (!icon) {
		// Let the next element that wants this icon try again
		delete requests[url];
	}
	// Home Assistant reads .path without checking the result, so a missing icon
	// is an empty one rather than an error in the console
	return icon ?? { path: '' };
}

async function getIconList(set: string): Promise<{ name: string }[]> {
	try {
		const response = await fetch(`${BASE_URL}/${set}/icons.json`);
		const list = response.ok ? await response.json() : [];
		return Array.isArray(list) ? list : [];
	} catch {
		return [];
	}
}

/**
 * The Material Symbols integration only registers its icon sets after it has
 * downloaded the full list of every set. Home Assistant looks a set up once per
 * icon, so every icon drawn before that stays blank for good. Register the sets
 * right away with a version that fetches single icons and needs no list; the
 * integration replaces it when it is ready. A set that is already registered is
 * left alone. Nothing is requested until an icon, or the icon picker, asks.
 */
export function registerIconSets() {
	const global = window as unknown as {
		customIcons?: Record<string, CustomIconSet>;
	};
	// Home Assistant keeps a reference to this object: extend, never replace
	const customIcons = (global.customIcons ??= {});
	for (const set of ICON_SETS) {
		customIcons[set] ??= {
			getIcon: (name) => getIcon(set, name),
			getIconList: () => getIconList(set),
		};
	}
}

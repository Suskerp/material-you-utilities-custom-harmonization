const FILE = '/material-you-utilities.min.js';

/**
 * Replaces the browser's copy of this script when Home Assistant has a newer
 * one.
 *
 * Home Assistant lets a browser keep the file for 31 days. A script from
 * `extra_module_url` has no version in its URL, so an update would stay unused
 * for that time. This asks Home Assistant each time a page opens. Home
 * Assistant sends the file only when it changed, and the next page load uses
 * it.
 */
export async function refreshCachedScript() {
	try {
		const urls = new Set(
			performance
				.getEntriesByType('resource')
				.map((entry) => entry.name)
				.filter((name) => {
					const url = new URL(name, location.href);
					return url.origin == location.origin && url.pathname.endsWith(FILE);
				}),
		);
		for (const url of urls) {
			const response = await fetch(url, { cache: 'no-cache' });
			// The browser stores the new copy when the script reads the body
			await response.arrayBuffer();
		}
	} catch {
		// Offline or restarting: the next page load asks again
	}
}

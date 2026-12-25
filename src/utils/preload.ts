const STORAGE_KEY = 'material-you-preload-materia';

/**
 * Home Assistant only asks for dashboard cards once the dashboard opens. Have
 * the browser fetch and compile the Materia cards while the app is still
 * starting, so they appear sooner. Only a preload: it runs nothing, and the
 * dashboard's own import of the same URL then uses it. The URL (with its
 * version) is the one Materia was loaded from last time; after an update it is
 * one load behind, which costs nothing but the head start.
 */
export function preloadMateria() {
	try {
		const url = localStorage.getItem(STORAGE_KEY);
		if (url && new URL(url).origin == location.origin) {
			const link = document.createElement('link');
			link.rel = 'modulepreload';
			link.href = url;
			document.head.appendChild(link);
		}
	} catch {
		// Storage blocked or an unusable value: load as usual
	}

	customElements.whenDefined('materia-card').then(() => {
		const url = (globalThis as unknown as Record<symbol, unknown>)[
			Symbol.for('materia.entry-url')
		];
		if (typeof url != 'string') return;
		try {
			localStorage.setItem(STORAGE_KEY, url);
		} catch {
			// Not essential
		}
	});
}

import packageInfo from '../package.json';
import { MaterialYouConfigCard } from './classes/material-you-config-card';
import { MaterialYouPanel } from './classes/material-you-panel';
import { inputs } from './models/constants/inputs';

import { THEME_NAME, THEME_TOKEN } from './models/constants/theme';
import { InputField } from './models/interfaces/Input';
import {
	getAsync,
	getHomeAssistantMainAsync,
	handleWhenReady,
	querySelectorAsync,
} from './utils/async';
import { getEntityIdAndValue } from './utils/common';
import { setExplicitStyles, setStyles, setTheme } from './utils/handlers';
import { reconcile, watchSettle } from './utils/handlers/settle';
import { registerIconSets } from './utils/icons';
import { mdLog } from './utils/logging';
import { preloadMateria } from './utils/preload';
import { refreshCachedScript } from './utils/refresh';
import { setupSubscriptions } from './utils/subscriptions';

async function main() {
	if (window.MaterialYouInit) {
		return;
	}
	window.MaterialYouInit = true;
	registerIconSets();
	preloadMateria();
	// Not during the page load: the page load does not need the answer
	setTimeout(refreshCachedScript, 5000);

	const funcs = [];

	// Set styles on main window custom elements
	// Do this before anything else because it's time sensitive
	funcs.push(setStyles(window));
	funcs.push(setExplicitStyles());

	mdLog(
		document.querySelector('html') as HTMLElement,
		`${THEME_NAME} Utilities v${packageInfo.version}`,
	);

	// Call handlers on iframe when it's added
	const haMain = await getHomeAssistantMainAsync();
	const observer = new MutationObserver(async (mutations) => {
		for (const mutation of mutations) {
			for (const addedNode of mutation.addedNodes) {
				if (addedNode.nodeName == 'IFRAME') {
					const iframe = (await querySelectorAsync(
						haMain.shadowRoot as ShadowRoot,
						'iframe',
					)) as HTMLIFrameElement;
					const contentWindow = await getAsync(iframe, 'contentWindow');
					setStyles(contentWindow as typeof globalThis);

					const document = (await getAsync(
						contentWindow as Node,
						'document',
					)) as Document;
					const body = await querySelectorAsync(document, 'body');
					const args = { targets: [body] };
					const fields: InputField[] = ['base_color', 'card_type', 'css_file'];
					for (const field of fields) {
						await inputs[field].handler({
							...args,
							...getEntityIdAndValue(field),
						});
					}
				}
			}
		}
	});
	observer.observe(haMain.shadowRoot as ShadowRoot, {
		subtree: true,
		childList: true,
	});

	// Define Material You Panel custom element
	customElements.define(`${THEME_TOKEN}-config-card`, MaterialYouConfigCard);
	customElements.define(`${THEME_TOKEN}-panel`, MaterialYouPanel);

	// Call handlers on first load
	const setOnFirstLoad = async () => {
		let theme = '';

		handleWhenReady(
			// Applies everything, and again whenever the theme, the user or an
			// input turns out to have settled after this first pass
			async () => reconcile(),
			async () => {
				const hass = (await getHomeAssistantMainAsync()).hass;
				theme = hass?.themes?.theme;
				return Boolean(theme);
			},
			Infinity,
		);
	};
	funcs.push(setOnFirstLoad());

	// Call handlers on visibility change
	window.addEventListener('visibilitychange', async () => {
		if (!document.hidden) {
			const fields: InputField[] = ['base_color', 'card_type', 'css_file'];
			for (const field of fields) {
				await inputs[field].handler({
					...getEntityIdAndValue(field),
				});
			}
		}
	});

	// Keep the theme and custom colors right when the app settles the user,
	// the theme or dark mode after the first pass (common on phones), and on
	// a live theme or dark mode switch
	watchSettle();

	funcs.push(setupSubscriptions({}));

	const setupThemeChangeSubscriptions = async () => {
		handleWhenReady(
			async () => {
				const hass = (await getHomeAssistantMainAsync()).hass;
				if (hass.user?.is_admin) {
					// Trigger on set theme service call
					hass.connection.subscribeEvents(
						(e: Record<string, Record<string, string>>) => {
							if (e?.data?.service == 'set_theme') {
								setTimeout(() => setTheme({}), 1000);
							}
						},
						'call_service',
					);
				}
			},
			async () => {
				const hass = (await getHomeAssistantMainAsync()).hass;
				const userId = hass.user?.id;
				return hass.connection.connected && Boolean(userId);
			},
			Infinity,
		);
	};
	funcs.push(setupThemeChangeSubscriptions());

	await Promise.all(funcs);
}

await main();

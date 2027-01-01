import { HassElement } from '../../models/interfaces';
import { IHandlerArguments } from '../../models/interfaces/Input';
import { isThemeValid } from '../common';
import { debugToast, mdLog } from '../logging';

interface IThemePreferences {
	theme?: string;
	dark?: boolean;
	primaryColor?: string;
	accentColor?: string;
}

/**
 * Set the light or dark mode of the user.
 *
 * Home Assistant stores the mode together with the theme name of the user. A
 * page that is still loading can have an old theme name. So this function reads
 * the stored theme and mode first. Then it changes only the mode.
 */
export async function setMode(args: IHandlerArguments) {
	if (args.targets?.some((target) => target.nodeName.includes('CONFIG-CARD'))) {
		return;
	}

	try {
		const modes: Record<string, boolean | undefined> = {
			auto: undefined,
			light: false,
			dark: true,
		};
		const value = String(args.value);
		// "profile" leaves the mode in the user profile as it is
		if (!(value in modes) || !isThemeValid()) {
			return;
		}
		const dark = modes[value];

		const base = document.querySelector('home-assistant') as HassElement;
		const { value: stored } = await base.hass.connection.sendMessagePromise<{
			value: IThemePreferences | null;
		}>({ type: 'frontend/get_user_data', key: 'theme' });
		const current = (
			base.hass as unknown as { selectedTheme?: IThemePreferences | null }
		).selectedTheme;
		if (current?.dark === dark && (!stored || stored.dark === dark)) {
			return;
		}

		const event = new Event('settheme', { bubbles: true, composed: true });
		event.detail = { ...stored, dark };
		base.dispatchEvent(event);
		mdLog(
			document.querySelector('html') as HTMLElement,
			`Mode set to ${value}.`,
			true,
		);
	} catch (e) {
		console.error(e);
		debugToast(String(e));
	}
}

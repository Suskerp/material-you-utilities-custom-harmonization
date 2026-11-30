import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig([
	{
		extends: [eslint.configs.recommended, tseslint.configs.recommended],
		rules: {
			'no-unused-vars': 'off',
			'@typescript-eslint/no-unused-vars': [
				'error',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
				},
			],
		},
		ignores: ['node_modules/*', 'dist/*'],
	},
	{
		// Release tooling runs in Node, not the browser
		files: ['scripts/**/*.mjs'],
		languageOptions: {
			globals: { process: 'readonly', console: 'readonly' },
		},
	},
]);

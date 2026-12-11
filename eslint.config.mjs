import guardian from '@guardian/eslint-config';
import globals from 'globals';

export default [
	{ ignores: ['lambdas/*/dist/', 'tasks/*/dist/', 'api/dist/'] },
	...guardian.configs.recommended,
	{
		files: ['**/*.{js,mjs,jsx,ts,mts,tsx}'],
		languageOptions: {
			sourceType: 'module',
			parserOptions: { sourceType: 'module' },
			globals: {
				// Flat config merges globals, so unwanted inherited names must be disabled.
				...Object.fromEntries(
					Object.keys({ ...globals.browser, ...globals.node }).map((name) => [
						name,
						'off',
					]),
				),
				...globals.nodeBuiltin,
			},
		},
	},
	{
		files: ['**/*.{ts,tsx,mts,cts}'],
		rules: {
			'@typescript-eslint/no-unused-vars': [
				'warn',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
					caughtErrorsIgnorePattern: '^_',
				},
			],
		},
	},
	{
		files: ['api/src/**/*.ts'],
		ignores: ['api/src/**/*.test.ts'],
		rules: {
			'no-restricted-syntax': [
				'warn',
				{
					selector: "MemberExpression[object.name='console']",
					message:
						"Prefer getLogger() from 'api/src/logger.ts', over `console.*`. The former better supports structured logging, and in Express code it will add request metadata to each line.",
				},
			],
		},
	},
];

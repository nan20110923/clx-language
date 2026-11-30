import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

export default [
	{
		ignores: ['dist/**', '.artifacts/**', 'node_modules/**'],
	},
	{
		files: ['src/**/*.ts'],
		languageOptions: {
			parser: tsParser,
			ecmaVersion: 2022,
			sourceType: 'module',
		},
		plugins: {
			'@typescript-eslint': tseslint,
		},
		rules: {
			// TypeScript already reports these; the ESLint versions disagree with tsc
			// (e.g. on overloads and on ambient declarations) and produce false positives.
			'no-undef': 'off',
			'no-unused-vars': 'off',

			// Real defects worth failing CI on.
			'no-var': 'error',
			'prefer-const': 'error',
			'no-eq-null': 'error',
			'eqeqeq': ['error', 'smart'],
			'no-fallthrough': 'error',
			'no-self-assign': 'error',
			'no-unreachable': 'error',
			'no-constant-condition': ['error', { checkLoops: false }],
			'no-async-promise-executor': 'error',
			'no-promise-executor-return': 'error',
			'no-return-assign': 'error',
			'no-throw-literal': 'error',
			'no-template-curly-in-string': 'error',
			'no-implicit-coercion': ['error', { boolean: false }],
			'no-useless-catch': 'error',
			'no-useless-escape': 'error',

			'@typescript-eslint/no-unused-vars': ['error', {
				args: 'none',
				varsIgnorePattern: '^_',
				caughtErrors: 'none',
			}],
			'@typescript-eslint/no-explicit-any': 'off',
			'@typescript-eslint/no-non-null-assertion': 'off',
			'@typescript-eslint/ban-types': 'off',
			'@typescript-eslint/no-this-alias': 'off',
			'@typescript-eslint/no-empty-object-type': 'off',
		},
	},
	{
		// The wordPattern in languageConfiguration is a deliberate, fully-escaped
		// character class kept close to the VS Code docs form. The escapes are
		// redundant but harmless, and rewriting them risks changing the meaning.
		// activate.ts's inline values regex has the same shape.
		files: ['src/language/languageConfiguration.ts', 'src/debug/activate.ts'],
		rules: {
			'no-useless-escape': 'off',
		},
	},
	{
		// 打包/发布脚本。
		//
		// `scripts/` 之前完全不在 lint 范围内 —— `yarn lint` 只跑 `eslint src`，
		// 于是这些脚本的缺陷只能靠打 tag 发现。
		//
		// 这里**没有**禁止 console.log。试过之后发现那样的规则是错的：好几个脚本
		// 的 stdout 就是它存在的理由（`check-vsix-contents.mjs` 往 stdout 打
		// `::error …` 正是 GitHub Actions 的命令协议，`check-public.mjs` 和
		// `e2e-smoke.mjs` 的输出本身就是产品），一刀切只会换来十几行豁免注释。
		//
		// 真正的缺陷模式更窄：`stdio: 'inherit'` 会把子进程的输出混进调用方的
		// stdout。`package-release.mjs` 就是因此在打 tag 时把 vsix 路径变成了
		// 42 行字符串。所以精确禁这一条，并把"stdout 恰好一行"的契约交给
		// test/releaseContract.test.ts —— 它能覆盖整条链路，比 lint 更直接。
		files: ['scripts/**/*.mjs'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			globals: {
				process: 'readonly',
				console: 'readonly',
				Buffer: 'readonly',
				URL: 'readonly',
				__dirname: 'readonly',
			},
		},
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: "Property[key.name='stdio'] > Literal[value='inherit']",
					message:
						"stdio: 'inherit' leaks the child's stdout into this script's stdout. " +
						"Use ['ignore', process.stderr, process.stderr] when the script's stdout is " +
						"an interface (a path consumed by $(...)), or ['inherit', 'inherit', 'inherit']-style " +
						"explicit streams when it is not.",
				},
			],

			// 和 src 同一批真实缺陷
			'no-var': 'error',
			'prefer-const': 'error',
			'no-eq-null': 'error',
			eqeqeq: ['error', 'smart'],
			'no-fallthrough': 'error',
			'no-self-assign': 'error',
			'no-unreachable': 'error',
			'no-constant-condition': ['error', { checkLoops: false }],
			'no-async-promise-executor': 'error',
			'no-promise-executor-return': 'error',
			'no-return-assign': 'error',
			'no-throw-literal': 'error',
			'no-template-curly-in-string': 'error',
			'no-useless-catch': 'error',
		},
	},
];

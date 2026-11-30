#!/usr/bin/env node
/**
 * 断言一个 vsix 里装的东西对。
 *
 * 为什么单独一个脚本：这段检查原本在 `build.yml` 和 `publish.yml` 里各抄了一份，
 * 两份很快就漂了 —— 逻辑一样，注释和错误文案不同。它守的是"出厂内容是白名单"，
 * 而白名单一旦有一边漏改，那边的通道就会发出没人检查过的包。命中的第一个
 * 真实问题就是 `res/app-icon.*`（只有打包脚本读，不该分发）只在 build.yml 里被
 * 挡住过一段时间。
 *
 * 现在只有一个来源。workflow 里只需要：
 *
 *     node scripts/check-vsix-contents.mjs "$vsix"
 *
 * 退出码：0 全部通过，1 有文件缺失 / 多余 / 不该发布。
 *
 * 白名单的设计说明（改之前请读）：
 *
 * - 出厂内容是**白名单**，不是黑名单。历史上这里是 grep 'src/|out/' 这种
 *   黑名单，两次漏过东西（1.0.17 漏了 src/ 和 out/，随后 test/ 和
 *   eslint.config.mjs 又漏）。每次加文件都要记得改正则，一定会再漏。
 * - `res/` 是宽前缀放行：它下面既有要发布的存根，也是唯一放过"新增子目录"
 *   的地方。所以新增 `res/` 子目录时**必须**同时加一条 REQUIRED 断言，否则
 *   打错路径的文件会被静默放过。
 * - `res/app-icon.*` 反过来要显式禁止：它是打包素材，进包会让体积从 217 KB
 *   涨到 423 KB，而宽前缀 `res/` 不会报错。
 */

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** 运行时 extensionPath 下必须存在的东西。少任何一个都是打错了路径。 */
export const REQUIRED = [
	'extension/dist/extension.js',
	'extension/res/emulator-manifest.json',
	'extension/res/luals-manifest.json',
	'extension/res/luals/clx.lua',
	'extension/res/clx-std/en/graphics.lua',
	'extension/res/clx-std/zh/graphics.lua',
	'extension/res/clx-lua/en/globals.lua',
	'extension/readme.md',
	'extension/syntaxes/.tmLanguage.json'
];

/**
 * extension/ 下允许出现的路径。文件和目录都列出来 —— 别用宽前缀，
 * 宽前缀正是当初漏发源码的原因。
 */
export const ALLOWED = new RegExp(
	'^extension/(' +
		[
			'dist/',
			'res/',
			'syntaxes/',
			'snippets/',
			'language-configuration\\.json$',
			'readme\\.md$',
			'readme_zh\\.md$',
			'README_zh\\.md$',
			'changelog\\.md$',
			'CHANGELOG\\.md$',
			'LICENSE\\.txt$',
			'package\\.json$'
		].join('|') +
		')'
);

/**
 * 只在仓库里用、绝不能分发的打包素材。
 *
 * 单独一份清单而不是靠 `ALLOWED` 挡：`res/` 是宽前缀，挡不住下面的文件。
 * 新增同类素材时加到这里。
 */
export const FORBIDDEN = [/^extension\/res\/app-icon\.(ico|icns)$/];

/**
 * 读 vsix 的条目列表。
 *
 * 用 `unzip -Z1`（zipinfo 的简单格式），每行一个裸文件名。不要用 `unzip -l`
 * 再按空白切列：它的日期列在英文和本地化环境里格式不同（`11-30-2026` vs
 * `11/30/2026`），按列数取会整体错位，表现为"所有 required 都不在包里"。
 */
export function listEntries(vsix) {
	const output = execFileSync('unzip', ['-Z1', vsix], { encoding: 'utf8' });
	return output.split('\n').filter(entry => entry.length > 0);
}

/**
 * 对一份条目列表做全部断言，返回问题列表（空表示通过）。
 *
 * 纯函数，好测：不需要真的打一个 vsix 就能覆盖每条分支。
 */
export function checkEntries(entries) {
	const findings = [];
	const present = new Set(entries);

	for (const required of REQUIRED) {
		if (!present.has(required)) {
			findings.push({
				kind: 'missing',
				path: required,
				message: `${required} is not in the package`
			});
		}
	}

	for (const entry of entries) {
		if (!entry.startsWith('extension/')) {
			continue;
		}
		if (!ALLOWED.test(entry)) {
			findings.push({
				kind: 'unexpected',
				path: entry,
				message: `${entry} is not in the allowlist`
			});
		}
	}

	for (const entry of entries) {
		if (FORBIDDEN.some(pattern => pattern.test(entry))) {
			findings.push({
				kind: 'forbidden',
				path: entry,
				message: `${entry} is a build-only asset and must be excluded in .vscodeignore`
			});
		}
	}

	return findings;
}

function main() {
	const vsix = process.argv[2];
	if (!vsix) {
		console.error('usage: node scripts/check-vsix-contents.mjs <path-to.vsix>');
		process.exit(2);
	}
	if (!fs.existsSync(vsix)) {
		console.error(`check-vsix-contents: no such file: ${vsix}`);
		process.exit(2);
	}

	const findings = checkEntries(listEntries(vsix));
	if (findings.length === 0) {
		console.log(`Package contents are correct (${REQUIRED.length} required entries, allowlist).`);
		return;
	}

	for (const finding of findings) {
		// 每种类型单独一个 GitHub 注解标题，失败点直接落在文件上
		const title =
			finding.kind === 'missing'
				? 'Missing from vsix'
				: finding.kind === 'forbidden'
					? 'Build-only file in vsix'
					: 'Unexpected file in vsix';
		console.log(`::error title=${title}::${finding.message}`);
	}
	console.error(`check-vsix-contents: ${findings.length} problem(s)`);
	process.exit(1);
}

// 只有直接被 node 调用时才跑 main；测试 import 这个文件时不该触发。
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	main();
}

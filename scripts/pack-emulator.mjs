#!/usr/bin/env node
/**
 * 把一份模拟器目录打成可上传的 tar.gz，并输出清单条目。
 *
 * 用法（macOS —— 注意 --dir 是**包含** .app 的目录，不是 .app 本身）：
 *   node scripts/pack-emulator.mjs \
 *     --product ColoPlay --platform darwin --dir /tmp/mac \
 *     --exe coloXtool.app/Contents/MacOS/coloXtool \
 *     --library coloXtool.app/Contents/Frameworks --date 2026-11-19
 *
 * 用法（Windows）：
 *   node scripts/pack-emulator.mjs \
 *     --product ColoPlay --platform win32 --dir /tmp/win/coloXtool_win32 \
 *     --exe coloXtool.exe --date 2026-11-27
 *
 * 输出：
 *   .artifacts/<asset>          待上传的归档
 *   .artifacts/<asset>.json     清单条目（sha256、size 等）
 *
 * 归档里会先**补上应用图标**（见 scripts/embed-icon.mjs）：官方两平台的包都没有
 * 图标，而且 macOS 那个如果 `.app` 层级被压平，Dock 上就是一个蓝色文件夹。
 * 两个平台都不需要重新编译 coloXtool。跳过用 `--icon none`。
 *
 * **`--date` 是上游构建的日期，不是打包日期。** 归档名由
 * `<product>-<platform>-<date>[-<suffix>].tar.gz` 组成，而清单里资产的 sha256 是
 * 发布后不可变的：拿不同内容覆盖同名 asset 会让**已经发出去的旧版扩展**下载后
 * 校验失败。所以重新打包同一份上游构建时必须给 `--suffix`（例如 `--suffix icon`），
 * 得到一个新名字；上游出了新构建就换 `--date`，不需要 suffix。
 *
 * 仓库内部没有模拟器的语义化版本，包的身份 = 上游日期 + 内容 sha256。
 * 见 docs/adr/0001-emulator-bundles-outside-vsix.md。
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, today, sha256, listEntries, createArchive } from './pack-common.mjs';
import { appBundleName, assertSameApp, prepareBundleWithIcon } from './embed-icon.mjs';

const PRODUCTS = ['ColoPlay', 'Nature'];

function slug(product) {
	return product.toLowerCase();
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	const product = args.product;
	const platform = args.platform || 'darwin';
	const sourceDir = args.dir;
	const executable = args.exe;
	const libraryPath = args.library;
	const date = args.date || today();
	const suffix = args.suffix;

	// `--icon none` 跳过嵌入；省略则用该平台的默认素材；也可以给自定义路径。
	const icon = args.icon === 'none' ? null : args.icon;

	if (!PRODUCTS.includes(product)) {
		throw new Error(`--product must be one of ${PRODUCTS.join(', ')}`);
	}
	if (suffix && !/^[a-z0-9][a-z0-9-]*$/.test(suffix)) {
		throw new Error('--suffix must be lowercase letters, digits and dashes.');
	}
	if (!sourceDir || !fs.existsSync(sourceDir)) {
		throw new Error(`--dir does not exist: ${sourceDir}`);
	}
	if (!executable) {
		throw new Error('--exe is required (path to the executable inside --dir)');
	}
	if (platform === 'darwin') {
		// 必须在拷贝之前就失败：这里一旦压平，Dock 上就是蓝色文件夹，
		// 而不是"图标有点糊"这种能凑合的缺陷。
		if (libraryPath) {
			assertSameApp(executable, libraryPath);
		} else {
			appBundleName(executable);
		}
	}

	// 图标嵌入会改写二进制、重签名，所以在一份临时拷贝上做，不动 --dir（用户
	// 可能还要拿它打包另一个平台，或者留着对照）。
	let root = path.resolve(sourceDir);
	let cleanup = () => {};
	if (icon !== null) {
		const prepared = prepareBundleWithIcon({
			platform,
			sourceDir: root,
			executable,
			iconPath: icon,
			displayName: product,
			log: message => console.error(message)
		});
		root = prepared.root;
		cleanup = prepared.cleanup;
	}

	try {
		pack({ product, platform, root, executable, libraryPath, date, suffix });
	} finally {
		cleanup();
	}
}

function pack({ product, platform, root, executable, libraryPath, date, suffix }) {
	const executableAbsolute = path.join(root, executable);
	if (!fs.existsSync(executableAbsolute)) {
		throw new Error(`The declared executable does not exist: ${executableAbsolute}`);
	}
	if (!fs.statSync(executableAbsolute).isFile()) {
		throw new Error(`The declared executable is not a file: ${executable}`);
	}

	const entries = listEntries(root);
	const missingExecutable = !entries.some(e => e.kind === 'file' && e.relative === executable);
	if (missingExecutable) {
		throw new Error(`The declared executable is not part of the archive: ${executable}`);
	}

	const artifactDir = path.resolve('.artifacts');
	fs.mkdirSync(artifactDir, { recursive: true });

	const asset = `${slug(product)}-${platform}-${date}${suffix ? `-${suffix}` : ''}.tar.gz`;
	const destination = path.join(artifactDir, asset);
	fs.rmSync(destination, { force: true });

	createArchive(root, destination, entries);

	const bundle = {
		product,
		platform,
		date,
		asset,
		size: fs.statSync(destination).size,
		sha256: sha256(destination),
		executable,
		...(libraryPath ? { libraryPath } : {})
	};

	const manifestEntry = path.join(artifactDir, `${asset}.json`);
	fs.writeFileSync(manifestEntry, JSON.stringify(bundle, null, 2) + '\n');

	console.error('');
	console.error(`Archive:  ${destination}`);
	console.error(`Entry:    ${manifestEntry}`);
	console.error(`Size:     ${(bundle.size / (1024 * 1024)).toFixed(2)} MB`);
	console.error(`SHA-256:  ${bundle.sha256}`);
	console.error(`Files:    ${entries.filter(e => e.kind === 'file').length}`);
}

main();

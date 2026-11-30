#!/usr/bin/env node
/**
 * 给官方发布的模拟器补图标 —— 不重新编译 coloXtool。
 *
 * 两个平台的成因不同，修法也不同。
 *
 * **macOS**
 * 官方 zip 里的 `coloXtool.app` 只有 `Info.plist` / `MacOS/` / `Resources/codetest.clx`，
 * `Info.plist` 里既没有 `CFBundleIconFile`，`Resources` 下也没有 `.icns`，所以它本身
 * 就显示系统空白图标。我们此前的归档还把 `.app` 这一层压平了（打包时 `--dir` 直接
 * 指向 `.app` 内部），目录名不以 `.app` 结尾 —— LaunchServices 按普通文件夹处理，
 * Dock 上就是一个蓝色文件夹。
 *
 * 修法：归档保留 `<名字>.app/Contents/...` 布局 + 放进 `.icns` + `Info.plist` 加键 +
 * 重签。`Info.plist` 是被签名封印的（CodeDirectory 单独存它的哈希），改了不重签会
 * 得到 `invalid Info.plist (plist or signature have been modified)`：进程能起来，但
 * 什么都不做（实测连 `.rom` 都不生成）。所以重签是必做步骤，不是可选项。
 *
 * **Windows**
 * `coloXtool.exe` 的 `.rsrc` 段里只有 `RT_MANIFEST`，一个图标资源都没有。窗口图标
 * 是 SDL2 2.28.3 的 `SDL_RegisterApp` 在运行时决定的
 * （`src/video/windows/SDL_windowsevents.c`）：
 *
 *     ExtractIconEx(exePath, 0, &hIcon, &hIconSm, 1);   // "exe 里的第一个图标组"
 *
 * 也就是说只要往 exe 里补一个 `RT_GROUP_ICON` #1 就够了，一行 C 代码都不用改。
 * 顺带确认过：exe 没有证书目录（未签名），PE checksum 是 0，所以改完不用重签、
 * 也不用重算校验和。
 *
 * **为什么用 resedit 而不是 rcedit**：后者是 Windows 原生 exe，在 macOS/Linux 上
 * 要先装 Wine。resedit 是纯 JS（MIT），两边都能跑。打包模拟器是开发者在
 * Windows/macOS 上手工做的，Linux CI 不参与，没必要为此引入 Wine。
 *
 * 两者都在改二进制，所以每次改完都**立刻重新解析并断言**结构，失败就抛错 ——
 * 宁可打包步骤报错，也不要发出一个起不来的模拟器。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ResEdit from 'resedit';

/** 默认图标素材。pack-emulator 按平台自动取这两个。 */
export const DEFAULT_ICON = {
	darwin: path.join('res', 'app-icon.icns'),
	win32: path.join('res', 'app-icon.ico')
};

/** mac 上可执行文件必须在 .app 里：<名字>.app/Contents/MacOS/<可执行文件>。 */
const APP_EXECUTABLE = /^([^/]+\.app)\/Contents\/MacOS\/[^/]+$/;

/** `.app` 根目录名 —— 任何位于 bundle 内的相对路径都以它开头。 */
const APP_PREFIX = /^([^/]+\.app)(?:\/|$)/;

/** Windows 图标组的资源 ID 和语言。SDL 取"第一个"图标组，ID 本身无所谓。 */
const ICON_GROUP_ID = 1;
const ICON_GROUP_LANG = 1033;

/**
 * 从清单里的 executable 取出 `.app` 目录名。
 *
 * 这个结构就是 Dock 图标的前提：目录名不以 `.app` 结尾，LaunchServices 会把
 * 整个目录当成普通文件夹，Dock 上显示一片蓝色。
 */
export function appBundleName(executable) {
	const normalized = executable.split(path.sep).join('/');
	const match = APP_EXECUTABLE.exec(normalized);
	if (!match) {
		throw new Error(
			`The macOS executable must live inside an .app bundle, got "${executable}". ` +
				'Pass --dir as the directory that CONTAINS the .app, so the archive keeps ' +
				'<name>.app/Contents/... instead of flattening it.'
		);
	}
	return match[1];
}

/**
 * 断言 `--library` 和 `--exe` 在同一个 `.app` 里。
 *
 * 可执行文件用 `@executable_path/../Frameworks` 找 SDL2，两者分家的包能打出来、
 * 但运行时起不来，所以在这里挡掉。
 */
export function assertSameApp(executable, libraryPath) {
	const app = appBundleName(executable);
	const match = APP_PREFIX.exec(libraryPath.split(path.sep).join('/'));
	if (!match || match[1] !== app) {
		throw new Error(
			`The library path must point inside the same bundle (${app}), got "${libraryPath}".`
		);
	}
	return app;
}

/**
 * 把 sourceDir 复制到临时目录并按平台嵌入图标。
 *
 * 不动调用方的目录：嵌入会改写二进制、重签名，必须在一份拷贝上做。
 * 返回的 root 就是要打包的根目录，cleanup() 由调用方在打包结束后执行。
 *
 * `displayName` 是 Dock / 任务栏上显示的名字，用清单里的 product（如 ColoPlay），
 * 不是 `coloXtool` 这个上游代号。
 */
export function prepareBundleWithIcon({ platform, sourceDir, executable, iconPath, displayName, log }) {
	const icon = iconPath || DEFAULT_ICON[platform];
	if (!icon) {
		throw new Error(`No default icon is known for platform "${platform}"; pass --icon.`);
	}
	if (!fs.existsSync(icon)) {
		throw new Error(`The icon file does not exist: ${icon}`);
	}

	const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'clx-emu-icon-'));
	const root = path.join(staging, 'bundle');
	const cleanup = () => fs.rmSync(staging, { recursive: true, force: true });

	try {
		fs.cpSync(sourceDir, root, { recursive: true });
		if (platform === 'win32') {
			embedWindowsIcon(path.join(root, executable), icon, log);
		} else if (platform === 'darwin') {
			embedMacIcon(root, executable, icon, displayName, log);
		} else {
			throw new Error(`Icon embedding is not implemented for platform "${platform}".`);
		}
	} catch (e) {
		cleanup();
		throw e;
	}

	return { root, cleanup };
}

/* ------------------------------------------------------------------ *
 * Windows
 * ------------------------------------------------------------------ */

/**
 * 往 exe 里写入 `RT_GROUP_ICON` #1 及它引用的全部 `RT_ICON`。
 *
 * 纯函数：输入源 exe 和 .ico 的字节，输出新字节 + 是否真的写入了。
 * 写入后重新解析并断言，任何一项不符就抛错。
 *
 * 源 exe **已经有图标组**时原样返回：那说明上游自己补上了，不该覆盖它的品牌
 * 素材。这条分支让"官方某天带图标了"变成一次安静的跳过，而不是打包失败。
 */
export function injectWindowsIcon(exeBytes, icoBytes) {
	// 解析一次先做结构检查：如果 .rsrc 之后还有 .reloc 以外的段，这个库会直接
	// 抛错（它没法安全地重算虚拟地址）。在写任何东西之前失败，错误信息更清楚。
	const probe = ResEdit.NtExecutable.from(exeBytes);
	const probeResources = ResEdit.NtExecutableResource.from(probe);
	if (ResEdit.Resource.IconGroupEntry.fromEntries(probeResources.entries).length > 0) {
		return { bytes: Buffer.from(exeBytes), injected: false };
	}
	const before = sectionSnapshot(probe);

	const target = ResEdit.NtExecutable.from(exeBytes);
	const resources = ResEdit.NtExecutableResource.from(target);
	const ico = ResEdit.Data.IconFile.from(icoBytes);
	if (ico.icons.length === 0) {
		throw new Error('The icon file contains no images.');
	}

	ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
		resources.entries,
		ICON_GROUP_ID,
		ICON_GROUP_LANG,
		ico.icons.map(item => item.data)
	);
	resources.outputResource(target);
	const out = Buffer.from(target.generate());

	verifyWindowsIcon(out, before, ico.icons.length);
	return { bytes: out, injected: true };
}

/**
 * 重新解析产物并断言：
 *  - 出现了唯一的图标组 #1，图标数量与源 .ico 一致
 *  - 除 `.rsrc` 之外每个段的字节与源 exe 完全相同（说明代码没被动过）
 *  - 入口点没变
 *
 * 第三条是真正的护栏：resedit 在读入/写出时会重建段表，.rsrc 变大后它把
 * `.reloc` 整体后移并重写 DataDirectory 和 SizeOfImage。这些都对，但"对"是我
 * 们在 mac 上验证过的结论，不是这个库的承诺，所以在每次打包时重新验一遍。
 */
function verifyWindowsIcon(out, beforeSections, iconCount) {
	const exe = ResEdit.NtExecutable.from(out);
	const resources = ResEdit.NtExecutableResource.from(exe);

	const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
	if (groups.length !== 1) {
		throw new Error(`Expected exactly one icon group after injection, got ${groups.length}.`);
	}
	if (groups[0].icons.length !== iconCount) {
		throw new Error(
			`Expected ${iconCount} icons in the group, got ${groups[0].icons.length}.`
		);
	}

	const after = sectionSnapshot(exe);
	if (beforeSections.entryPoint !== after.entryPoint) {
		throw new Error(
			`The entry point moved while embedding the icon ` +
				`(${beforeSections.entryPoint} -> ${after.entryPoint}); refusing to ship it.`
		);
	}
	for (const [name, bytes] of beforeSections.sections) {
		if (name === '.rsrc') {
			continue;
		}
		const now = after.sections.get(name);
		if (!now || !now.equals(bytes)) {
			throw new Error(`Section ${name} changed while embedding the icon; refusing to ship it.`);
		}
	}
}

/** 按段名记录字节，带入口点，用于改前改后比对。 */
function sectionSnapshot(exe) {
	const sections = new Map();
	for (const section of exe.getAllSections()) {
		const name = section.info.name.replace(/\0+$/, '');
		sections.set(name, Buffer.from(section.data ?? new ArrayBuffer(0)));
	}
	// 入口点是"代码没被动过"的最直接证据，所以和段字节一起记。
	const entryPoint = exe.newHeader.optionalHeader.addressOfEntryPoint;
	return { sections, entryPoint };
}

function embedWindowsIcon(exeFile, iconPath, log) {
	const before = fs.statSync(exeFile).size;
	const source = fs.readFileSync(exeFile);
	const { bytes, injected } = injectWindowsIcon(source, fs.readFileSync(iconPath));
	if (!injected) {
		log?.(`${path.basename(exeFile)} already carries an icon group; left it untouched.`);
		return;
	}
	fs.writeFileSync(exeFile, bytes);
	log?.(`Embedded the app icon into ${path.basename(exeFile)} (${before} -> ${bytes.length} bytes).`);
}

/* ------------------------------------------------------------------ *
 * macOS
 * ------------------------------------------------------------------ */

/**
 * 往 .app 里放图标、改 Info.plist、重签。
 *
 * 只做三件必要的事，其它键一律不碰：`CFBundleIdentifier` / `CFBundleDisplayName`
 * 只在缺失时补，免得以后上游自己加了键被我们覆盖。
 */
function embedMacIcon(root, executable, iconPath, displayName, log) {
	if (process.platform !== 'darwin') {
		throw new Error(
			'Packing the macOS emulator bundle needs `plutil` and `codesign`, so it has to run on macOS.'
		);
	}

	const appName = appBundleName(executable);
	const app = path.join(root, appName);
	const contents = path.join(app, 'Contents');
	if (!fs.existsSync(contents)) {
		throw new Error(`The bundle is incomplete: ${contents} is missing.`);
	}

	// 1. 图标文件。文件名必须和 Info.plist 里的 CFBundleIconFile 对得上（不带扩展名）。
	const iconTarget = path.join(contents, 'Resources', 'AppIcon.icns');
	fs.mkdirSync(path.dirname(iconTarget), { recursive: true });
	fs.copyFileSync(iconPath, iconTarget);

	// 2. Info.plist
	const plistFile = path.join(contents, 'Info.plist');
	const plist = readPlist(plistFile);
	const name = displayName || plist.CFBundleDisplayName || appName.replace(/\.app$/, '');
	plist.CFBundleIconFile = 'AppIcon';
	plist.CFBundleDisplayName = name;
	if (!plist.CFBundleIdentifier) {
		// 没有 bundle id 时 LaunchServices 只能按路径识别，图标缓存会更容易串。
		plist.CFBundleIdentifier = `com.lifesmart.${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
	}
	writePlist(plistFile, plist);
	log?.(`Wrote ${path.relative(root, plistFile)} (${name}, icon AppIcon.icns).`);

	// 3. 重签。改了 Info.plist 之后旧签名必然失效，不重签进程能起但什么都不做。
	const sign = run('codesign', ['--force', '--sign', '-', app]);
	if (sign.status !== 0) {
		throw new Error(`codesign failed: ${sign.stderr.trim() || sign.stdout.trim()}`);
	}
	const verify = run('codesign', ['--verify', '--verbose=2', app]);
	if (verify.status !== 0) {
		throw new Error(
			`The re-signed bundle does not verify: ${verify.stderr.trim() || verify.stdout.trim()}`
		);
	}
	log?.(`Re-signed ${appName} (ad-hoc) and verified it.`);
}

/** plutil 把 plist 转成 JSON 再读：XML 和 binary 两种格式都能吃。 */
function readPlist(file) {
	const result = run('plutil', ['-convert', 'json', '-o', '-', file]);
	if (result.status !== 0) {
		throw new Error(`plutil could not read ${file}: ${result.stderr.trim()}`);
	}
	return JSON.parse(result.stdout);
}

/** 写回 XML 格式（和官方包的格式一致，可读、可 diff）。 */
function writePlist(file, value) {
	const temp = `${file}.tmp.json`;
	fs.writeFileSync(temp, JSON.stringify(value, null, 2));
	const result = run('plutil', ['-convert', 'xml1', '-o', file, temp]);
	fs.rmSync(temp, { force: true });
	if (result.status !== 0) {
		throw new Error(`plutil could not write ${file}: ${result.stderr.trim()}`);
	}
}

function run(command, args) {
	return spawnSync(command, args, { encoding: 'utf8' });
}

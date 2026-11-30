/**
 * 打包脚本共用的小工具。
 *
 * 模拟器（pack-emulator.mjs）和语言服务器（pack-luals.mjs）都要做同样三件事：
 * 递归列出目录、用系统 tar 打成 ustar、算 sha256。放在这里避免两份拷贝，
 * 也保证两个归档的格式一致 —— 解压端只有一套（src/artifact/bundle.ts）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

/** 打包时跳过 macOS 的目录元数据 */
export const IGNORED_NAMES = new Set(['.DS_Store']);

export function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 2) {
		const key = argv[i];
		if (!key?.startsWith('--')) {
			throw new Error(`Unexpected argument: ${key}`);
		}
		args[key.slice(2)] = argv[i + 1];
	}
	return args;
}

export function today() {
	const now = new Date();
	const pad = n => String(n).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function sha256(file) {
	const hash = crypto.createHash('sha256');
	const descriptor = fs.openSync(file, 'r');
	const buffer = Buffer.allocUnsafe(1024 * 1024);
	try {
		let read;
		while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
			hash.update(buffer.subarray(0, read));
		}
	} finally {
		fs.closeSync(descriptor);
	}
	return hash.digest('hex');
}

/**
 * 逐项列出目录内容。
 *
 * 拒绝 symlink 和非普通文件：归档里只有普通文件和目录，解压端才能保持简单
 * （见 src/artifact/bundle.ts 的 extract）。两个上游包都已确认不含 symlink。
 *
 * @param {string} root
 * @param {(relative: string) => boolean} [skip] 返回 true 表示跳过该条目（及其子树）
 */
export function listEntries(root, skip) {
	const entries = [];
	const walk = relative => {
		const absolute = path.join(root, relative);
		const stat = fs.lstatSync(absolute);
		if (stat.isSymbolicLink()) {
			throw new Error(`Refusing to package a symlink: ${relative}`);
		}
		if (stat.isDirectory()) {
			entries.push({ relative, kind: 'directory' });
			for (const child of fs.readdirSync(absolute).sort()) {
				if (IGNORED_NAMES.has(child)) {
					continue;
				}
				const childRelative = path.join(relative, child);
				if (skip?.(childRelative)) {
					continue;
				}
				walk(childRelative);
			}
			return;
		}
		if (!stat.isFile()) {
			throw new Error(`Refusing to package a non-regular file: ${relative}`);
		}
		entries.push({ relative, kind: 'file', mode: stat.mode & 0o777, size: stat.size });
	};
	for (const child of fs.readdirSync(root).sort()) {
		if (IGNORED_NAMES.has(child)) {
			continue;
		}
		if (skip?.(child)) {
			continue;
		}
		walk(child);
	}
	return entries;
}

/**
 * 归档里所有条目统一使用的时间戳（1980-01-01Z）。
 * 取 1980 是因为它是经典归档格式能表示的最早时刻，不会在解压时被某些工具抱怨。
 */
const NORMALIZED_MTIME = 315532800;

/**
 * 用系统 tar 打包。
 * --format ustar 让输出能被 src/artifact/bundle.ts 的解压逻辑稳定读取；
 * 不加这个标记时 BSD tar 会写出解压端不认识的扩展条目。
 *
 * **输出必须可复现**：清单里的 sha256 是资产的身份（也是 `versionKey` 的
 * 一部分），同一份输入两次打包得到不同 sha 的话，就没人能确认"重新打包"之后
 * 的内容和之前一致。有两处会让字节漂移，都要压掉：
 *
 *   1. gzip 头里的 4 字节 mtime —— 用 `gzip -n`。
 *   2. ustar 头里的 mtime / uid / gid / uname / gname —— 打包前统一改写。
 *      这些字段取决于文件是什么时候被拷出来的，与内容无关。
 *
 * 不改源文件的 mtime：那会动到用户解压出来的目录。轴心放在 tar 的字节上。
 */
export function createArchive(sourceDir, destination, entries) {
	const fileList = entries.filter(e => e.kind === 'file').map(e => e.relative);
	const tarPath = `${destination}.tar`;
	const gzPath = `${tarPath}.gz`;
	try {
		// 子进程的输出走 stderr：这个模块被 pack-*.mjs 调用，那些脚本的 stdout
		// 可能被调用方当接口用。tar/gzip 平时不打印东西，但真出错时它们的
		// 提示不该混进任何会被 `$(...)` 捕获的流。
		const result = spawnSync('tar', ['-cf', tarPath, '--format=ustar', ...fileList], {
			cwd: sourceDir,
			stdio: ['ignore', process.stderr, process.stderr]
		});
		if (result.error) {
			throw result.error;
		}
		if (result.status !== 0) {
			throw new Error(`tar exited with status ${result.status}`);
		}

		normalizeTarHeaders(tarPath);

		// -n: 不写文件名和时间戳（gzip 的 `--no-name`），只由内容决定输出。
		const gzip = spawnSync('gzip', ['-9', '-n', '-f', tarPath], {
			stdio: ['ignore', process.stderr, process.stderr]
		});
		if (gzip.error) {
			throw gzip.error;
		}
		if (gzip.status !== 0) {
			throw new Error(`gzip exited with status ${gzip.status}`);
		}
		fs.renameSync(gzPath, destination);
	} finally {
		fs.rmSync(tarPath, { force: true });
		fs.rmSync(gzPath, { force: true });
	}
}

/**
 * 把每个 ustar 头里的易变字段写成固定值，并重算校验和。
 *
 * 只处理我们已经**自己写出来**的 ustar 归档（`--format=ustar` 保证没有 pax
 * 扩展头），所以可以按固定的 512 字节块遍历；遇到全零块就是结尾。
 */
function normalizeTarHeaders(tarPath) {
	const buffer = fs.readFileSync(tarPath);
	let offset = 0;
	while (offset + 512 <= buffer.length) {
		if (isZeroBlock(buffer, offset)) {
			break;
		}
		// mtime / uid / gid：八进制数字段
		writeOctal(buffer, offset + 136, 12, NORMALIZED_MTIME);
		writeOctal(buffer, offset + 108, 8, 0);
		writeOctal(buffer, offset + 116, 8, 0);
		// uname / gname：定长字符串，清空（不泄露用户名）
		buffer.fill(0, offset + 265, offset + 265 + 32);
		buffer.fill(0, offset + 297, offset + 297 + 32);
		rewriteChecksum(buffer, offset);

		// 数据区长度决定下一个头的位置
		const size = parseInt(readOctal(buffer, offset + 124, 12), 8) || 0;
		offset += 512 + Math.ceil(size / 512) * 512;
	}
	fs.writeFileSync(tarPath, buffer);
}

function isZeroBlock(buffer, offset) {
	for (let i = 0; i < 512; i++) {
		if (buffer[offset + i] !== 0) {
			return false;
		}
	}
	return true;
}

function readOctal(buffer, offset, length) {
	const text = buffer.toString('latin1', offset, offset + length).replace(/\0.*$/, '').trim();
	return text.length > 0 ? text : '0';
}

/** 写 `<value in octal>`，右对齐，末尾 NUL —— ustar 的数字字段约定。 */
function writeOctal(buffer, offset, length, value) {
	const text = value.toString(8).padStart(length - 1, '0');
	buffer.write(text, offset, length - 1, 'latin1');
	buffer[offset + length - 1] = 0;
}

/** ustar 校验和 = 头部所有字节之和，计算时把校验和字段本身当成 8 个空格。 */
function rewriteChecksum(buffer, offset) {
	buffer.fill(0x20, offset + 148, offset + 148 + 8);
	let sum = 0;
	for (let i = 0; i < 512; i++) {
		sum += buffer[offset + i];
	}
	// 6 位八进制 + NUL + 空格
	buffer.write(sum.toString(8).padStart(6, '0'), offset + 148, 6, 'latin1');
	buffer[offset + 154] = 0;
	buffer[offset + 155] = 0x20;
}

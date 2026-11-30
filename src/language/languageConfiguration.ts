import { LanguageConfiguration, IndentAction } from 'vscode';

/**
 * CLX 的括号、注释、缩进规则里需要在运行时补的那部分。
 *
 * 其余规则在根目录的 language-configuration.json 里；这里只放 VS Code 的
 * JSON 配置表达不了的正则。导出的是配置对象本身，不是包装类 ——
 * 历史上它是个 11 行的 class，只为持两个字段，没有换来实现上的隔离。
 */
export const clxLanguageConfiguration: LanguageConfiguration = {
	/*
	 * 注释记号。只在这里声明，language-configuration.json 里不再有 comments ——
	 * 两处都能声明，但 JSON 里那一份现在两边不讨好：
	 *
	 * - VS Code 1.102 起，JSON 里 comments.lineComment 的校验 schema 被改成只接受
	 *   对象形式 { comment, noIndent }，写字符串就报 "Incorrect type. Expected
	 *   object"。上游 microsoft/vscode#319349 至今未修，而 VS Code 自带的 36 个语言
	 *   配置里 35 个仍是字符串。
	 * - 对象形式又只从 1.102 的运行时才开始被接受；1.101 及以前会打印
	 *   "expected `comments.lineComment` to be a string" 并把整块注释配置丢掉。
	 *
	 * 本扩展 engines 是 ^1.91.0，所以两种 JSON 写法都会打坏一部分用户。运行时 API
	 * 这条路径不受那套 schema 管，字符串形式从 1.91 到现在的每个版本都正确解析。
	 * 运行时注册的优先级（100）也高于语言配置扩展点（50），不会与 JSON 冲突。
	 */
	comments: {
		lineComment: '--',
		blockComment: ['--[[', '--]]']
	},

	onEnterRules: [
		{
			// 输入 `---` 后回车：下一行自动补 `---`，用于多行注释续行
			action: { indentAction: IndentAction.None, appendText: '---' },
			beforeText: /^---/
		}
	],

	// 单词边界：引号内的整段算一个词，数字（含小数）算一个词，其余按
	// CLX 的符号集切分。这个字符类刻意逐个转义，与 VS Code 文档的示例保持一致 ——
	// 冗余的转义无害，但改错会改变匹配语义。
	wordPattern: /((?<=')[^']+(?='))|((?<=")[^"]+(?="))|(-?\d*\.\d\w*)|([^\`\~\!\@\$\^\&\*\(\)\=\+\[\{\]\}\\\|\;\:\'\"\,\.\<\>\/\s]+)/g
};

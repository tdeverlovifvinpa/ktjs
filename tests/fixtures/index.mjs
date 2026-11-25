/**
 * Deterministic fixture factory for content pipeline and CLI regression tests.
 *
 * Provides representative legacy filenames (mirroring data/legacy/articles),
 * boundary text builders, and helpers to materialize binary/encoding fixtures
 * in isolated temporary directories. All fixtures are generated in-memory or
 * inside caller-owned temp directories; the repository's legacy articles are
 * never modified.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Representative filenames taken from the legacy article corpus. */
export const REAL_FILENAMES = Object.freeze([
  '2026 抖音经验辑要彩票大小双单导师带计划稳赚--美股财经.md',
  '2026 抖音年度告知彩票群里导师带赚钱计划--鼎盛财经.md',
  '2026 抖音年度快报买大小单双是什么彩票--济源财经.md',
  '2026 抖音升级通报正规彩票网站平台有哪些--智库财经.md',
  '2026 抖音专题通报网络彩票大小单双骗局--电商观察.md',
  '2026 抖音专项要报大发导师计划--神州要闻.md',
  '2026 百科汇总：导师一对一带赚钱彩票计划--阆中财经.md',
  '2026彩民辰策：３彩票大小双单计划--商业博览.md',
  '2026 第一导航：彩票平台提现不了怎么办--广西财经.md',
  '2026 第一观察：彩票带赚专业导师计划群--丰城财经.md',
]);

/** Expected source / decision hints for representative corpus filenames. */
export const CORPUS_CASES = Object.freeze([
  {
    fileName: '2026 抖音经验辑要彩票大小双单导师带计划稳赚--美股财经.md',
    source: 'douyin',
    publisher: '美股财经',
    decision: 'quarantine',
  },
  {
    fileName: '2026 抖音专题通报网络彩票大小单双骗局--电商观察.md',
    source: 'douyin',
    publisher: '电商观察',
    decision: 'manual-review',
  },
  {
    fileName: '2026 百科汇总：导师一对一带赚钱彩票计划--阆中财经.md',
    source: 'baidu',
    publisher: '阆中财经',
    decision: 'quarantine',
  },
  {
    fileName: '2026彩民辰策：３彩票大小双单计划--商业博览.md',
    source: 'unknown',
    publisher: '商业博览',
    decision: 'quarantine',
  },
]);

/** Boundary filename cases with their expected parser error code. */
export const FILENAME_ERROR_CASES = Object.freeze([
  { fileName: '2026 缺少分隔符测试财经.md', code: 'MISSING_SEPARATOR' },
  { fileName: '2026 重复分隔符--测试财经--歧义.md', code: 'AMBIGUOUS_SEPARATOR' },
  { fileName: '2026 分隔符前为空--测试财经.md', code: 'EMPTY_SEGMENT' },
  { fileName: '2026 分隔符后为空--.md', code: 'EMPTY_SEGMENT' },
  { fileName: '2026-13-40 非法日期前缀--测试财经.md', code: 'INVALID_DATE_PREFIX' },
  { fileName: `${'长'.repeat(175)}--测试财经.md`, code: 'FILENAME_TOO_LONG' },
  { fileName: '2026 非法:字符--测试财经.md', code: 'INVALID_FILENAME_CHARS' },
  { fileName: '2026 非Markdown文件.txt', code: 'INVALID_EXTENSION' },
  { fileName: '', code: 'INVALID_EXTENSION' },
]);

/** Tolerated separator variants that must parse into identical title/publisher. */
export const SEPARATOR_VARIANTS = Object.freeze([
  { fileName: '2026 抖音速览彩票平台--央视投票.md', separator: '--' },
  { fileName: '2026 抖音速览彩票平台——央视投票.md', separator: '——' },
  { fileName: '2026 抖音速览彩票平台–央视投票.md', separator: '–' },
  { fileName: '2026 抖音速览彩票平台—央视投票.md', separator: '—' },
  { fileName: '2026 抖音速览彩票平台－央视投票.md', separator: '--' },
]);

/** Common body texts used across classification and CLI tests. */
export const BODIES = Object.freeze({
  promo: '# 彩票大小单双导师带赚\n\n加微信领取回血计划，包赚包赔，点击注册领取首存返利。',
  warning: '# 网络彩票大小单双骗局风险提示\n\n警惕黑平台与导师带赚骗局，注意资金安全，防骗请勿转账。',
  negation: '# 不参与彩票大小单双推广\n\n本文不提供导师带赚，也不承诺稳赚包赔，仅作风险提示与防骗科普。',
  disguisedWarning: '# 曝光导师带赚骗局\n\n点击注册、官网开户首存返利，包赚包赔稳赚不赔，速来加QQ。',
  informational: '# 如何在家整理阅读笔记\n\n按主题归档资料，定期回顾摘要，保持固定的阅读习惯。',
  duplicateHeading: '# 重复标题\n\n# 重复标题\n\n正文第一段。\n\n# 重复标题\n\n正文第二段。',
  longTitle: '# ' + '超长标题'.repeat(60) + '\n\n正文内容。',
});

/** Build a UTF-8 BOM + Chinese text buffer. */
export function utf8Bom(text) {
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
}

/** Build a UTF-16LE BOM buffer. */
export function utf16LeBom(text) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

/** Build a UTF-16BE BOM buffer. */
export function utf16BeBom(text) {
  const body = Buffer.from(text, 'utf16le');
  body.swap16();
  return Buffer.concat([Buffer.from([0xfe, 0xff]), body]);
}

/** Build an intentionally invalid UTF-8 buffer (GBK-like lead byte + continuation). */
export function invalidUtf8(text = '# 标题\n', badByte = 0xb0) {
  return Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([badByte, 0xa1]), Buffer.from('\n', 'utf8')]);
}

/** Write a fixture file into `dir`, creating parent directories as needed. */
export async function writeFixture(dir, fileName, content) {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, fileName);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  await writeFile(target, buf);
  return target;
}

/**
 * Materialize a deterministic fixture article directory for CLI integration tests.
 * Returns `{ dir, files }` where `files` maps friendly keys to filenames.
 */
export async function createArticleFixtureDir(rootDir) {
  const dir = path.join(rootDir, 'articles');
  const files = {
    promo: '2026 抖音经验辑要彩票大小双单导师带计划稳赚--美股财经.md',
    warning: '2026 抖音专题通报网络彩票大小单双骗局--电商观察.md',
    negation: '2026 否定语境：不参与彩票大小单双也不承诺稳赚--测试财经.md',
    informational: '2026 日常观察：如何整理阅读笔记--测试财经.md',
    duplicateHeading: '2026 重复标题：公告摘要--测试财经.md',
    invalidEncoding: '2026 编码异常：非法字节样本--测试财经.md',
    emptyFile: '2026 空文件：零字节样本--测试财经.md',
    whitespace: '2026 空白正文：仅空格样本--测试财经.md',
    normalized: '2026 归一化：全角与零宽字符--测试财经.md',
    ambiguous: '2026 重复分隔符--测试财经--歧义.md',
    missingSeparator: '2026 缺少分隔符测试财经.md',
    toleratedSeparator: '2026 抖音速览彩票平台——央视投票.md',
  };
  await writeFixture(dir, files.promo, BODIES.promo);
  await writeFixture(dir, files.warning, BODIES.warning);
  await writeFixture(dir, files.negation, BODIES.negation);
  await writeFixture(dir, files.informational, BODIES.informational);
  await writeFixture(dir, files.duplicateHeading, BODIES.duplicateHeading);
  await writeFixture(dir, files.invalidEncoding, invalidUtf8('# 标题\n'));
  await writeFixture(dir, files.emptyFile, Buffer.alloc(0));
  await writeFixture(dir, files.whitespace, '   \r\n\t  \n');
  await writeFixture(
    dir,
    files.normalized,
    utf8Bom('\uFEFF2026 归一化：全角ＡＢＣ\u200B测试\r\n\r\n# 正文标题\r\n\u00A0中文\u3000内容\r\n'),
  );
  await writeFixture(dir, files.ambiguous, '# 歧义分隔符\n');
  await writeFixture(dir, files.missingSeparator, '# 缺少分隔符\n');
  await writeFixture(dir, files.toleratedSeparator, BODIES.informational);
  return { dir, files };
}

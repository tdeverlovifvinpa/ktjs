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

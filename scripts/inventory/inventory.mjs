#!/usr/bin/env node
/**
 * Read-only inventory scanner for legacy root Markdown files.
 *
 * Produces data/inventory.json containing path, byte size, detected encoding,
 * SHA-256 hash, title, and line count for every root-level .md file.
 * Never mutates source files; migration is handled separately by migrate.mjs.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const INVENTORY_PATH = path.join(ROOT, 'data', 'inventory.json');
export const LEGACY_DIR = path.join(ROOT, 'data', 'legacy', 'articles');

/** Encoding signatures checked in priority order. */
const ENCODING_SIGNATURES = [
  { encoding: 'utf-8-bom', bytes: [0xef, 0xbb, 0xbf] },
  { encoding: 'utf-16le-bom', bytes: [0xff, 0xfe] },
  { encoding: 'utf-16be-bom', bytes: [0xfe, 0xff] },
  { encoding: 'utf-32le-bom', bytes: [0xff, 0xfe, 0x00, 0x00] },
  { encoding: 'utf-32be-bom', bytes: [0x00, 0x00, 0xfe, 0xff] },
];

/**
 * Detect text encoding from BOM and strict UTF-8 validity.
 * @param {Buffer} buf
 * @returns {'utf-8-bom'|'utf-16le-bom'|'utf-16be-bom'|'utf-32le-bom'|'utf-32be-bom'|'utf-8'|'unknown'}
 */
export function detectEncoding(buf) {
  for (const sig of ENCODING_SIGNATURES) {
    if (buf.length >= sig.bytes.length && sig.bytes.every((b, i) => buf[i] === b)) {
      // UTF-32LE BOM starts with UTF-16LE BOM; disambiguate by following NULs.
      if (sig.encoding === 'utf-16le-bom') {
        if (buf.length >= 4 && buf[2] === 0 && buf[3] === 0) return 'utf-32le-bom';
        // UTF-16 payloads must have even byte length and no unpaired surrogates.
        const body = buf.subarray(2);
        if (body.length % 2 !== 0) return 'unknown';
        try {
          new TextDecoder('utf-16le', { fatal: true }).decode(body);
          return 'utf-16le-bom';
        } catch {
          return 'unknown';
        }
      }
      return sig.encoding;
    }
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (decoded.includes('\uFFFD')) return 'unknown';
    return 'utf-8';
  } catch {
    return 'unknown';
  }
}

/** Decode buffer according to detected encoding. */
export function decodeBuffer(buf, encoding) {
  switch (encoding) {
    case 'utf-8':
    case 'utf-8-bom':
      return buf.toString('utf8').replace(/^\uFEFF/, '');
    case 'utf-16le-bom':
      return buf.toString('utf16le').replace(/^\uFEFF/, '');
    case 'utf-16be-bom': {
      const swapped = Buffer.from(buf.subarray(2));
      swapped.swap16();
      return swapped.toString('utf16le').replace(/^\uFEFF/, '');
    }
    default:
      return buf.toString('utf8').replace(/^\uFEFF/, '');
  }
}

/**
 * Extract a human-readable title from Markdown text.
 * Prefers the first ATX heading; falls back to filename stem.
 */
export function extractTitle(text, fileName) {
  const heading = text.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m);
  if (heading && heading[1].trim()) {
    return heading[1].replace(/[*_`~[\]()]/g, '').trim();
  }
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() && !/^!?\[[^\]]*\]\([^)]*\)\s*$/.test(l.trim()));
  if (firstLine) {
    const cleaned = firstLine.replace(/!?\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, '').replace(/[*_`~[\]()]/g, '').trim();
    if (cleaned.length > 0) {
      return cleaned.length > 80 ? `${cleaned.slice(0, 80)}…` : cleaned;
    }
  }
  return path.basename(fileName, path.extname(fileName));
}

/** Build an inventory entry for one file. */
export async function inspectFile(absPath, relPath = path.basename(absPath)) {
  const buf = await readFile(absPath);
  const encoding = detectEncoding(buf);
  const text = decodeBuffer(buf, encoding);
  const hash = createHash('sha256').update(buf).digest('hex');
  const lineCount = text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
  return {
    path: relPath,
    name: path.basename(absPath),
    size: buf.length,
    encoding,
    sha256: hash,
    title: extractTitle(text, path.basename(absPath)),
    lines: lineCount,
  };
}

/** List root-level Markdown filenames in deterministic order. */
export async function listRootMarkdown(dir = ROOT) {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** Generate and persist the full inventory document. */
export async function buildInventory(options = {}) {
  const dir = options.dir ?? ROOT;
  const output = options.output ?? INVENTORY_PATH;
  const names = options.files ?? (await listRootMarkdown(dir));
  const files = [];
  for (const name of names) {
    const abs = path.join(dir, name);
    const rel = options.relativeBase
      ? `${options.relativeBase}/${name}`
      : path.relative(ROOT, abs).replace(/\\/g, '/');
    files.push(await inspectFile(abs, rel));
  }
  const document = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceDirectory: options.sourceDirectory ?? '.',
    targetDirectory: options.targetDirectory ?? 'data/legacy/articles',
    count: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  };
  if (output) {
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  }
  return document;
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const readOnly = args.includes('--check');
  const doc = await buildInventory({ output: readOnly ? null : INVENTORY_PATH });
  console.log(`[inventory] ${doc.count} files, ${doc.totalBytes} bytes${readOnly ? ' (check only)' : ` -> ${path.relative(ROOT, INVENTORY_PATH)}`}`);
}

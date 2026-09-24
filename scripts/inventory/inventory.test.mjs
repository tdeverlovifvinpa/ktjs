import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  detectEncoding,
  decodeBuffer,
  extractTitle,
  inspectFile,
  listRootMarkdown,
  buildInventory,
} from './inventory.mjs';
import {
  sha256,
  assertValidInventory,
  loadInventory,
  migrateLegacy,
  finalizeInventory,
} from './migrate.mjs';

async function tmp() {
  return mkdtemp(path.join(os.tmpdir(), 'ktjs-inventory-'));
}

test('detectEncoding identifies BOMs and strict UTF-8', () => {
  assert.equal(detectEncoding(Buffer.from('hello', 'utf8')), 'utf-8');
  assert.equal(detectEncoding(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('你好')])), 'utf-8-bom');
  assert.equal(detectEncoding(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi\0', 'utf16le')])), 'utf-16le-bom');
  assert.equal(detectEncoding(Buffer.from([0xff, 0xfe, 0x00, 0x00])), 'utf-32le-bom');
  assert.equal(detectEncoding(Buffer.from([0xfe, 0xff])), 'utf-16be-bom');
  assert.equal(detectEncoding(Buffer.from([0x00, 0x00, 0xfe, 0xff])), 'utf-32be-bom');
  assert.equal(detectEncoding(Buffer.from([0xff, 0xfe, 0x80])), 'unknown');
});

test('decodeBuffer strips BOM and decodes UTF-16LE', () => {
  const utf8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 标题')]);
  assert.equal(decodeBuffer(utf8, 'utf-8-bom'), '# 标题');
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('abc', 'utf16le')]);
  assert.equal(decodeBuffer(utf16, 'utf-16le-bom'), 'abc');
});

test('extractTitle handles headings, plain text, and filename fallback', () => {
  assert.equal(extractTitle('# Hello **World**\nbody', 'a.md'), 'Hello World');
  assert.equal(extractTitle('plain first line', 'b.md'), 'plain first line');
  assert.equal(extractTitle('', 'c.md'), 'c');
  assert.equal(extractTitle('#\n\n![]()\nsecond', 'd.md'), 'second');
  assert.equal(extractTitle('x'.repeat(120), 'e.md').length, 81);
});

test('inspectFile computes size, hash, encoding, title and line count', async () => {
  const dir = await tmp();
  try {
    const file = path.join(dir, '样例.md');
    const content = '# 样例标题\n内容\n';
    await writeFile(file, content, 'utf8');
    const entry = await inspectFile(file);
    assert.equal(entry.name, '样例.md');
    assert.equal(entry.size, Buffer.byteLength(content));
    assert.equal(entry.sha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(entry.encoding, 'utf-8');
    assert.equal(entry.title, '样例标题');
    assert.equal(entry.lines, 3);
    assert.equal(entry.path, path.basename(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listRootMarkdown ignores directories and non-md files', async () => {
  const dir = await tmp();
  try {
    await writeFile(path.join(dir, 'b.md'), 'B');
    await writeFile(path.join(dir, 'a.md'), 'A');
    await writeFile(path.join(dir, 'c.txt'), 'C');
    await mkdir(path.join(dir, 'dir.md'));
    assert.deepEqual(await listRootMarkdown(dir), ['a.md', 'b.md']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildInventory produces deterministic manifest', async () => {
  const dir = await tmp();
  try {
    await writeFile(path.join(dir, 'a.md'), '# A');
    await writeFile(path.join(dir, 'b.md'), '# B');
    const doc = await buildInventory({ dir, output: null });
    assert.equal(doc.count, 2);
    assert.equal(doc.totalBytes, 6);
    assert.deepEqual(doc.files.map((f) => f.name), ['a.md', 'b.md']);
    assert.equal(doc.targetDirectory, 'data/legacy/articles');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('assertValidInventory rejects malformed documents', () => {
  assert.throws(() => assertValidInventory(null), TypeError);
  assert.throws(() => assertValidInventory({ count: 0 }), TypeError);
  assert.throws(() => assertValidInventory({ count: 1, files: [] }), /count/);
  assert.throws(() => assertValidInventory({
    count: 1,
    files: [{ path: 'a.md', name: 'a.md', size: 1, encoding: 'utf-8', sha256: 'bad', title: 'a' }],
  }), /sha256/);
  assert.throws(() => assertValidInventory({
    count: 2,
    files: [
      { path: 'a.md', name: 'a.md', size: 1, encoding: 'utf-8', sha256: 'a'.repeat(64), title: 'a' },
      { path: 'a.md', name: 'a.md', size: 1, encoding: 'utf-8', sha256: 'a'.repeat(64), title: 'a' },
    ],
  }), /duplicate/);
});

test('migrateLegacy moves files only when hashes match, dry-run does not mutate', async () => {
  const dir = await tmp();
  const legacy = path.join(dir, 'data', 'legacy', 'articles');
  const invPath = path.join(dir, 'data', 'inventory.json');
  try {
    await writeFile(path.join(dir, 'a.md'), '# A');
    await writeFile(path.join(dir, 'b.md'), '# B');
    const doc = await buildInventory({ dir, output: invPath });
    const dry = await migrateLegacy({ root: dir, legacyDir: legacy, inventoryPath: invPath, dryRun: true });
    assert.equal(dry.migrated.length, 2);
    assert.equal(dry.errors.length, 0);
    assert.ok((await readFile(path.join(dir, 'a.md'), 'utf8')) === '# A');

    const run = await migrateLegacy({ root: dir, legacyDir: legacy, inventoryPath: invPath });
    assert.equal(run.migrated.length, 2);
    assert.equal(run.errors.length, 0);
    assert.equal(await readFile(path.join(legacy, 'a.md'), 'utf8'), '# A');
    assert.equal(await readFile(path.join(legacy, 'b.md'), 'utf8'), '# B');

    const repeat = await migrateLegacy({ root: dir, legacyDir: legacy, inventoryPath: invPath });
    assert.equal(repeat.migrated.length, 0);
    assert.equal(repeat.skipped.length, 2);
    assert.equal(repeat.errors.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('migrateLegacy refuses tampered sources and conflicting destinations', async () => {
  const dir = await tmp();
  const legacy = path.join(dir, 'legacy');
  try {
    await writeFile(path.join(dir, 'a.md'), '# Original');
    await mkdir(legacy, { recursive: true });
    const inventory = await buildInventory({ dir, output: null });

    await writeFile(path.join(dir, 'a.md'), '# Tampered');
    const tampered = await migrateLegacy({ root: dir, legacyDir: legacy, inventory });
    assert.equal(tampered.migrated.length, 0);
    assert.match(tampered.errors[0].message, /differs from inventory/);

    await writeFile(path.join(dir, 'a.md'), '# Original');
    await writeFile(path.join(legacy, 'a.md'), '# Conflict');
    const conflict = await migrateLegacy({ root: dir, legacyDir: legacy, inventory });
    assert.equal(conflict.migrated.length, 0);
    assert.match(conflict.errors[0].message, /destination already exists/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadInventory and finalizeInventory verify migrated hashes', async () => {
  const dir = await tmp();
  const legacy = path.join(dir, 'data', 'legacy', 'articles');
  const invPath = path.join(dir, 'data', 'inventory.json');
  try {
    await mkdir(path.dirname(invPath), { recursive: true });
    await writeFile(path.join(dir, 'x.md'), '# X');
    const initial = await buildInventory({ dir, output: invPath });
    assert.equal((await loadInventory(invPath)).count, 1);

    await mkdir(legacy, { recursive: true });
    const buf = await readFile(path.join(dir, 'x.md'));
    await writeFile(path.join(legacy, 'x.md'), buf);
    const final = await finalizeInventory({ root: dir, legacyDir: legacy, inventoryPath: invPath });
    assert.equal(final.schemaVersion, 2);
    assert.equal(final.files[0].originalPath, 'x.md');
    assert.equal(final.files[0].path, 'data/legacy/articles/x.md');
    assert.equal(final.files[0].sha256, initial.files[0].sha256);
    assert.equal(final.files[0].migrated, true);

    await writeFile(path.join(legacy, 'x.md'), '# Broken');
    await assert.rejects(() => finalizeInventory({ root: dir, legacyDir: legacy, inventoryPath: invPath }), /verification errors/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sha256 matches Node crypto digest', () => {
  assert.equal(sha256(Buffer.from('abc')), createHash('sha256').update('abc').digest('hex'));
});

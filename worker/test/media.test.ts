import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sniff, dimensions, stripMetadata } from '../src/media.ts';

const dir = 'test-fixtures';
if (!existsSync(`${dir}/photo1.jpg`)) execFileSync('python3', ['scripts/make-fixtures.py', dir]);
const load = (f: string) => new Uint8Array(readFileSync(`${dir}/${f}`));
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s));

test('sniffs by content, not extension', () => {
  assert.equal(sniff(load('photo1.jpg'))?.mime, 'image/jpeg');
  assert.equal(sniff(load('photo.png'))?.mime, 'image/png');
  assert.equal(sniff(load('photo.webp'))?.mime, 'image/webp');
  assert.equal(sniff(load('not-an-image.jpg')), null);
});

test('jpeg: strips GPS/camera EXIF, keeps orientation and decodability', () => {
  const src = load('photo1.jpg');
  assert.ok(has(src, 'SyntheticCam'));
  const d = dimensions(src, 'image/jpeg');
  assert.deepEqual(d, { width: 480, height: 640, orientation: 6 }); // swapped for orientation 6
  const out = stripMetadata(src, 'image/jpeg');
  assert.ok(!has(out, 'SyntheticCam'));
  assert.ok(!has(out, 'Model-X'));
  assert.equal(dimensions(out, 'image/jpeg').orientation, 6);
  // verify with Pillow that output decodes and has no GPS
  const py = `import sys,io; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())); im.load(); e=im.getexif(); print(im.size, e.get(0x0112), 0x8825 in e, 0x010F in e)`;
  const r = execFileSync('python3', ['-c', py], { input: Buffer.from(out) }).toString().trim();
  assert.equal(r, '(640, 480) 6 False False');
});

test('png: strips text chunks', () => {
  const src = load('photo.png');
  assert.ok(has(src, 'GPS 37.7749'));
  const out = stripMetadata(src, 'image/png');
  assert.ok(!has(out, 'GPS 37.7749'));
  assert.deepEqual(dimensions(out, 'image/png'), { width: 300, height: 200, orientation: 1 });
  execFileSync('python3', ['-c', 'import sys,io; from PIL import Image; Image.open(io.BytesIO(sys.stdin.buffer.read())).load()'], { input: Buffer.from(out) });
});

test('webp: strips EXIF chunk', () => {
  const src = load('photo.webp');
  assert.ok(has(src, 'SyntheticCam'));
  const out = stripMetadata(src, 'image/webp');
  assert.ok(!has(out, 'SyntheticCam'));
  assert.deepEqual(dimensions(out, 'image/webp'), { width: 320, height: 240, orientation: 1 });
  execFileSync('python3', ['-c', 'import sys,io; from PIL import Image; Image.open(io.BytesIO(sys.stdin.buffer.read())).load()'], { input: Buffer.from(out) });
});

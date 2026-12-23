import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SlideQueue } from '../src/lib/slide-queue.ts';

const make = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: String(from + i) }));
function seeded(seed = 7) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

test('shows everything once before repeating, over many rounds', () => {
  const q = new SlideQueue(seeded());
  q.add(make(25), false);
  let last = '';
  for (let round = 0; round < 40; round++) {
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const { item, isNew } = q.next()!;
      assert.equal(isNew, false);
      assert.notEqual(item.id, last, 'never the same slide twice running');
      last = item.id;
      seen.add(item.id);
    }
    assert.equal(seen.size, 25);
  }
});

test('order differs between rounds', () => {
  const q = new SlideQueue(seeded());
  q.add(make(30), false);
  const round = () => Array.from({ length: 30 }, () => q.next()!.item.id).join();
  assert.notEqual(round(), round());
});

test('new arrivals go first, in order, then join the rest', () => {
  const q = new SlideQueue(seeded());
  q.add(make(10), false);
  q.next();
  q.add([{ id: 'a' }, { id: 'b' }], true);
  assert.deepEqual(q.peek(2).map((i) => i.id), ['a', 'b']);
  assert.deepEqual([q.next(), q.next()].map((n) => [n!.item.id, n!.isNew]), [['a', true], ['b', true]]);
  assert.equal(q.next()!.isNew, false);
  const later = Array.from({ length: 40 }, () => q.next()!.item.id);
  assert.ok(later.includes('a') && later.includes('b'));
});

test('an update to a known item is not treated as new', () => {
  const q = new SlideQueue<{ id: string; v: number }>(seeded());
  q.add([{ id: 'x', v: 1 }, { id: 'y', v: 1 }], false);
  assert.deepEqual(q.add([{ id: 'x', v: 2 }], true), []);
  assert.equal(q.get('x')!.v, 2);
  assert.equal(q.next()!.isNew, false);
});

test('a blocked item disappears everywhere and can come back', () => {
  const q = new SlideQueue(seeded());
  q.add(make(5), false);
  q.add([{ id: 'bad' }], true);
  q.block(['bad', '3']);
  for (let i = 0; i < 30; i++) assert.ok(!['bad', '3'].includes(q.next()!.item.id));
  q.add([{ id: 'bad' }], true);
  assert.equal(q.has('bad'), false);
  q.block([]);
  q.add([{ id: 'bad' }], true);
  assert.equal(q.next()!.item.id, 'bad');
});

test('keep drops what is no longer listed', () => {
  const q = new SlideQueue(seeded());
  q.add(make(6), false);
  q.add([{ id: 'n' }], true);
  q.keep((id) => ['1', '4'].includes(id));
  assert.equal(q.size, 2);
  for (let i = 0; i < 10; i++) assert.ok(['1', '4'].includes(q.next()!.item.id));
});

test('copes with nothing, one item, and everything blocked', () => {
  const q = new SlideQueue(seeded());
  assert.equal(q.next(), null);
  assert.deepEqual(q.peek(3), []);
  q.add(make(1), false);
  assert.equal(q.next()!.item.id, '0');
  assert.equal(q.next()!.item.id, '0');
  q.block(['0']);
  assert.equal(q.next(), null);
});

test('peek matches what next then returns', () => {
  const q = new SlideQueue(seeded());
  q.add(make(6), false);
  for (let i = 0; i < 50; i++) assert.equal(q.peek(1)[0]!.id, q.next()!.item.id);
});

test('a promoted item is shown next as new, once', () => {
  const q = new SlideQueue(seeded());
  q.add(make(4), false);
  q.promote('2');
  q.promote('2');
  q.promote('unknown');
  assert.deepEqual(q.next(), { item: { id: '2' }, isNew: true });
  assert.equal(q.next()!.isNew, false);
});

import { expect, it } from 'vitest';
import { StemIndex } from '../src/sim/physics';

it('finds roots, crowns and intervening cells once each, in stable order across word boundaries', () => {
  const stems = new StemIndex(128, 100);
  const hits = new Int32Array(100);
  const query = (x: number, y: number, r = 0) => Array.from(hits.slice(0, stems.query(x, y, r, hits)));
  for (const id of [64, 32, 63, 31, 0]) stems.insert(id, 2560, 1440, 360);
  stems.insert(8, 200, 1440, 360);
  stems.insert(9, 2560, 700, 150);
  for (const y of [1440, 1280, 1152, 1080]) expect(query(2560, y)).toEqual([0, 31, 32, 63, 64]);
  expect(query(2560, 1280, 256)).toEqual([0, 31, 32, 63, 64]);
  expect(query(200, 700)).toEqual([]);
  stems.clear();
  stems.insert(65, 0, 64, 128);
  expect(query(0, 0, 3000)).toEqual([65]);
});

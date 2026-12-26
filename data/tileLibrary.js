// Middara 1.2 map tile library (72 tiles). Terrain & elevation were tagged by hand per 6x6 cell.
// terrain[row][col]: normal | obstructing | hindering | water | dangerous | muck | special | void
// elevation[row][col]: 1..4
const resp = await fetch(new URL('./tileLibrary.json', import.meta.url));
export const TILE_LIBRARY = await resp.json();
export const TILE_BY_ID = Object.fromEntries(TILE_LIBRARY.map((t) => [t.id, t]));

/** Rotate a 6x6 matrix clockwise by `rot` degrees (0/90/180/270). m[row][col] */
export function rotateMatrix(m, rot) {
  let cur = m;
  const turns = (((rot / 90) % 4) + 4) % 4;
  for (let i = 0; i < turns; i++) {
    const n = cur.length;
    cur = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => cur[n - 1 - c][r]));
  }
  return cur;
}

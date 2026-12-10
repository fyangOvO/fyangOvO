/** 可存檔的確定性隨機數（mulberry32），種子寫進存檔，讀檔後世界不會跳掉。 */
export function createRng(seed) {
  let a = (seed >>> 0) || 1;
  return function rng() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed() {
  return (Math.floor(Math.random() * 0x7fffffff) >>> 0) || 1;
}

/** 加權抽取；items 為 [{ weight, ... }]，rng 為 0~1 取值函數。 */
export function pickWeighted(items, rng) {
  const total = items.reduce((sum, it) => sum + Math.max(0, Number(it.weight) || 0), 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const it of items) {
    roll -= Math.max(0, Number(it.weight) || 0);
    if (roll <= 0) return it;
  }
  return items[items.length - 1];
}

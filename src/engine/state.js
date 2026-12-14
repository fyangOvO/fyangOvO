/**
 * 遊戲狀態與效果（effect）解釋器。
 * 狀態鍵一律用 ASCII（hp / insight / money ...），介面文案再映射成中文，
 * 避免資料檔與程式碼裡滿是中文鍵名。
 */
import { compile, evalExpr, getPath, setPath, truthy } from './expr.js';
import { randomSeed } from './rng.js';

export const SAVE_VERSION = 2;

export const SEASONS = ['春', '夏', '秋', '冬'];

export function createInitialState() {
  return {
    version: SAVE_VERSION,
    meta: {
      createdAt: Date.now(),
      updatedAt: Date.now(),
      seed: randomSeed()
    },
    player: {
      name: '林九',
      age: 16,
      realm: '凡人',
      hp: 100,
      hpMax: 100,
      insight: 5,
      body: 0,
      money: 8,
      fame: 0,
      exp: 0
    },
    day: 1,
    season: '秋',
    nodeId: 'prologue_1',
    freeMode: false,
    mode: 'story',
    flags: {},
    usedChoices: [],
    journal: [],
    lastLog: []
  };
}

export function describeDay(state) {
  // 第 1 日為秋。以 360 日為一年、四季各 90 日推。
  const seasonIndex = (Math.floor((state.day - 1) / 90) + 2) % 4;
  return {
    day: state.day,
    year: Math.floor((state.day - 1) / 360) + 1,
    season: SEASONS[seasonIndex],
    label: `第 ${state.day} 日`
  };
}

function ctxFor(state, rng) {
  return {
    get: (path) => getPath(state, path),
    rng: typeof rng === 'function' ? rng : Math.random
  };
}

export function testExpr(expr, state, rng) {
  if (!expr) return true;
  return truthy(compile(expr)(state, rng));
}

export function addJournal(state, text) {
  state.journal.push({ day: state.day, text });
  if (state.journal.length > 400) state.journal.splice(0, state.journal.length - 400);
}

export function applyEffects(state, effects, rng) {
  if (!Array.isArray(effects)) return [];
  const logs = [];
  for (const effect of effects) {
    if (!effect || typeof effect !== 'object') continue;
    switch (effect.op) {
      case 'set': {
        setPath(state, effect.path, effect.value);
        break;
      }
      case 'add': {
        const cur = Number(getPath(state, effect.path)) || 0;
        setPath(state, effect.path, cur + Number(effect.value || 0));
        break;
      }
      case 'mul': {
        const cur = Number(getPath(state, effect.path)) || 0;
        setPath(state, effect.path, cur * Number(effect.value || 1));
        break;
      }
      case 'clamp': {
        const cur = Number(getPath(state, effect.path)) || 0;
        const min = effect.min === undefined ? -Infinity : Number(effect.min);
        const max = effect.max === undefined ? Infinity : Number(effect.max);
        setPath(state, effect.path, Math.min(max, Math.max(min, cur)));
        break;
      }
      case 'journal': {
        addJournal(state, effect.text);
        break;
      }
      case 'log': {
        logs.push(effect.text);
        break;
      }
      case 'realm': {
        state.player.realm = effect.value;
        addJournal(state, effect.journal || `境界：${effect.value}`);
        logs.push(`境界 → ${effect.value}`);
        break;
      }
      case 'if': {
        const branch = testExpr(effect.expr, state, rng) ? effect.then : effect.else;
        logs.push(...applyEffects(state, branch, rng));
        break;
      }
      case 'roll': {
        const p = Number(effect.p);
        const hit = (typeof rng === 'function' ? rng() : Math.random()) < p;
        logs.push(...applyEffects(state, hit ? effect.then : effect.else, rng));
        break;
      }
      case 'once': {
        const key = effect.key;
        if (key && state.flags[key]) break;
        if (key) state.flags[key] = true;
        logs.push(...applyEffects(state, effect.then, rng));
        break;
      }
      case 'copy': {
        setPath(state, effect.to, getPath(state, effect.from));
        break;
      }
      case 'dayskip': {
        const days = Math.max(0, Math.floor(Number(effect.value) || 1));
        for (let i = 0; i < days; i += 1) advanceDay(state);
        if (effect.text) logs.push(effect.text);
        break;
      }
      default:
        throw new Error('未知效果 op: ' + String(effect.op));
    }
  }
  return logs;
}

/** 推進一日：季節、年齡、血量上限保護。 */
function advanceDay(state) {
  state.day += 1;
  state.season = SEASONS[(Math.floor((state.day - 1) / 90) + 2) % 4];
  state.player.age = 16 + Math.floor((state.day - 1) / 360);
  state.player.hp = Math.max(0, Math.min(state.player.hpMax, state.player.hp));
}

/** 每日收尾：時間戳。 */
export function tickDay(state) {
  advanceDay(state);
  state.meta.updatedAt = Date.now();
}

export function isValidState(state) {
  return Boolean(
    state &&
      state.version === SAVE_VERSION &&
      state.player &&
      typeof state.player.name === 'string' &&
      typeof state.day === 'number' &&
      state.flags &&
      Array.isArray(state.journal)
  );
}

export { evalExpr, getPath, setPath };

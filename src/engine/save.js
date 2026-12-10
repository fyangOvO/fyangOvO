/**
 * 版本化存檔：主檔 + 一份 .bak 回退。
 * 寫入流程是「先把舊主檔搬到 .bak，再寫新的主檔」，
 * 讀取失敗（JSON 壞掉、版本不符）時自動退到 .bak，最後才報錯。
 */
import { SAVE_VERSION, isValidState } from './state.js';

export const SAVE_KEY = 'piaomiao.fanrenlu.save';
export const BAK_KEY = SAVE_KEY + '.bak';

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof localStorage !== 'undefined') return localStorage;
  throw new Error('當前環境沒有 localStorage，請注入 storage 才能存讀檔');
}

function pack(state) {
  return JSON.stringify({ version: SAVE_VERSION, savedAt: Date.now(), state });
}

function unpack(raw) {
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('存檔格式不正確');
  if (parsed.version !== SAVE_VERSION) throw new Error(`存檔版本不符（檔案 ${parsed.version} / 程式 ${SAVE_VERSION}）`);
  if (!isValidState(parsed.state)) throw new Error('存檔內容不完整');
  return parsed;
}

export function saveState(state, storage) {
  const store = resolveStorage(storage);
  const payload = pack(state);
  const prev = store.getItem(SAVE_KEY);
  if (prev) {
    store.setItem(BAK_KEY, prev);
  }
  store.setItem(SAVE_KEY, payload);
  return { ok: true, savedAt: Date.now() };
}

export function loadState(storage) {
  const store = resolveStorage(storage);
  const errors = [];
  for (const key of [SAVE_KEY, BAK_KEY]) {
    const raw = store.getItem(key);
    if (!raw) continue;
    try {
      const parsed = unpack(raw);
      return { ok: true, state: parsed.state, source: key, savedAt: parsed.savedAt };
    } catch (err) {
      errors.push(`${key}: ${err.message}`);
    }
  }
  return { ok: false, errors };
}

export function hasSave(storage) {
  const store = resolveStorage(storage);
  return Boolean(store.getItem(SAVE_KEY) || store.getItem(BAK_KEY));
}

export function clearSave(storage) {
  const store = resolveStorage(storage);
  store.removeItem(SAVE_KEY);
  store.removeItem(BAK_KEY);
}

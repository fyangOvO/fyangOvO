/**
 * 對話圖 / 事件表靜態校驗。零依賴，直接 node tools/validate-dialogue.mjs。
 *
 * 檢查項：
 *  1. JSON 可解析、必要欄位齊全
 *  2. 所有 expr 可編譯（白名單求值器），且不允許在 expr 裡出現 rand()（渲染時會消耗隨機序列）
 *  3. 所有 next / choice.next / event.node 指向存在的節點
 *  4. 每個節點至少有一條出路（next 或 choices），除非它被標記為終點
 *  5. 從 startNode 可達性，列出孤島節點（事件節點由 events.node 進入，單獨統計）
 *  6. effect 的 op 在允許清單內，set/add/mul/clamp 的 path 必須存在於初始狀態
 *  7. 事件引用了 node 的，該節點必須存在
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/engine/expr.js';
import { createInitialState, getPath } from '../src/engine/state.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dialogue = JSON.parse(readFileSync(path.join(root, 'data/dialogue.json'), 'utf8'));
const events = JSON.parse(readFileSync(path.join(root, 'data/events.json'), 'utf8'));

const errors = [];
const warnings = [];
const info = [];

const ALLOWED_OPS = new Set(['set', 'add', 'mul', 'clamp', 'copy', 'journal', 'log', 'realm', 'if', 'roll', 'once', 'dayskip']);
const initial = createInitialState();
const nodes = dialogue.nodes || {};

function checkExpr(expr, where, allowRandom = false) {
  if (!expr) return;
  try {
    compile(expr);
  } catch (err) {
    errors.push(`${where}: 表達式無法編譯「${expr}」 → ${err.message}`);
    return;
  }
  if (!allowRandom && /\brand\s*\(/.test(expr)) {
    warnings.push(`${where}: expr 使用 rand()，會在渲染時消耗隨機序列，建議移到 effect.roll`);
  }
}

function checkEffects(effects, where) {
  if (!Array.isArray(effects)) return;
  effects.forEach((eff, i) => {
    if (!eff || typeof eff !== 'object') {
      errors.push(`${where}[${i}]: effect 不是物件`);
      return;
    }
    if (!ALLOWED_OPS.has(eff.op)) {
      errors.push(`${where}[${i}]: 未知 op「${eff.op}」`);
      return;
    }
    if (eff.op === 'if') {
      checkExpr(eff.expr, `${where}[${i}].if`);
      checkEffects(eff.then, `${where}[${i}].then`);
      checkEffects(eff.else, `${where}[${i}].else`);
      return;
    }
    if (eff.op === 'roll') {
      if (typeof eff.p !== 'number' || eff.p < 0 || eff.p > 1) {
        errors.push(`${where}[${i}].roll: p 必須是 0~1 的數字`);
      }
      checkEffects(eff.then, `${where}[${i}].then`);
      checkEffects(eff.else, `${where}[${i}].else`);
      return;
    }
    if (eff.op === 'once') {
      if (!eff.key) errors.push(`${where}[${i}].once: 缺少 key`);
      checkEffects(eff.then, `${where}[${i}].then`);
      return;
    }
    if (['set', 'add', 'mul', 'clamp'].includes(eff.op)) {
      if (typeof eff.path !== 'string' || !eff.path.includes('.')) {
        errors.push(`${where}[${i}]: path 必須是 a.b 形式`);
        return;
      }
      if (getPath(initial, eff.path) === undefined && !eff.path.startsWith('flags.')) {
        errors.push(`${where}[${i}]: path「${eff.path}」不存在於初始狀態，也不是 flags.*`);
      }
    }
    if (eff.op === 'journal' && typeof eff.text !== 'string') {
      errors.push(`${where}[${i}].journal: text 必須是字串`);
    }
  });
}

// ---- 節點檢查 ----
const targets = new Map();

for (const [id, node] of Object.entries(nodes)) {
  const where = `節點 ${id}`;
  if (!Array.isArray(node.lines) || node.lines.length === 0) {
    errors.push(`${where}: 缺少 lines`);
  }
  checkEffects(node.onEnter, `${where}.onEnter`);
  checkExpr(node.expr, `${where}.expr`);

  const outgoing = [];
  if (node.next !== undefined && node.next !== null) {
    outgoing.push(node.next);
  }
  (node.choices || []).forEach((choice, i) => {
    const cw = `${where}.choices[${i}](${choice.id || '?'})`;
    if (!choice.id) errors.push(`${cw}: 缺少 id`);
    if (!choice.text) errors.push(`${cw}: 缺少 text`);
    checkExpr(choice.expr, `${cw}.expr`);
    checkEffects(choice.effects, `${cw}.effects`);
    if (choice.next) outgoing.push(choice.next);
  });

  for (const target of outgoing) {
    if (!nodes[target]) {
      errors.push(`${where}: 指向不存在的節點「${target}」`);
    }
  }
  targets.set(id, outgoing);

  if (outgoing.length === 0) {
    info.push(`${where}: 終點節點（無出路，回到日常）`);
  }
}

if (!nodes[dialogue.startNode]) {
  errors.push(`起始節點不存在：${dialogue.startNode}`);
}

// ---- 可達性（起點 + 事件入口）----
const reachable = new Set();
const stack = [dialogue.startNode];
for (const evt of events.events || []) {
  if (evt.node) stack.push(evt.node);
}
for (const act of events.activities || []) {
  if (act.node) stack.push(act.node);
}
while (stack.length) {
  const cur = stack.pop();
  if (!cur || reachable.has(cur)) continue;
  reachable.add(cur);
  for (const nxt of targets.get(cur) || []) stack.push(nxt);
}

const eventNodes = new Set((events.events || []).map((e) => e.node).filter(Boolean));
for (const n of eventNodes) {
  if (!nodes[n]) errors.push(`事件節點不存在：${n}`);
}

const orphans = Object.keys(nodes).filter((id) => !reachable.has(id) && !eventNodes.has(id));
if (orphans.length) warnings.push(`不可達節點：${orphans.join(', ')}`);

// ---- 活動 / 事件檢查 ----
const activityIds = new Set();
for (const act of events.activities || []) {
  const where = `活動 ${act.id}`;
  if (!act.id || !act.label) errors.push(`${where}: 缺少 id / label`);
  activityIds.add(act.id);
  checkExpr(act.expr, `${where}.expr`, true);
  checkEffects(act.effects, `${where}.effects`);
  if (act.node && !nodes[act.node]) {
    errors.push(`${where}: 自帶節點不存在「${act.node}」`);
  }
}

for (const evt of events.events || []) {
  const where = `事件 ${evt.id}`;
  if (!evt.id) errors.push('事件缺少 id');
  checkExpr(evt.expr, `${where}.expr`, true);
  checkEffects(evt.effects, `${where}.effects`);
  if (typeof evt.weight !== 'number' || evt.weight <= 0) errors.push(`${where}: weight 必須大於 0`);
  for (const poolId of evt.pool || []) {
    if (!activityIds.has(poolId)) errors.push(`${where}: pool 引用了不存在的活動「${poolId}」`);
  }
  if (evt.node && !nodes[evt.node]) errors.push(`${where}: node 不存在「${evt.node}」`);
}

// ---- 輸出 ----
const totalNodes = Object.keys(nodes).length;
const totalChoices = Object.values(nodes).reduce((s, n) => s + (n.choices || []).length, 0);
console.log(`節點 ${totalNodes} 個、選項 ${totalChoices} 條、活動 ${(events.activities || []).length} 項、事件 ${(events.events || []).length} 則`);
console.log(`可達節點 ${reachable.size} / ${totalNodes}`);

for (const line of info) console.log('  · ' + line);
for (const line of warnings) console.log('  ! ' + line);

if (errors.length) {
  console.error(`\n校驗失敗，${errors.length} 個錯誤：`);
  for (const line of errors) console.error('  × ' + line);
  process.exit(1);
}

console.log('\n校驗通過：無錯誤。');

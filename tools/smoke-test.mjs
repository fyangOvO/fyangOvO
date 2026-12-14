/**
 * 冒煙測試（零依賴，node tools/smoke-test.mjs）。
 * 不開瀏覽器，直接跑引擎：走完主線、遍歷所有分支、存讀檔來回、連跑 120 日、
 * 逐個進入事件節點。任何一步拋錯或斷言失敗即整體失敗。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Game } from '../src/engine/game.js';
import { testExpr, describeDay, tickDay, applyEffects } from '../src/engine/state.js';
import { SAVE_KEY, BAK_KEY } from '../src/engine/save.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dialogue = JSON.parse(readFileSync(path.join(root, 'data/dialogue.json'), 'utf8'));
const events = JSON.parse(readFileSync(path.join(root, 'data/events.json'), 'utf8'));

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
}

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('  × ' + name + ' → ' + err.message);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || '斷言失敗');
}

function makeGame(storage, seed = 20261210) {
  const g = new Game({ dialogue, events, storage: storage || memoryStorage() });
  g.newGame(seed);
  return g;
}

/** 把劇情模式一路點完，回到日常。 */
function drain(game, limit = 300) {
  let guard = 0;
  while (game.state.mode === 'story' && guard < limit) {
    const view = game.view();
    if (view.choices.length > 0) game.choose(view.choices[0].id);
    else game.advance();
    guard += 1;
  }
  if (guard >= limit) throw new Error('劇情走不完，疑似死循環');
}

function cloneGame(game, storage) {
  const g = new Game({ dialogue, events, storage });
  g.state = JSON.parse(JSON.stringify(game.state));
  g._rebuildRng();
  return g;
}

console.log('\n[1] 新檔');
check('新檔落在起始節點、處於劇情模式', () => {
  const g = makeGame();
  const view = g.view();
  assert(g.state.nodeId === dialogue.startNode, '節點不對');
  assert(view.mode === 'story', '模式不對');
  assert(view.lines.length > 0, '沒有台詞');
});

console.log('\n[2] 主線走到日常');
check('一路選擇 + 繼續，可以走到 free 模式', () => {
  const g = makeGame();
  let guard = 0;
  while (g.state.mode === 'story' && guard < 200) {
    const view = g.view();
    assert(view.mode === 'story');
    if (view.choices.length > 0) g.choose(view.choices[0].id);
    else g.advance();
    guard += 1;
  }
  assert(guard < 200, '主線沒有結束，疑似死循環');
  assert(g.state.mode === 'free', '沒有回到日常模式');
  assert(g.state.day >= 1, '日期異常');
  assert(g.state.journal.length > 0, '沒有寫入見聞');
});

console.log('\n[3] 分支遍歷');
check('所有非事件節點都能走到', () => {
  // 事件節點從活動隨機觸發，不屬於主線；連它的後續節點一起排除。
  const eventOnly = new Set();
  // 事件與「自帶節點的行動」都是從日常模式進去的入口，不算主線分支。
  const seeds = [
    ...(events.events || []).map((e) => e.node),
    ...(events.activities || []).map((a) => a.node)
  ].filter(Boolean);
  const queue = [...seeds];
  while (queue.length) {
    const cur = queue.pop();
    if (!cur || eventOnly.has(cur) || !dialogue.nodes[cur]) continue;
    eventOnly.add(cur);
    const node = dialogue.nodes[cur];
    if (node.next) queue.push(node.next);
    for (const c of node.choices || []) if (c.next) queue.push(c.next);
  }

  const visited = new Set();
  const storages = [];

  function walk(game, depth) {
    let guard = 0;
    while (guard < 300) {
      guard += 1;
      const node = game.currentNode();
      if (!node) {
        visited.add(null);
        return;
      }
      visited.add(game.state.nodeId);
      let choices = [];
      try {
        choices = (node.choices || [])
          .filter((c) => !(c.once && game.state.usedChoices.includes(c.id)))
          .filter((c) => testExpr(c.expr, game.state, game.rng));
      } catch (err) {
        throw new Error(`節點 ${game.state.nodeId} 的選項條件求值失敗: ${err.message}`);
      }

      if (choices.length > 0 && depth < 12) {
        for (const alt of choices.slice(1)) {
          const store = memoryStorage();
          storages.push(store);
          const branch = cloneGame(game, store);
          branch.choose(alt.id);
          walk(branch, depth + 1);
        }
        game.choose(choices[0].id);
        continue;
      }
      if (node.next) {
        game.advance();
        continue;
      }
      return;
    }
    throw new Error('遍歷時疑似死循環');
  }

  walk(makeGame(memoryStorage()), 0);

  const missing = Object.keys(dialogue.nodes).filter((id) => {
    if (eventOnly.has(id)) return false;
    return !visited.has(id);
  });
  assert(missing.length === 0, '走不到的節點: ' + missing.join(', '));
});

console.log('\n[4] 事件節點');
check('每個事件節點都能進入並結束', () => {
  for (const evt of events.events || []) {
    if (!evt.node) continue;
    const g = makeGame(memoryStorage());
    g._enter(evt.node, true);
    let guard = 0;
    while (g.state.mode === 'story' && guard < 80) {
      const view = g.view();
      if (view.choices.length > 0) g.choose(view.choices[0].id);
      else g.advance();
      guard += 1;
    }
    assert(guard < 80, `事件節點 ${evt.node} 走不出去`);
    assert(g.state.mode === 'free', `事件節點 ${evt.node} 沒有回到日常`);
  }
});

console.log('\n[5] 存讀檔');
check('存檔後讀回，節點與屬性完全一致（不重複結算 onEnter）', () => {
  const store = memoryStorage();
  const g = makeGame(store);

  // 沿固定路線走到 practice_2：這個節點的 onEnter 會加氣血上限與體魄，
  // 若讀檔時重跑一次，數值會多一份，測試就會抓到。
  const ops = [
    ['advance'],
    ['choose', 'take'],
    ['advance'],
    ['choose', 'ask'],
    ['advance'],
    ['choose', 'earn'],
    ['choose', 'medicine'],
    ['choose', 'leave_medicine'],
    ['advance'],
    ['advance'],
    ['choose', 'follow_water'],
    ['choose', 'take_scroll'],
    ['choose', 'try_practice'],
    ['choose', 'again']
  ];
  for (const [kind, arg] of ops) {
    if (kind === 'advance') g.advance();
    else g.choose(arg);
  }

  assert(g.state.nodeId === 'practice_2', '沒有走到 practice_2，實際在 ' + g.state.nodeId);
  assert(g.state.player.hpMax === 110, '進入 practice_2 的結算不符合預期: hpMax=' + g.state.player.hpMax);

  const before = JSON.parse(JSON.stringify(g.state));
  g.save();

  const g2 = new Game({ dialogue, events, storage: store });
  const res = g2.load();
  assert(res.ok, '讀檔失敗: ' + JSON.stringify(res.errors));
  assert(g2.state.nodeId === before.nodeId, '節點沒有還原');
  assert(g2.state.player.hpMax === before.player.hpMax, `氣血上限被重複結算: ${before.player.hpMax} → ${g2.state.player.hpMax}`);
  assert(g2.state.player.hp === before.player.hp, `氣血被重複結算: ${before.player.hp} → ${g2.state.player.hp}`);
  assert(g2.state.player.body === before.player.body, '體魄被重複結算');
  assert(g2.state.player.money === before.player.money, '銀錢不一致');
  assert(g2.state.journal.length === before.journal.length, '見聞條數不一致');
  assert(g2.view().mode === 'story', '讀檔後沒有回到劇情模式');
  assert(g2.view().lines.length > 0, '讀檔後沒有台詞可看');
});

check('主檔損壞時回退到 .bak', () => {
  const store = memoryStorage();
  const g = makeGame(store);
  g.save();
  g.advance();
  g.save(); // 第一次存檔被搬進 .bak
  store.setItem(SAVE_KEY, '{ 壞掉的 json');
  const g2 = new Game({ dialogue, events, storage: store });
  const res = g2.load();
  assert(res.ok, '沒有從備份讀回');
  assert(res.source === BAK_KEY, '來源不是 .bak：' + res.source);
});

console.log('\n[6] 日常推進');
check('連跑 120 日不炸、數值不越界、見聞持續累積', () => {
  const store = memoryStorage();
  const g = makeGame(store, 777);
  let guard = 0;
  while (g.state.mode === 'story' && guard < 300) {
    const view = g.view();
    if (view.choices.length > 0) g.choose(view.choices[0].id);
    else g.advance();
    guard += 1;
  }
  assert(g.state.mode === 'free', '沒能進入日常');

  const startDay = g.state.day;
  const acts = events.activities.map((a) => a.id);
  for (let i = 0; i < 120; i += 1) {
    // 避免選到條件不足的活動（例如還沒撿到殘卷）
    const pick = acts[i % acts.length];
    try {
      g.doActivity(pick);
    } catch (err) {
      g.doActivity('rest');
    }
    // 若事件把我們帶進對話，先走完
    let g2 = 0;
    while (g.state.mode === 'story' && g2 < 60) {
      const view = g.view();
      if (view.choices.length > 0) g.choose(view.choices[0].id);
      else g.advance();
      g2 += 1;
    }
    assert(g.state.mode === 'free', '日常推進卡在對話裡');
  }

  // 有些節點會用 dayskip 多走幾日（例如瘟疫那條線），所以只要求「至少推進 120 日」。
  assert(g.state.day >= startDay + 120, `日期沒有正確推進: ${startDay} → ${g.state.day}`);
  assert(g.state.day <= startDay + 160, `日期推進過頭: ${startDay} → ${g.state.day}`);
  assert(g.state.player.hp >= 0 && g.state.player.hp <= g.state.player.hpMax, `氣血越界: ${g.state.player.hp}/${g.state.player.hpMax}`);
  assert(Number.isFinite(g.state.player.money), '銀錢不是有限數');
  assert(g.state.journal.length > 0, '見聞是空的');
  assert(g.state.flags !== null, 'flags 遺失');
});

check('存檔 → 再讀回 → 再跑 10 日，狀態仍可推進', () => {
  const store = memoryStorage();
  const g = makeGame(store, 4242);
  drain(g);
  for (let i = 0; i < 5; i += 1) {
    g.doActivity('labor');
    if (g.state.mode === 'story') drain(g);
  }
  g.save();

  const g2 = new Game({ dialogue, events, storage: store });
  assert(g2.load().ok, '讀檔失敗');
  if (g2.state.mode === 'story') drain(g2);
  for (let i = 0; i < 10; i += 1) {
    g2.doActivity('rest');
    if (g2.state.mode === 'story') drain(g2);
  }
  assert(g2.state.day === g.state.day + 10, '讀檔後日期推進異常');
});

console.log('\n[7] 鏢局北路');
check('應鏢 → 走完北路 → 解鎖「跑鏢北路」，且北路可以再跑一日', () => {
  const g = makeGame(memoryStorage(), 5150);

  // 主線：河灘 → 村口 → 縣城，選搬貨（拿到 joined_escort）
  const ops = [
    ['advance'],
    ['choose', 'take'],
    ['advance'],
    ['choose', 'ask'],
    ['advance'],
    ['choose', 'earn'],
    ['choose', 'porter'],
    ['choose', 'take_job'],
    ['advance'],
    ['advance']
  ];
  for (const [kind, arg] of ops) {
    if (kind === 'advance') g.advance();
    else g.choose(arg);
  }
  drain(g);
  assert(g.state.mode === 'free', '沒有回到日常');
  assert(g.state.flags.joined_escort === true, '沒有拿到 joined_escort');

  const before = g.activityList();
  const first = before.find((a) => a.id === 'escort_first');
  assert(first, '日常裡沒有「去鏢局應鏢」');
  assert(first.enabled === true, '應鏢沒有在 joined_escort 之後解鎖');
  const locked = before.find((a) => a.id === 'escort');
  assert(locked && locked.enabled === false, '「跑鏢北路」在走完之前不該可選');

  const dayBefore = g.state.day;
  const moneyBefore = g.state.player.money;
  g.doActivity('escort_first');
  assert(g.state.mode === 'story', '應鏢沒有進入北路劇情');
  assert(g.state.nodeId === 'road_1', '應鏢沒有落在 road_1，實際在 ' + g.state.nodeId);
  assert(g.state.day === dayBefore + 1, '應鏢沒有消耗一日');

  drain(g);
  assert(g.state.mode === 'free', '北路走不出去');
  assert(g.state.flags.north_unlocked === true, '走完北路沒有解鎖 north_unlocked');
  assert(g.state.player.money > moneyBefore, '走完北路沒有拿到工錢');

  const after = g.activityList().find((a) => a.id === 'escort');
  assert(after && after.enabled === true, '「跑鏢北路」沒有解鎖');

  const day2 = g.state.day;
  g.doActivity('escort');
  if (g.state.mode === 'story') drain(g);
  assert(g.state.mode === 'free', '跑鏢北路卡在對話裡');
  assert(g.state.day === day2 + 1, '跑鏢北路沒有推進一日');
});

console.log('\n[8] NPC 記憶');
check('老葛：走滿三趟北路才點名，之後每趟多給兩文', () => {
  const g = makeGame(memoryStorage(), 90210);
  drain(g);
  g.state.flags.joined_escort = true;
  g.state.flags.north_unlocked = true;
  g.state.flags.gelao_trips = 0;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  let guard = 0;
  while (!g.state.flags.gelao_named && guard < 200) {
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.gelao_named === true, '走了 ' + guard + ' 趟北路，老葛一直沒點名');
  assert(guard >= 3, '不到三趟就被點名了，條件沒生效（' + guard + ' 趟）');

  // 以銀錢差額驗（事件會覆蓋 lastLog，不能只看 log）
  let delta = null;
  for (let i = 0; i < 30 && delta === null; i += 1) {
    const before = g.state.player.money;
    g.doActivity('escort');
    if (g.state.mode === 'story') {
      drain(g);
    } else {
      delta = g.state.player.money - before;
    }
    g.state.player.hp = g.state.player.hpMax;
  }
  assert(delta === 20, '點名之後一趟應得 20 文（18+2），實際 ' + delta);
});

check('藥攤：見過掌心的傷之後，下一次趕集會被認出來', () => {
  const g = makeGame(memoryStorage(), 31337);
  drain(g);
  g.state.flags.npc_noticed = true;

  let guard = 0;
  while (!g.state.flags.yaotan_known && guard < 200) {
    g.doActivity('market');
    if (g.state.mode === 'story') drain(g);
    guard += 1;
  }
  assert(g.state.flags.yaotan_known === true, '趕了 ' + guard + ' 次集，藥攤一直沒認出人');
});

check('沒見過傷的人，藥攤不會主動認人', () => {
  const g = makeGame(memoryStorage(), 5150);
  drain(g);
  for (let i = 0; i < 60; i += 1) {
    g.doActivity('market');
    if (g.state.mode === 'story') drain(g);
  }
  assert(!g.state.flags.yaotan_known, '條件未成立卻觸發了藥攤認人');
});

console.log('\n[9] 老葛擋刀');
check('點名之後才會替他挨刀：只來一次、左臂廢了、往後每趟少四文', () => {
  const g = makeGame(memoryStorage(), 24680);
  drain(g);
  g.state.flags.joined_escort = true;
  g.state.flags.north_unlocked = true;
  g.state.flags.gelao_named = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  let guard = 0;
  while (!g.state.flags.gelao_wounded && guard < 200) {
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.gelao_wounded === true, '跑了 ' + guard + ' 趟北路也沒觸發擋刀');
  assert(g.state.flags.gelao_blocked === true, '擋刀沒有留下 gelao_blocked');

  // 少給四文：以銀錢差額驗（事件會覆蓋 lastLog）
  let delta = null;
  for (let i = 0; i < 30 && delta === null; i += 1) {
    const before = g.state.player.money;
    g.doActivity('escort');
    if (g.state.mode === 'story') {
      drain(g);
    } else {
      delta = g.state.player.money - before;
    }
    g.state.player.hp = g.state.player.hpMax;
  }
  assert(delta === 14, '受傷之後一趟應得 14 文，實際 ' + delta);

  // 冊子換人
  let guard2 = 0;
  while (!g.state.flags.gelao_gone && guard2 < 150) {
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard2 += 1;
  }
  assert(g.state.flags.gelao_gone === true, '「冊子換了人」沒有出現');

  // 一次性：再跑 40 趟，節點那段只該寫一次（事件那條見聞另有措辭，不計入）
  for (let i = 0; i < 40; i += 1) {
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
  }
  const repeats = g.state.journal.filter((j) => j.text.includes('老葛撞開我')).length;
  assert(repeats === 1, '擋刀被重複觸發了 ' + repeats + ' 次');
});

check('擋刀 / 換人兩則事件的條件互鎖正確', () => {
  const blockEvt = events.events.find((e) => e.id === 'gelao_block');
  const goneEvt = events.events.find((e) => e.id === 'gelao_gone');
  assert(blockEvt && goneEvt, '找不到事件定義');

  const g = makeGame(memoryStorage(), 777);
  drain(g);
  assert(testExpr(blockEvt.expr, g.state, g.rng) === false, '沒被點名時擋刀條件為真');
  assert(testExpr(goneEvt.expr, g.state, g.rng) === false, '沒受傷時換人條件為真');

  g.state.flags.gelao_named = true;
  assert(testExpr(blockEvt.expr, g.state, g.rng) === true, '點名之後擋刀條件仍為假');

  g.state.flags.gelao_blocked = true;
  g.state.flags.gelao_wounded = true;
  assert(testExpr(blockEvt.expr, g.state, g.rng) === false, '擋過一次之後條件沒有關閉');
  assert(testExpr(goneEvt.expr, g.state, g.rng) === true, '受傷之後換人條件沒有打開');
});

console.log('\n[10] 季節');
check('四季輪轉：第 1 日秋、第 91 日冬、第 181 日春', () => {
  const g = makeGame(memoryStorage(), 1111);
  assert(describeDay({ day: 1 }).season === '秋', '第 1 日不是秋');
  assert(describeDay({ day: 90 }).season === '秋', '第 90 日不是秋');
  assert(describeDay({ day: 91 }).season === '冬', '第 91 日不是冬');
  assert(describeDay({ day: 181 }).season === '春', '第 181 日不是春');

  // tickDay 要把 season 同步寫回 state，否則 season 表達式全落空
  g.state.day = 90;
  tickDay(g.state);
  assert(g.state.season === '冬', 'tickDay 沒有同步 season，實際 ' + g.state.season);
});

check('冬季幫工只賺兩文，夏季照舊三文', () => {
  const g = makeGame(memoryStorage(), 2222);
  drain(g);
  g.state.player.hp = 999999;
  g.state.player.hpMax = 999999;

  g.state.day = 100;
  g.state.season = '冬';
  const before = g.state.player.money;
  g.doActivity('labor');
  const winterGain = g.state.player.money - before;
  const winterLog = (g.state.lastLog || []).join(' ');
  assert(winterGain === 2, '冬季幫工賺了 ' + winterGain + ' 文，應為 2');
  assert(winterLog.includes('兩文'), '冬季幫工沒有寫「兩文」，log=' + winterLog);

  const g2 = makeGame(memoryStorage(), 3333);
  drain(g2);
  g2.state.player.hp = 999999;
  g2.state.player.hpMax = 999999;
  g2.state.day = 40;
  g2.state.season = '秋';
  const before2 = g2.state.player.money;
  g2.doActivity('labor');
  const autumnGain = g2.state.player.money - before2;
  assert(autumnGain === 3, '秋季幫工賺了 ' + autumnGain + ' 文，應為 3');
});

check('冬季北路多扣四點氣血', () => {
  const g = makeGame(memoryStorage(), 4444);
  drain(g);
  g.state.flags.joined_escort = true;
  g.state.flags.north_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  g.state.season = '冬';
  g.state.day = 100;
  const before = g.state.player.hp;
  g.doActivity('escort');
  if (g.state.mode === 'story') drain(g);
  const lost = before - g.state.player.hp;
  assert(lost >= 16, '冬季北路只扣了 ' + lost + ' 點，應含風雪額外四點');
});

check('初雪只下一次', () => {
  const g = makeGame(memoryStorage(), 5555);
  drain(g);
  g.state.season = '冬';
  g.state.day = 95;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let guard = 0;
  while (!g.state.flags.first_snow_seen && guard < 60) {
    g.doActivity('labor');
    if (g.state.mode === 'story') drain(g);
    guard += 1;
  }
  assert(g.state.flags.first_snow_seen === true, '冬季跑了 ' + guard + ' 次也沒下雪');
  const repeats = g.state.journal.filter((j) => j.text.includes('第一場雪')).length;
  assert(repeats === 1, '初雪被重複寫入 ' + repeats + ' 次');
});

console.log('\n[11] 鏢局後院');
check('擋刀之後才能去後院；去過一次就不在行動列表裡', () => {
  const g = makeGame(memoryStorage(), 6666);
  drain(g);
  const before = g.activityList().find((a) => a.id === 'visit_gelao');
  assert(before && before.enabled === false, '還沒受傷就能去後院');

  g.state.flags.gelao_wounded = true;
  const act = g.activityList().find((a) => a.id === 'visit_gelao');
  assert(act && act.enabled === true, '受傷之後後院沒有解鎖');

  const money = g.state.player.money = 999;
  g.doActivity('visit_gelao');
  drain(g);
  assert(g.state.flags.yard_visited === true, '後院走完沒有留下 yard_visited');
  assert(g.state.player.money === money - 6, '打酒沒有扣六文');
  assert(g.state.mode === 'free', '後院沒有回到日常');
  assert(g.activityList().find((a) => a.id === 'visit_gelao').enabled === false, '去過之後仍可再走首訪');
  assert(g.activityList().find((a) => a.id === 'visit_gelao_again').enabled === true, '沒出現「去後院坐坐」');
});

check('後院：帶傷藥過去會留下褒獎見聞', () => {
  const g = makeGame(memoryStorage(), 7777);
  drain(g);
  g.state.flags.gelao_wounded = true;
  g.state.flags.has_medicine = true;
  g.state.player.money = 999;
  g.doActivity('visit_gelao');
  const node = g.view();
  assert(node.choices.some((c) => c.id === 'yard_medicine'), '有藥卻沒有「把藥放下」選項');

  const pick = node.choices.find((c) => c.id === 'yard_medicine');
  g.choose(pick.id);
  drain(g);
  assert(g.state.flags.yard_visited === true, '走完沒結束');
  assert(g.state.journal.some((j) => j.text.includes('傷藥')), '沒有留下傷藥見聞');
});

console.log('\n[12] 殘卷第二層');
check('體魄 ≥ 6 且持殘卷，打坐時才會浮出「勿視」', () => {
  const evt = events.events.find((e) => e.id === 'scroll_second');
  assert(evt, '找不到 scroll_second 事件');

  const g = makeGame(memoryStorage(), 8888);
  drain(g);
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒殘卷時條件為真');
  g.state.flags.has_scroll = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '體魄不足時條件為真');
  g.state.player.body = 6;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '條件齊了仍為假');

  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const hpMaxBefore = g.state.player.hpMax;
  let guard = 0;
  while (!g.state.flags.scroll_second && guard < 120) {
    g.doActivity('meditate');
    if (g.state.mode === 'story') drain(g);
    guard += 1;
  }
  assert(g.state.flags.scroll_second === true, '打坐 ' + guard + ' 夜也沒浮出字');
  assert(g.state.player.hpMax === hpMaxBefore + 5, '沒有加上 5 點氣血上限，實際 ' + g.state.player.hpMax);
});

console.log('\n[13] 青石鎮過夜');
check('dayskip 會把天數與季節一起推過去', () => {
  const g = makeGame(memoryStorage(), 9999);
  g.state.day = 89;
  g.state.season = '秋';
  applyEffects(g.state, [{ op: 'dayskip', value: 3 }], g.rng);
  assert(g.state.day === 92, 'dayskip 3 之後應為第 92 日，實際 ' + g.state.day);
  assert(g.state.season === '冬', '跨過第 91 日卻沒有入冬，實際 ' + g.state.season);
});

check('北路走過一趟之後，才有青石鎮過夜；過一夜算兩日', () => {
  const evt = events.events.find((e) => e.id === 'town_night');
  assert(evt, '找不到 town_night 事件');

  const g = makeGame(memoryStorage(), 12321);
  drain(g);
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒走過北路就有過夜事件');
  g.state.flags.joined_escort = true;
  g.state.flags.north_unlocked = true;
  g.state.flags.gelao_trips = 0;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  let guard = 0;
  let nights = 0;
  while (!g.state.flags.town_night && guard < 60) {
    const dayBefore = g.state.day;
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    if (g.state.flags.town_night && nights === 0) {
      nights = g.state.day - dayBefore;
    }
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.town_night === true, '跑了 ' + guard + ' 趟北路也沒在青石鎮過夜');
  assert(nights === 2, '過夜那一趟只推進了 ' + nights + ' 日，應為 2');

  // 一次性
  for (let i = 0; i < 30; i += 1) {
    g.doActivity('escort');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
  }
  const repeats = g.state.journal.filter((j) => j.text.includes('在青石鎮過了一夜')).length;
  assert(repeats === 1, '青石鎮過夜被重複寫入 ' + repeats + ' 次');
});

console.log('\n[14] 鹽井');
check('鹽井只在冬天解鎖；記名之後才能幫工', () => {
  const g = makeGame(memoryStorage(), 24680);
  drain(g);
  const first = () => g.activityList().find((a) => a.id === 'salt_first');
  const work = () => g.activityList().find((a) => a.id === 'salt');

  g.state.season = '秋';
  assert(first().enabled === false, '秋天就能去鹽井');
  g.state.season = '冬';
  assert(first().enabled === true, '冬天去不了鹽井');
  assert(work().enabled === false, '還沒記名就能在鹽井幫工');

  g.doActivity('salt_first');
  drain(g);
  assert(g.state.flags.salt_unlocked === true, '走完鹽井沒有記名');
  assert(work().enabled === true, '記名之後仍不能幫工');
  assert(first().enabled === false, '記名之後「去鹽井看看」還在');
});

check('鹽井幫工：一日七文、扣八點氣血', () => {
  const g = makeGame(memoryStorage(), 13579);
  drain(g);
  g.state.flags.salt_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let delta = null;
  let hpLost = null;
  for (let i = 0; i < 30 && delta === null; i += 1) {
    const m = g.state.player.money;
    const hp = g.state.player.hp;
    g.doActivity('salt');
    if (g.state.mode === 'story') {
      drain(g);
    } else {
      delta = g.state.player.money - m;
      hpLost = hp - g.state.player.hp;
    }
    g.state.player.hp = g.state.player.hpMax;
  }
  assert(delta === 7, '鹽井一日應得 7 文，實際 ' + delta);
  assert(hpLost === 8, '鹽井一日應扣 8 點氣血，實際 ' + hpLost);
});

check('走到鹽井又走回來，不會記名', () => {
  const g = makeGame(memoryStorage(), 97531);
  drain(g);
  g.state.season = '冬';
  g.doActivity('salt_first');
  const firstView = g.view();
  const queue = firstView.choices.find((c) => c.id === 'salt_queue');
  assert(queue, '鹽井井口沒有排隊的選項');
  g.choose('salt_queue');
  const view = g.view();
  const leave = view.choices.find((c) => c.id === 'salt_leave');
  assert(leave, '鹽井沒有「轉身走回村」');
  g.choose('salt_leave');
  drain(g);
  assert(g.state.flags.salt_unlocked !== true, '走回來了卻記了名');
});

check('鹽井的三則事件：號子可重複、斷繩與井邊的人各只一次', () => {
  const ids = events.events.filter((e) => (e.pool || []).includes('salt')).map((e) => e.id);
  assert(ids.includes('salt_song') && ids.includes('salt_rope') && ids.includes('salt_watcher'), '鹽井事件池不完整');
  const rope = events.events.find((e) => e.id === 'salt_rope');
  const watcher = events.events.find((e) => e.id === 'salt_watcher');
  assert(rope.once === true && watcher.once === true, '一次性事件沒有標 once');

  const g = makeGame(memoryStorage(), 86420);
  drain(g);
  g.state.flags.salt_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let guard = 0;
  while (!(g.state.flags.salt_saw_accident && g.state.journal.some((j) => j.text.includes('霜上沒有腳印'))) && guard < 200) {
    g.doActivity('salt');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.salt_saw_accident === true, '斷繩事件一直沒出現');
  assert(g.state.journal.some((j) => j.text.includes('霜上沒有腳印')), '井邊的人一直沒出現');
});

console.log('\n[15] 鹽井木牌');
check('連續五日算一結：多給三文，炭痕歸零重記', () => {
  const g = makeGame(memoryStorage(), 11223);
  drain(g);
  g.state.flags.salt_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const before = g.state.player.money;

  for (let i = 0; i < 5; i += 1) {
    g.doActivity('salt');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
  }
  assert(g.state.flags.salt_settled === 1, '五日滿沒有結算，settled=' + g.state.flags.salt_settled);
  assert(g.state.flags.salt_cycle === 0, '結算之後炭痕沒有歸零，cycle=' + g.state.flags.salt_cycle);
  assert(g.state.player.money - before === 38, '五日應得 5×7+3=38 文，實際 ' + (g.state.player.money - before));
});

check('中間隔了兩日以上，炭痕會被劃掉重記', () => {
  const g = makeGame(memoryStorage(), 33445);
  drain(g);
  g.state.flags.salt_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  g.doActivity('salt'); // cycle 1
  if (g.state.mode === 'story') drain(g);
  g.doActivity('labor');
  if (g.state.mode === 'story') drain(g);
  g.doActivity('labor');
  if (g.state.mode === 'story') drain(g);
  g.doActivity('salt');
  const log = (g.state.lastLog || []).join(' ');
  if (g.state.mode === 'story') drain(g);

  assert(g.state.flags.salt_settled !== 1, '斷了卻照樣結算');
  assert(g.state.flags.salt_cycle === 1, '中斷之後炭痕應該重記為 1，實際 ' + g.state.flags.salt_cycle);
});

check('做滿五日之後，班頭才會叫名字', () => {
  const evt = events.events.find((e) => e.id === 'salt_named');
  assert(evt, '找不到 salt_named 事件');
  const g = makeGame(memoryStorage(), 55667);
  drain(g);
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒結算就有點名事件');
  g.state.flags.salt_unlocked = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  let guard = 0;
  while (!g.state.flags.salt_named && guard < 40) {
    g.doActivity('salt');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.salt_named === true, '做了 ' + guard + ' 日也沒被叫名字');
  assert(g.state.player.fame >= 1, '點名沒有加聲望');
});

check('斷指的鹽工第二次見面，會給一條布（氣血上限 +3）', () => {
  const g = makeGame(memoryStorage(), 77889);
  drain(g);
  g.state.flags.salt_unlocked = true;
  g.state.flags.salt_hand_met = true;
  g.state.flags.salt_cycle = 4;
  g.state.flags.salt_settled = 1;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const hpMaxBefore = g.state.player.hpMax;

  let guard = 0;
  while (!g.state.flags.salt_hand_helped && guard < 60) {
    g.doActivity('salt');
    if (g.state.mode === 'story') drain(g);
    g.state.player.hp = g.state.player.hpMax;
    guard += 1;
  }
  assert(g.state.flags.salt_hand_helped === true, '做了 ' + guard + ' 日也沒收到布');
  assert(g.state.player.hpMax === hpMaxBefore + 3, '沒有加上 3 點氣血上限');
});

console.log('\n[16] 殘卷第三層：印');
check('悟性 ≥ 12 且持殘卷，才會在燈下看見那點紅', () => {
  const evt = events.events.find((e) => e.id === 'scroll_seal');
  assert(evt, '找不到 scroll_seal 事件');
  const g = makeGame(memoryStorage(), 47281);
  drain(g);
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒殘卷就看到印');
  g.state.flags.has_scroll = true;
  g.state.player.insight = 11;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '悟性不足就看到印');
  g.state.player.insight = 12;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '條件齊了仍看不到印');

  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let guard = 0;
  while (!g.state.flags.seal_seen && guard < 100) {
    g.doActivity('meditate');
    if (g.state.mode === 'story') drain(g);
    guard += 1;
  }
  assert(g.state.flags.seal_seen === true, '打坐 ' + guard + ' 夜也沒看見印');
});

check('問印：走到刻章攤，問完留下 seal_asked；不問可下次再來', () => {
  const g = makeGame(memoryStorage(), 58392);
  drain(g);
  assert(!g.activityList().find((a) => a.id === 'ask_seal').enabled, '沒看見印就能去問');
  g.state.flags.seal_seen = true;
  g.state.player.money = 50;
  assert(g.activityList().find((a) => a.id === 'ask_seal').enabled, '看見印卻不能去問');

  g.doActivity('ask_seal');
  assert(g.state.flags.seal_asked !== true, '剛到攤前就記了問過');
  const back = g.view().choices.find((c) => c.id === 'seal_take_back');
  assert(back, '刻章攤沒有「把紙收回來」');
  g.choose('seal_take_back');
  drain(g);
  assert(g.state.flags.seal_asked !== true, '收回紙也算問過了');
  assert(g.activityList().find((a) => a.id === 'ask_seal').enabled, '收回紙之後不能再去');

  g.doActivity('ask_seal');
  g.choose('seal_ask');
  g.choose('seal_honest');
  drain(g);
  assert(g.state.flags.seal_asked === true, '問完沒有留下 seal_asked');
  assert(g.state.player.insight >= 2, '問印沒有加悟性');
});

check('藥攤外鄉人看印：要問過刻章的、也被他認過，才會說「蓋在名字上」', () => {
  const evt = events.events.find((e) => e.id === 'seal_stranger');
  assert(evt, '找不到 seal_stranger 事件');
  const g = makeGame(memoryStorage(), 69123);
  drain(g);
  g.state.flags.seal_asked = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '藥攤還沒認人就會講印');
  g.state.flags.yaotan_known = true;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '條件齊了仍不講印');

  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let guard = 0;
  while (!g.state.flags.seal_stranger_read && guard < 120) {
    g.doActivity('market');
    if (g.state.mode === 'story') drain(g);
    guard += 1;
  }
  assert(g.state.flags.seal_stranger_read === true, '趕了 ' + guard + ' 次集也沒講');
  assert(g.state.journal.some((j) => j.text.includes('蓋在名字上') || j.text.includes('名字給人寫')), '沒有留下那句話');
});

console.log('\n[17] 名字');
check('看見印之後，村口才會有人擺紙等名字', () => {
  const evt = events.events.find((e) => e.id === 'name_offer');
  assert(evt, '找不到 name_offer 事件');
  const g = makeGame(memoryStorage(), 31415);
  drain(g);
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒看見印就有人來買名字');
  g.state.flags.seal_seen = true;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '看見印了卻沒人來');
});

check('寫下名字：三十文、聲望 +5，且不可撤回', () => {
  const g = makeGame(memoryStorage(), 27182);
  drain(g);
  g.state.flags.seal_seen = true;
  g.state.player.money = 8;
  g.state.player.fame = 0;

  let guard = 0;
  let moneyBefore = 0;
  let fameBefore = 0;
  while (!g.state.flags.name_signed && guard < 80) {
    g.doActivity('labor');
    if (g.state.mode === 'story') {
      const view = g.view();
      const write = view.choices.find((c) => c.id === 'name_write');
      if (write) {
        moneyBefore = g.state.player.money;
        fameBefore = g.state.player.fame;
        g.choose('name_write');
        drain(g);
        break;
      }
      drain(g);
    }
    guard += 1;
  }
  assert(g.state.flags.name_signed === true, '走了 ' + guard + ' 日也沒遇到擺紙的人');
  assert(g.state.player.money - moneyBefore === 30, '寫名字應得 30 文，實際 ' + (g.state.player.money - moneyBefore));
  assert(g.state.player.fame - fameBefore === 5, '寫名字應加 5 聲望，實際 ' + (g.state.player.fame - fameBefore));
});

check('名字寫走之後，班頭只認紙上的押，不再叫名字', () => {
  const evt = events.events.find((e) => e.id === 'salt_named');
  const g = makeGame(memoryStorage(), 16180);
  drain(g);
  g.state.flags.salt_settled = 1;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '結算後本該點名');
  g.state.flags.name_signed = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '名字賣了還被叫名字');
});

check('紙上的日子：冬季會來點名，不去掉聲望', () => {
  const evt = events.events.find((e) => e.id === 'name_summon');
  assert(evt, '找不到 name_summon 事件');
  const g = makeGame(memoryStorage(), 14142);
  drain(g);
  g.state.season = '秋';
  g.state.flags.name_signed = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '秋天就來點名');
  g.state.season = '冬';
  g.state.day = 100;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '冬天不來點名');

  g.state.player.fame = 6;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  let guard = 0;
  let fameBefore = 0;
  while (!g.state.flags.name_summon_day && guard < 80) {
    g.doActivity('labor');
    if (g.state.mode === 'story') {
      const view = g.view();
      const skip = view.choices.find((c) => c.id === 'summon_skip');
      if (skip) {
        fameBefore = g.state.player.fame;
        g.choose('summon_skip');
        drain(g);
        break;
      }
      drain(g);
    }
    guard += 1;
  }
  assert(g.state.flags.name_summon_day, '冬天 ' + guard + ' 日也沒來點名');
  assert(g.state.player.fame - fameBefore === -2, '不去應扣 2 聲望，實際 ' + (g.state.player.fame - fameBefore));
});

console.log('\n[18] 青石鎮白天');
check('第一次走青石鎮會記下 town_day，之後改用「再去青石鎮」', () => {
  const g = makeGame(memoryStorage(), 20261);
  drain(g);
  const first = g.activityList().find((a) => a.id === 'town_first');
  const again = g.activityList().find((a) => a.id === 'town_go');
  assert(first.enabled === true, '新檔不能去青石鎮');
  assert(again.enabled === false, '沒去過就能「再去」');

  const money = g.state.player.money = 20;
  g.doActivity('town_first');
  const view = g.view();
  assert(view.scene.includes('青石鎮'), '沒有進到青石鎮的節點，scene=' + view.scene);
  assert(view.choices.length === 4, '第一天該有四處去處，實際 ' + view.choices.length);
  assert(g.state.player.money === money - 2, '車腳錢沒有扣兩文');

  const rice = view.choices.find((c) => c.id === 'town_rice_go');
  g.choose(rice.id);
  assert(g.view().scene.includes('米行'), '沒有進米行');
  drain(g);
  assert(g.state.flags.town_day === true, '走完沒有記下 town_day');
  assert(g.activityList().find((a) => a.id === 'town_first').enabled === false, '去過之後「走一趟」還在');
  assert(g.activityList().find((a) => a.id === 'town_go').enabled === true, '去過之後不能「再去」');
});

check('再去青石鎮：街上可以挑米行／藥鋪／鏢局分號，一次走一處', () => {
  const g = makeGame(memoryStorage(), 30313);
  drain(g);
  g.state.flags.town_day = true;
  g.state.player.money = 50;
  g.doActivity('town_go');
  const hub = g.view();
  const ids = hub.choices.map((c) => c.id);
  ['hub_rice', 'hub_med', 'hub_post'].forEach((id) => {
    assert(ids.includes(id), '街口少了 ' + id);
  });

  g.choose('hub_med');
  assert(g.view().scene.includes('藥鋪'), '沒有進藥鋪');
  const buy = g.view().choices.find((c) => c.id === 'med_buy');
  assert(buy, '藥鋪沒有抓藥的選項');
  g.choose('med_buy');
  assert(g.state.flags.has_medicine === true, '抓藥沒有留下 has_medicine');
  drain(g);
  assert(g.state.mode === 'free', '逛完一處沒有回到日常');
});

check('鏢局分號問北路，留下 post_known', () => {
  const g = makeGame(memoryStorage(), 40417);
  drain(g);
  g.state.flags.town_day = true;
  g.doActivity('town_go');
  g.choose('hub_post');
  const ask = g.view().choices.find((c) => c.id === 'post_ask');
  assert(ask, '鏢局分號沒有問北路的選項');
  g.choose('post_ask');
  drain(g);
  assert(g.state.flags.post_known === true, '沒有留下 post_known');
});

check('藥鋪瞎子：第二次搭脈只收三文，且記得你', () => {
  const g = makeGame(memoryStorage(), 51023);
  drain(g);
  g.state.flags.town_day = true;
  g.state.player.money = 50;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 500;

  g.doActivity('town_go');
  g.choose('hub_med');
  const first = g.view().choices.find((c) => c.id === 'med_ask');
  assert(first, '第一次問病沒有選項');
  g.choose('med_ask');
  drain(g);
  assert(g.state.flags.med_met === true, '第一次問病沒有留下 med_met');

  g.state.flags.town_day = true;
  g.doActivity('town_go');
  g.choose('hub_med');
  const again = g.view().choices.find((c) => c.id === 'med_ask_again');
  assert(again, '第二次沒有「再讓他搭一次脈」');
  const money = g.state.player.money;
  g.choose('med_ask_again');
  drain(g);
  assert(money - g.state.player.money === 3, '第二次問病沒有只收三文');
});

check('米行的米：買了之後冬天歇一日多回四點氣血', () => {
  const g = makeGame(memoryStorage(), 62031);
  drain(g);
  g.state.flags.town_day = true;
  g.state.player.money = 50;
  g.doActivity('town_go');
  g.choose('hub_rice');
  g.choose('rice_buy');
  drain(g);
  assert(g.state.flags.has_rice === true, '買米沒有留下 has_rice');

  g.state.player.hpMax = 999999;
  g.state.player.hp = 500;
  g.state.season = '冬';
  g.state.day = 100;
  const before = g.state.player.hp;
  g.doActivity('rest');
  const gain = g.state.player.hp - before;
  assert(gain >= 14, '冬天有米只回了 ' + gain + ' 點，應為 14');

  const g2 = makeGame(memoryStorage(), 73042);
  drain(g2);
  g2.state.player.hpMax = 999999;
  g2.state.player.hp = 500;
  g2.state.season = '冬';
  g2.state.day = 100;
  const before2 = g2.state.player.hp;
  g2.doActivity('rest');
  assert(g2.state.player.hp - before2 === 10, '沒有米卻回了 ' + (g2.state.player.hp - before2) + ' 點');
});

check('牆上的告示：讀完留下 notice_read，與「書名畫押」互相照應', () => {
  const g = makeGame(memoryStorage(), 84053);
  drain(g);
  g.state.flags.town_day = true;
  g.doActivity('town_go');
  const hub = g.view();
  assert(hub.choices.some((c) => c.id === 'hub_notice'), '街上沒有看告示的選項');
  g.choose('hub_notice');
  const read = g.view().choices.find((c) => c.id === 'notice_read');
  assert(read, '告示沒有看完小字的選項');
  g.choose('notice_read');
  drain(g);
  assert(g.state.flags.notice_read === true, '讀完沒有留下 notice_read');
  assert(g.state.journal.some((j) => j.text.includes('書名畫押')), '沒有留下告示那行小字');
});

console.log('\n[19] 半山觀：由凡人走到融合');

/** 反覆閉關，直到破境成功或次數用盡。 */
function breakthrough(g, choiceId, target, budget = 40) {
  for (let i = 0; i < budget; i += 1) {
    if (g.state.mode === 'story') drain(g);
    if (g.state.player.realm === target) return true;
    g.doActivity('sect_break');
    const ids = g.view().choices.map((c) => c.id);
    if (!ids.includes(choiceId)) {
      drain(g);
      return false;
    }
    g.choose(choiceId);
    drain(g);
  }
  return g.state.player.realm === target;
}

check('讀過告示才上得去半山觀；入觀當夜第一次感到熱', () => {
  const g = makeGame(memoryStorage(), 20261214);
  drain(g);
  assert(g.state.player.exp === 0, '新檔真氣不該有值');
  assert(g.activityList().find((a) => a.id === 'sect_join').enabled === false, '沒讀告示就能上山');
  assert(g.activityList().find((a) => a.id === 'sect_sit').enabled === false, '沒入觀就能打坐');

  g.state.flags.notice_read = true;
  assert(g.activityList().find((a) => a.id === 'sect_join').enabled === true, '讀了告示仍上不去');

  g.doActivity('sect_join');
  assert(g.view().scene.includes('觀門'), '沒有到觀門，scene=' + g.view().scene);
  drain(g);
  assert(g.state.flags.sect_joined === true, '沒有留下 sect_joined');
  assert(g.state.player.exp === 6, '第一夜應得 6 點真氣，實際 ' + g.state.player.exp);
  assert(g.state.player.realm.includes('凡人'), '入觀就改境界不對：' + g.state.player.realm);
  assert(g.activityList().find((a) => a.id === 'sect_sit').enabled === true, '入觀後不能打坐');
  assert(g.state.journal.some((j) => j.text.includes('腰後有一點熱')), '沒有寫進見聞');
});

check('觀中打坐：一日 4 點真氣、2 點氣血', () => {
  const g = makeGame(memoryStorage(), 20261215);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 50;
  const exp = g.state.player.exp;
  const hp = g.state.player.hp;
  g.doActivity('sect_sit');
  if (g.state.mode === 'story') drain(g);
  assert(g.state.player.exp - exp === 4, '打坐真氣不對：' + (g.state.player.exp - exp));
  assert(hp - g.state.player.hp === 2, '打坐氣血消耗不對：' + (hp - g.state.player.hp));
});

check('三關依次可破：凡人 → 筑基 → 开光 → 融合', () => {
  const g = makeGame(memoryStorage(), 20261216);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const hpMax0 = g.state.player.hpMax;
  const insight0 = g.state.player.insight;

  assert(g.activityList().find((a) => a.id === 'sect_break').enabled === false, '真氣不足就能閉關');

  g.state.player.exp = 40;
  assert(g.activityList().find((a) => a.id === 'sect_break').enabled === true, '真氣夠了還不能閉關');
  assert(breakthrough(g, 'break_zhuji', '筑基'), '七日沒能筑基，停在 ' + g.state.player.realm);
  assert(g.state.flags.realm_zhuji === true, '沒有留下 realm_zhuji');
  assert(g.state.player.hpMax - hpMax0 === 20, '筑基氣血上限不對：+' + (g.state.player.hpMax - hpMax0));

  g.state.player.exp = 120;
  assert(breakthrough(g, 'break_kaiguang', '开光'), '三夜沒能开光，停在 ' + g.state.player.realm);
  assert(g.state.flags.realm_kaiguang === true, '沒有留下 realm_kaiguang');
  assert(g.state.player.hpMax - hpMax0 === 50, '开光氣血上限不對：+' + (g.state.player.hpMax - hpMax0));

  g.state.player.exp = 300;
  assert(breakthrough(g, 'break_ronghe', '融合'), '一夜沒能融合，停在 ' + g.state.player.realm);
  assert(g.state.flags.realm_ronghe === true, '沒有留下 realm_ronghe');
  assert(g.state.flags.fusion_done === true, '沒有走完融合的收束節點');
  assert(g.state.player.hpMax - hpMax0 === 100, '融合氣血上限不對：+' + (g.state.player.hpMax - hpMax0));
  assert(g.state.player.insight - insight0 >= 7, '悟性沒有隨破境成長：' + (g.state.player.insight - insight0));
  assert(g.state.journal.some((j) => j.text.includes('氣與身合')), '見聞沒有記下融合');
  assert(g.activityList().find((a) => a.id === 'sect_break').enabled === true, '融合之後閉關按鈕該留著（還通往心动）');
  g.doActivity('sect_break');
  assert(!g.view().choices.map((c) => c.id).includes('break_xindong'), '沒心跳就能心动');
  drain(g);
});

check('境界不夠時不能越級閉關', () => {
  const g = makeGame(memoryStorage(), 20261217);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.exp = 300;
  g.doActivity('sect_break');
  const ids = g.view().choices.map((c) => c.id);
  assert(ids.includes('break_zhuji'), '凡人時沒有筑基那條路');
  assert(!ids.includes('break_kaiguang'), '凡人就能直接开光');
  assert(!ids.includes('break_ronghe'), '凡人就能直接融合');
  drain(g);
});

check('存讀檔保留真氣與境界', () => {
  const store = memoryStorage();
  const g = makeGame(store, 20261218);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.exp = 137;
  g.state.player.realm = '筑基';
  g.state.player.hpMax = 120;
  g.state.flags.realm_zhuji = true;
  g.save();

  const g2 = new Game({ dialogue, events, storage: store });
  assert(g2.load().ok, '讀檔失敗');
  assert(g2.state.player.exp === 137, '真氣沒有還原：' + g2.state.player.exp);
  assert(g2.state.player.realm === '筑基', '境界沒有還原：' + g2.state.player.realm);
  assert(g2.activityList().find((a) => a.id === 'sect_sit').enabled === true, '讀檔後不能打坐');
});

console.log('\n[20] 心动：真氣 800、悟性 20、一夜的心跳');

check('心跳事件只在融合之後出現，且只寫一次', () => {
  const evt = events.events.find((e) => e.id === 'heart_night');
  assert(evt, '找不到 heart_night 事件');
  const g = makeGame(memoryStorage(), 20261219);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '开光';
  assert(testExpr(evt.expr, g.state, g.rng) === false, '开光就開始心跳');
  g.state.player.realm = '融合';
  assert(testExpr(evt.expr, g.state, g.rng) === true, '融合之後不心跳');
  g.state.flags.heart_night = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '心跳過一次還在心跳');

  // 走一遍事件節點，確認會寫進 flags 與見聞
  const g2 = makeGame(memoryStorage(), 20261220);
  drain(g2);
  g2.state.flags.sect_joined = true;
  g2.state.player.realm = '融合';
  g2._enter('heart_night_1', true);
  drain(g2);
  assert(g2.state.flags.heart_night === true, '走完心跳節點沒有留下 heart_night');
  assert(g2.state.journal.some((j) => j.text.includes('跳了七下')), '見聞沒有記下心跳');
});

check('心动三條件缺一不可', () => {
  const g = makeGame(memoryStorage(), 20261221);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '融合';
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  g.state.player.exp = 800;

  g.state.player.insight = 15;
  g.state.flags.heart_night = true;
  g.doActivity('sect_break');
  let ids = g.view().choices.map((c) => c.id);
  assert(!ids.includes('break_xindong'), '悟性不足就能心动');
  drain(g);

  g.state.player.insight = 20;
  g.state.flags.heart_night = false;
  g.doActivity('sect_break');
  ids = g.view().choices.map((c) => c.id);
  assert(!ids.includes('break_xindong'), '沒有心跳之夜就能心动');
  drain(g);

  g.state.flags.heart_night = true;
  g.doActivity('sect_break');
  ids = g.view().choices.map((c) => c.id);
  assert(ids.includes('break_xindong'), '三條件齊了卻沒有心動那條路');
  drain(g);
});

check('心跳之夜可破心动：氣血上限 +80，旗標與見聞齊備', () => {
  const g = makeGame(memoryStorage(), 20261222);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.flags.heart_night = true;
  g.state.player.realm = '融合';
  g.state.player.exp = 800;
  g.state.player.insight = 20;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const hpMax0 = g.state.player.hpMax;

  assert(g.activityList().find((a) => a.id === 'sect_break').enabled === true, '融合真氣滿了卻不能閉關');
  assert(breakthrough(g, 'break_xindong', '心动'), '心跳之夜沒能心动，停在 ' + g.state.player.realm);
  assert(g.state.flags.realm_xindong === true, '沒有留下 realm_xindong');
  assert(g.state.flags.xindong_done === true, '沒有走完心动的收束節點');
  assert(g.state.player.hpMax - hpMax0 === 80, '心动氣血上限不對：+' + (g.state.player.hpMax - hpMax0));
  assert(g.state.journal.some((j) => j.text.includes('心動') || j.text.includes('心动')), '見聞沒有記下心动');
  // 心动之後境界階梯還在（灵寂），但不能再破一次心动。
  g.doActivity('sect_break');
  const after = g.view().choices.map((c) => c.id);
  assert(!after.includes('break_xindong'), '心动之後還能再破心动');
  drain(g);
});

console.log('\n[21] 心动之后：眼睛看得见的东西');

check('三則「看見」的事件只在心动之後出現', () => {
  const byId = (id) => {
    const evt = events.events.find((e) => e.id === id);
    assert(evt, '找不到事件 ' + id);
    return evt;
  };
  const g = makeGame(memoryStorage(), 20261223);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '融合';
  assert(testExpr(byId('eyes_light').expr, g.state, g.rng) === false, '融合就看見阿礫身上的光');
  g.state.player.realm = '心动';
  assert(testExpr(byId('eyes_light').expr, g.state, g.rng) === true, '心动卻看不見光');
  g.state.flags.eyes_light = true;
  assert(testExpr(byId('eyes_light').expr, g.state, g.rng) === false, '同一個光看兩次');
});

check('井邊那線光：問玄靜會多一句「那是他的氣」', () => {
  const g = makeGame(memoryStorage(), 20261224);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '心动';
  const insight = g.state.player.insight;
  g._enter('eyes_light_1', true);
  assert(g.state.flags.eyes_light === true, '沒有留下 eyes_light');
  assert(g.state.player.insight - insight === 1, '看見光沒有加悟性');
  g.choose('light_ask');
  assert(g.view().lines.some((l) => l.includes('那是他的氣')), '玄靜沒有那句解釋');
  drain(g);
  assert(g.state.journal.some((j) => j.text.includes('後頸')), '見聞沒有記下那線光');
});

check('胸口那團灰：說一句，換一聲咳少', () => {
  const g = makeGame(memoryStorage(), 20261225);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '心动';
  const fame = g.state.player.fame;
  g._enter('eyes_sick_1', true);
  g.choose('sick_tell');
  drain(g);
  assert(g.state.player.fame - fame === 1, '關照一句沒有加聲望');
  assert(g.state.journal.some((j) => j.text.includes('三個雞蛋')), '見聞沒有記下後續');
});

check('一點光都沒有：問了拿悟性，不說才留下 eyes_hold', () => {
  const g = makeGame(memoryStorage(), 20261226);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '心动';
  g.state.flags.realm_xindong = true;

  const insight = g.state.player.insight;
  g._enter('eyes_hold_1', true);
  g.choose('hold_ask');
  drain(g);
  assert(g.state.flags.eyes_hold !== true, '問了反而算守住');
  assert(g.state.player.insight - insight === 1, '問玄靜沒有加悟性');

  // 事件不是 once：問過之後仍會再遇上，這一次可以不說
  const evt = events.events.find((e) => e.id === 'eyes_hold');
  assert(testExpr(evt.expr, g.state, g.rng) === true, '問過之後就再也遇不上玄靜');
  g._enter('eyes_hold_1', true);
  g.choose('hold_silent');
  drain(g);
  assert(g.state.flags.eyes_hold === true, '什麼也沒說卻沒留下 eyes_hold');
  assert(testExpr(evt.expr, g.state, g.rng) === false, '守住之後還在遇上');
});

check('境界越高，打坐一日漲得越多：融合 +7、心动 +8', () => {
  const mk = (realm, seed) => {
    const g = makeGame(memoryStorage(), seed);
    drain(g);
    g.state.flags.sect_joined = true;
    g.state.player.realm = realm;
    g.state.player.hpMax = 999999;
    g.state.player.hp = 999999;
    return g;
  };
  const fused = mk('融合', 20261227);
  const e1 = fused.state.player.exp;
  fused.doActivity('sect_sit');
  if (fused.state.mode === 'story') drain(fused);
  assert(fused.state.player.exp - e1 === 7, '融合打坐該 +7，實際 +' + (fused.state.player.exp - e1));

  const heart = mk('心动', 20261228);
  const e2 = heart.state.player.exp;
  heart.doActivity('sect_sit');
  if (heart.state.mode === 'story') drain(heart);
  assert(heart.state.player.exp - e2 === 8, '心动打坐該 +8，實際 +' + (heart.state.player.exp - e2));
});

console.log('\n[22] 灵寂：真氣 1500、悟性 30、守住不看');

check('灵寂三條件缺一不可', () => {
  const g = makeGame(memoryStorage(), 20261229);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.player.realm = '心动';
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  g.state.player.exp = 1500;
  g.state.player.insight = 30;
  g.state.flags.eyes_hold = true;

  const look = () => {
    g.doActivity('sect_break');
    const ids = g.view().choices.map((c) => c.id);
    drain(g);
    return ids;
  };

  g.state.player.exp = 1499;
  assert(!look().includes('break_lingji'), '真氣不足就能灵寂');
  g.state.player.exp = 1500;
  g.state.player.insight = 29;
  assert(!look().includes('break_lingji'), '悟性不足就能灵寂');
  g.state.player.insight = 30;
  g.state.flags.eyes_hold = false;
  assert(!look().includes('break_lingji'), '沒守住不看就能灵寂');
  g.state.flags.eyes_hold = true;
  assert(look().includes('break_lingji'), '三條件齊了卻沒有灵寂那條路');
});

check('灵寂可破：氣血上限 +120，玄靜下山', () => {
  const g = makeGame(memoryStorage(), 20261230);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.flags.eyes_hold = true;
  g.state.player.realm = '心动';
  g.state.player.exp = 1500;
  g.state.player.insight = 30;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const hpMax0 = g.state.player.hpMax;

  assert(breakthrough(g, 'break_lingji', '灵寂', 60), '往裡沉了一夜也沒灵寂，停在 ' + g.state.player.realm);
  assert(g.state.flags.realm_lingji === true, '沒有留下 realm_lingji');
  assert(g.state.flags.lingji_done === true, '沒有走完灵寂的收束節點');
  assert(g.state.player.hpMax - hpMax0 === 120, '灵寂氣血上限不對：+' + (g.state.player.hpMax - hpMax0));
  assert(g.state.journal.some((j) => j.text.includes('下山')), '見聞沒有記下玄靜下山');
  assert(g.activityList().find((a) => a.id === 'sect_break').enabled === false, '灵寂之後還能閉關');
});

console.log('\n[22] 熱病：會死人的那一章');

check('熱病只在第 20 日之後來一次，並記下起病那日', () => {
  const evt = events.events.find((e) => e.id === 'plague');
  assert(evt, '找不到熱病事件');
  assert(evt.once === true, '熱病不是一次性事件');
  assert(evt.expr.includes('day >= 20'), '熱病沒有天數門檻');
  assert(evt.expr.includes('plague_done'), '熱病沒有收尾旗標');

  const g = makeGame(memoryStorage(), 20270101);
  drain(g);
  g.state.day = 25;
  g.state.season = '冬';
  g._enter('plague_1', true);
  assert(g.state.flags.plague_day === 25, '沒有記下起病日：' + g.state.flags.plague_day);
  assert(g.view().choices.length === 3, '起病節點應有三條路');
  assert(g.state.journal.some((j) => j.text.includes('熱病')), '見聞沒有記下熱病');
});

check('熱病：上山求方 → 鹽井絞一日繩 → 三日後退病', () => {
  const g = makeGame(memoryStorage(), 20270102);
  drain(g);
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  g._enter('plague_1', true);
  const hpMax0 = g.state.player.hpMax;
  const fame0 = g.state.player.fame;
  const day0 = g.state.day;

  g.choose('plague_up');
  assert(g.state.nodeId === 'plague_master', '上山沒有到玄靜那裡');
  g.choose('plague_go_salt');
  assert(g.state.nodeId === 'plague_salt', '沒有到鹽井');
  const hp1 = g.state.player.hp;
  g.choose('plague_salt_work');
  assert(g.state.nodeId === 'plague_cure', '絞完繩沒有回到村裡煎藥');
  assert(hp1 - g.state.player.hp === 8, '絞一日繩的氣血代價不對：' + (hp1 - g.state.player.hp));
  assert(g.state.flags.plague_saved === true, '沒有留下 plague_saved');
  assert(g.state.flags.plague_done === true, '沒有收尾 plague_done');
  assert(g.state.player.fame - fame0 === 4, '救人聲望不對：+' + (g.state.player.fame - fame0));
  assert(g.state.player.hpMax - hpMax0 === 3, '布鞋沒有加上限：+' + (g.state.player.hpMax - hpMax0));
  assert(g.state.day - day0 === 2, '煎藥三日沒有跳過兩日：+' + (g.state.day - day0));
  assert(g.state.journal.some((j) => j.text.includes('布鞋')), '見聞沒有記下那雙布鞋');
  g.advance();
  assert(g.state.mode === 'free', '退病之後沒有回到日常');
});

check('熱病：錢不夠時藥鋪肯賒，欠十二文', () => {
  const g = makeGame(memoryStorage(), 20270103);
  drain(g);
  g.state.player.money = 3;
  g._enter('plague_1', true);
  g.choose('plague_town');
  const ids = g.view().choices.map((c) => c.id);
  assert(!ids.includes('plague_town_pay'), '只有三文也能付十二文');
  assert(ids.includes('plague_town_owe'), '錢不夠時沒有賒帳那條');
  g.choose('plague_town_owe');
  assert(g.state.flags.owed_med === true, '沒有欠下藥錢');
  assert(g.state.player.money === 3, '賒帳不該扣錢');
  assert(g.state.flags.plague_saved === true, '賒了藥卻沒救回人');
});

check('熱病：拖過三日，阿婆死，舊的阿婆事件不再出現', () => {
  const g = makeGame(memoryStorage(), 20270104);
  drain(g);
  g.state.player.insight = 5;
  g._enter('plague_1', true);
  const day0 = g.state.day;
  g.choose('plague_wait');
  assert(g.state.day - day0 === 1, '拖一日沒有跳日');
  g.choose('plague_wait_stop');
  assert(g.state.nodeId === 'plague_late', '放棄之後沒有到阿婆門口');
  assert(g.state.flags.granny_dead === true, '沒有留下 granny_dead');
  assert(g.state.flags.plague_done === true, '放棄之後沒有收尾');
  assert(g.state.flags.plague_saved !== true, '死了人卻記成救回來了');
  assert(g.state.player.insight === 10, '阿婆的死沒有換成悟性：' + g.state.player.insight);
  const granny = events.events.find((e) => e.id === 'granny');
  assert(granny.expr && granny.expr.includes('granny_dead'), '阿婆死後，舊的阿婆事件還會再來');
});

console.log('\n[23] 灵寂之后：觀裡只剩兩個人');

check('玄靜下山後才出現「觀裡只剩兩個人」，走完留下 sect_solo', () => {
  const g = makeGame(memoryStorage(), 20261231);
  drain(g);
  g.state.flags.sect_joined = true;
  assert(g.activityList().find((a) => a.id === 'sect_solo').enabled === false, '玄靜還在就能只剩兩個人');

  g.state.flags.lingji_done = true;
  assert(g.activityList().find((a) => a.id === 'sect_solo').enabled === true, '玄靜下山了卻沒有這一天');

  const hpMax0 = g.state.player.hpMax;
  g.doActivity('sect_solo');
  assert(g.view().lines.some((l) => l.includes('你會走嗎')), '阿礫沒有問那句');
  g.choose('solo_stay');
  drain(g);
  assert(g.state.flags.sect_solo === true, '沒有留下 sect_solo');
  assert(g.state.player.hpMax - hpMax0 === 10, '留下的氣血上限不對：+' + (g.state.player.hpMax - hpMax0));
  assert(g.activityList().find((a) => a.id === 'sect_solo').enabled === false, '這段能重複走');
});

check('上山的人：要 sect_solo 之後才會來，給一碗水加聲望', () => {
  const evt = events.events.find((e) => e.id === 'pilgrim');
  assert(evt, '找不到 pilgrim 事件');
  const g = makeGame(memoryStorage(), 20270101);
  drain(g);
  g.state.flags.sect_joined = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '還沒一個人守觀就有人上山');
  g.state.flags.sect_solo = true;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '一個人守觀卻沒人上山');

  const fame = g.state.player.fame;
  g._enter('pilgrim_1', true);
  g.choose('pilgrim_water');
  drain(g);
  assert(g.state.player.fame - fame === 2, '打一碗水沒有加聲望');
  assert(g.state.journal.some((j) => j.text.includes('兩個餅')), '見聞沒有記下兩個餅');
});

console.log('\n[23] 賒的那十二文：換成一件要跑完的事');

check('欠著藥錢，青石鎮藥鋪才多出那條路', () => {
  const g = makeGame(memoryStorage(), 20270201);
  drain(g);
  g.state.flags.town_day = true;
  g._enter('town_hub', true);
  assert(!g.view().choices.some((c) => c.id === 'hub_debt'), '沒欠錢也能去說帳');

  g.state.flags.owed_med = true;
  g._enter('town_hub', true);
  assert(g.view().choices.some((c) => c.id === 'hub_debt'), '欠了錢卻沒有說帳那條');

  g.state.flags.debt_favor_done = true;
  g._enter('town_hub', true);
  assert(!g.view().choices.some((c) => c.id === 'hub_debt'), '帳處理完了還一直提');
});

check('有錢就還：十二文清帳，不走人情', () => {
  const g = makeGame(memoryStorage(), 20270202);
  drain(g);
  g.state.flags.owed_med = true;
  g.state.player.money = 20;
  g._enter('debt_1', true);
  g.choose('debt_pay');
  assert(g.state.flags.owed_med === false, '還了錢帳還在');
  assert(g.state.flags.debt_paid === true, '沒有留下 debt_paid');
  assert(g.state.player.money === 8, '還錢金額不對：' + g.state.player.money);
  assert(g.state.flags.debt_delivered !== true, '還了錢卻還是送了罐子');
});

check('送罐上山：帳清了，還知道瞎子從前在鹽井', () => {
  const g = makeGame(memoryStorage(), 20270203);
  drain(g);
  g.state.flags.owed_med = true;
  g.state.player.insight = 5;
  const fame0 = g.state.player.fame;

  g._enter('debt_1', true);
  g.choose('debt_ask');
  assert(g.state.nodeId === 'debt_2', '沒有拿到那個陶罐');
  g.choose('debt_what');
  assert(g.state.nodeId === 'debt_3', '問了裡面是什麼卻沒有下文');
  g.choose('debt_take2');
  assert(g.state.nodeId === 'debt_hill', '接了罐子卻沒上山');
  g.choose('debt_ask_past');
  assert(g.state.nodeId === 'debt_hill_2', '沒有問到井繩那天');
  assert(g.state.flags.debt_delivered === true, '罐子沒有送到');
  assert(g.state.player.insight === 7, '問出舊事沒有加悟性：' + g.state.player.insight);
  g.choose('debt_back_ask');
  assert(g.state.nodeId === 'debt_back', '沒有回藥鋪');
  assert(g.state.flags.owed_med === false, '帳沒清');
  assert(g.state.flags.debt_paid === true, '沒有留下 debt_paid');
  assert(g.state.player.fame - fame0 === 2, '回話的聲望不對：+' + (g.state.player.fame - fame0));
  assert(g.state.journal.some((j) => j.text.includes('帳清了')), '見聞沒有記下帳清了');
  g.advance();
});

check('不接這個忙：帳留著，事情不再來', () => {
  const g = makeGame(memoryStorage(), 20270204);
  drain(g);
  g.state.flags.owed_med = true;
  g._enter('debt_1', true);
  g.choose('debt_leave');
  assert(g.state.nodeId === 'debt_refuse', '拒絕之後沒有收尾');
  assert(g.state.flags.debt_refused === true, '沒有留下 debt_refused');
  assert(g.state.flags.debt_favor_done === true, '拒絕之後事情還會再來');
  assert(g.state.flags.owed_med === true, '帳不該被清掉');
});

console.log('\n[24] 賬本上別的名字：替別人背東西');

const openLedger = (g) => {
  g.state.flags.town_day = true;
  g.state.flags.debt_paid = true;
  g._enter('town_med', true);
  return g.view().choices.map((c) => c.id);
};

check('帳沒清就沒有賬本那條；清了才出現', () => {
  const g = makeGame(memoryStorage(), 20270301);
  drain(g);
  g.state.flags.town_day = true;
  g._enter('town_med', true);
  assert(!g.view().choices.some((c) => c.id === 'med_ledger'), '還沒清帳就能翻賬本');

  const ids = openLedger(g);
  assert(ids.includes('med_ledger'), '帳清了卻沒有翻賬本那條');
  g.choose('med_ledger');
  assert(g.state.nodeId === 'ledger_1', '沒有翻開冊子');
  const lineIds = g.view().choices.map((c) => c.id);
  assert(lineIds.filter((id) => id.startsWith('ledger_line_')).length === 3, '冊子上不是三行名字');
});

check('一次只念一行：念過的下一趟就沒有了', () => {
  const g = makeGame(memoryStorage(), 20270302);
  drain(g);
  openLedger(g);
  g.choose('med_ledger');
  g.choose('ledger_line_1');
  assert(g.state.nodeId === 'ledger_han', '沒有念到最上面那行');
  assert(g.state.flags.ledger_han === true, '沒有記下韓六那行');
  g.advance();

  openLedger(g);
  g.choose('med_ledger');
  const ids = g.view().choices.map((c) => c.id);
  assert(!ids.includes('ledger_line_1'), '念過的第一行又出現');
  assert(ids.includes('ledger_line_2') && ids.includes('ledger_line_3'), '還沒念的兩行不見了');
});

check('韓六那行：十六文帶回去，冊子劃掉，事情才算完', () => {
  const g = makeGame(memoryStorage(), 20270303);
  drain(g);
  g.state.flags.salt_unlocked = true;
  openLedger(g);
  g.choose('med_ledger');
  g.choose('ledger_line_1');
  g.choose('ledger_han_go');
  assert(g.state.flags.ledger_promise === true, '沒有接下井上那趟');

  // 井口多出「找一個叫韓六的人」
  g._enter('salt_2', true);
  assert(g.view().choices.some((c) => c.id === 'salt_find_han'), '井上沒有找韓六那條');
  g.choose('salt_find_han');
  assert(g.state.nodeId === 'ledger_salt_1', '沒有走到韓六面前');
  const money0 = g.state.player.money;
  g.choose('ledger_salt_ask');
  assert(g.state.nodeId === 'ledger_salt_2', '沒有問出十六文');
  assert(g.state.player.money - money0 === 16, '韓六給的錢不對：+' + (g.state.player.money - money0));
  assert(g.state.flags.ledger_han_done === true, '沒有記下韓六已經答過');
  g.choose('ledger_salt_back');
  g.advance();

  // 回藥鋪才劃得掉
  openLedger(g);
  g.choose('med_ledger');
  assert(g.view().choices.some((c) => c.id === 'ledger_hand_back'), '錢拿回來了卻沒有交回那條');
  const fame0 = g.state.player.fame;
  g.choose('ledger_hand_back');
  assert(g.state.nodeId === 'ledger_close', '沒有回到櫃前交錢');
  assert(g.state.flags.ledger_closed === true, '冊子沒有劃');
  assert(g.state.flags.ledger_done === true, '事情沒有收尾');
  assert(g.state.player.fame - fame0 === 3, '劃掉名字的聲望不對：+' + (g.state.player.fame - fame0));
  g.advance();
  openLedger(g);
  g._enter('town_med', true);
  assert(!g.view().choices.some((c) => c.id === 'med_ledger'), '事情完了還能一直翻賬本');
});

check('替韓六補上二十四文：淨支出八文，聲望再 +2', () => {
  const g = makeGame(memoryStorage(), 20270304);
  drain(g);
  g.state.flags.ledger_han = true;
  g.state.player.money = 60;
  const money0 = g.state.player.money;
  g._enter('ledger_salt_1', true);
  g.choose('ledger_salt_ask');
  const ids = g.view().choices.map((c) => c.id);
  assert(ids.includes('ledger_salt_cover'), '錢夠卻沒有替補那條');
  const fame0 = g.state.player.fame;
  g.choose('ledger_salt_cover');
  assert(g.state.player.money - money0 === 16 - 24, '替補後淨額不對：' + (g.state.player.money - money0));
  assert(g.state.player.fame - fame0 === 2, '替補的聲望不對');
  assert(g.state.flags.ledger_han_paid === true, '沒有記下替韓六補過');
});

check('趙氏那行：走了才能劃，還在就只能記著', () => {
  const a = makeGame(memoryStorage(), 20270305);
  drain(a);
  a.state.flags.ledger_granny = true;
  a.state.flags.granny_dead = true;
  a.state.player.insight = 5;
  a._enter('ledger_granny', true);
  const ids = a.view().choices.map((c) => c.id);
  assert(ids.includes('ledger_granny_dead'), '阿婆死了卻不能劃');
  assert(!ids.includes('ledger_granny_live'), '阿婆死了還能說她還在');
  a.choose('ledger_granny_dead');
  assert(a.state.flags.ledger_granny_crossed === true, '沒有劃掉趙氏');
  assert(a.state.player.insight === 8, '劃掉名字的悟性不對：' + a.state.player.insight);

  const b = makeGame(memoryStorage(), 20270306);
  drain(b);
  b.state.flags.ledger_granny = true;
  b.state.flags.granny_dead = false;
  b.state.player.insight = 5;
  b._enter('ledger_granny', true);
  const ids2 = b.view().choices.map((c) => c.id);
  assert(!ids2.includes('ledger_granny_dead'), '阿婆還活著卻能劃掉她');
  b.choose('ledger_granny_live');
  assert(b.state.player.insight === 6, '「那就記著」的悟性不對：' + b.state.player.insight);
  assert(b.state.flags.ledger_granny_crossed !== true, '活人被劃掉了');
});

check('最後一行是自己：那道炭是他劃的，脈太快', () => {
  const g = makeGame(memoryStorage(), 20270307);
  drain(g);
  g.state.flags.ledger_self = true;
  g.state.player.insight = 5;
  g._enter('ledger_self', true);
  g.choose('ledger_self_pulse');
  assert(g.state.player.insight === 9, '自己那一行的悟性不對：' + g.state.player.insight);
  assert(g.state.flags.ledger_pulse === true, '沒有記下脈太快');
  assert(g.state.journal.some((j) => j.text.includes('後頭追')), '見聞沒有記下那句');
});

console.log('\n[25] 呼吸音：慢半拍的那一口');

check('呼吸音只在第 28 日後、練過氣或摸過脈的人身上出現', () => {
  const evt = events.events.find((e) => e.id === 'breath_heard');
  assert(evt, '找不到呼吸音事件');
  assert(evt.once === true, '呼吸音不是一次性事件');
  assert(evt.expr.includes('day >= 28'), '呼吸音沒有天數門檻');

  const g = makeGame(memoryStorage(), 20270401);
  drain(g);
  g.state.day = 30;
  g.state.flags.has_scroll = false;
  g.state.flags.ledger_pulse = false;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒練過氣、沒摸過脈也能聽見');
  g.state.flags.has_scroll = true;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '拿著殘卷卻聽不見');

  const h = makeGame(memoryStorage(), 20270402);
  drain(h);
  h.state.day = 30;
  h.state.flags.ledger_pulse = true;
  assert(testExpr(evt.expr, h.state, h.rng) === true, '瞎子摸過脈卻聽不見');
  h.state.day = 20;
  assert(testExpr(evt.expr, h.state, h.rng) === false, '還沒到日子就聽見');
});

check('夜裡三種反應：數 / 屏 / 點燈，代價各不同', () => {
  const a = makeGame(memoryStorage(), 20270403);
  drain(a);
  a.state.player.insight = 5;
  a._enter('breath_1', true);
  assert(a.state.flags.breath_heard === true, '沒有留下 breath_heard');
  a.choose('breath_count');
  assert(a.state.player.insight === 8, '數呼吸的悟性不對：' + a.state.player.insight);
  assert(a.state.journal.some((j) => j.text.includes('多出來')), '見聞沒有記下多出來的那口');

  const b = makeGame(memoryStorage(), 20270404);
  drain(b);
  b.state.player.insight = 5;
  b.state.player.body = 0;
  b._enter('breath_1', true);
  const hp0 = b.state.player.hp;
  b.choose('breath_hold');
  assert(hp0 - b.state.player.hp === 4, '屏氣的氣血代價不對');
  assert(b.state.player.body === 1, '屏氣沒有加體魄');

  const c = makeGame(memoryStorage(), 20270405);
  drain(c);
  c.state.player.insight = 5;
  c._enter('breath_1', true);
  const hp3 = c.state.player.hp;
  c.choose('breath_lamp');
  assert(hp3 - c.state.player.hp === 2, '點燈的代價不對');
  assert(c.state.player.insight === 6, '點燈的悟性不對');
});

check('上山問那口氣：玄靜兩種說法都給出調息的法子', () => {
  const g = makeGame(memoryStorage(), 20270406);
  drain(g);
  g.state.flags.breath_heard = true;
  assert(g.activityList().find((a) => a.id === 'ask_breath').enabled === true, '聽見了卻不能上山問');
  assert(g.activityList().find((a) => a.id === 'tune_breath').enabled === false, '還沒問就會調息');

  g.doActivity('ask_breath');
  assert(g.state.nodeId === 'breath_master', '沒有走到玄靜面前');
  g.choose('breath_ask_how');
  assert(g.state.flags.breath_method === true, '問了卻沒拿到法子');
  drain(g);
  assert(g.activityList().find((a) => a.id === 'ask_breath').enabled === false, '問完還能再問');
  assert(g.activityList().find((a) => a.id === 'tune_breath').enabled === true, '拿到法子卻不能調息');
});

check('調息五次合上：真氣累積，第五夜兩口氣合成一口', () => {
  const g = makeGame(memoryStorage(), 20270407);
  drain(g);
  g.state.flags.breath_method = true;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const exp0 = g.state.player.exp;
  const insight0 = g.state.player.insight;
  const hpMax0 = g.state.player.hpMax;

  for (let i = 0; i < 4; i += 1) {
    g.doActivity('tune_breath');
    drain(g);
  }
  assert(g.state.flags.breath_tries === 4, '前四次沒有計數：' + g.state.flags.breath_tries);
  assert(g.state.flags.breath_settled !== true, '第四次就合上了');
  assert(g.state.player.exp - exp0 === 12, '前四次真氣不對：+' + (g.state.player.exp - exp0));

  const insight4 = g.state.player.insight;
  const hpMax4 = g.state.player.hpMax;
  g.doActivity('tune_breath');
  assert(g.state.flags.breath_settled === true, '第五次沒有合上');
  assert(g.state.player.exp - exp0 >= 17, '五次真氣總量不對：+' + (g.state.player.exp - exp0));
  assert(g.state.player.insight - insight4 === 5, '合上的悟性不對：+' + (g.state.player.insight - insight4));
  assert(g.state.player.hpMax - hpMax4 === 5, '合上的氣血上限不對：+' + (g.state.player.hpMax - hpMax4));
  assert(g.state.journal.some((j) => j.text.includes('只聽見一口')), '見聞沒有記下合上');
  drain(g);
  assert(g.activityList().find((a) => a.id === 'tune_breath').enabled === false, '合上之後還能調息');
});

check('合上之後，瞎子再搭一次脈說「只有一口了」', () => {
  const g = makeGame(memoryStorage(), 20270408);
  drain(g);
  g.state.flags.town_day = true;
  g._enter('town_med', true);
  assert(!g.view().choices.some((c) => c.id === 'med_pulse2'), '還沒合上就多出搭脈那條');

  g.state.flags.breath_settled = true;
  g.state.player.insight = 5;
  g._enter('town_med', true);
  assert(g.view().choices.some((c) => c.id === 'med_pulse2'), '合上了卻沒有搭脈那條');
  g.choose('med_pulse2');
  assert(g.state.nodeId === 'breath_pulse', '沒有走到櫃前搭脈');
  assert(g.state.player.insight === 8, '搭脈的悟性不對');
  assert(g.state.flags.breath_pulse_checked === true, '沒有記下搭過脈');
  g.advance();
});

console.log('\n[26] 走得急的那天：那口氣落在後頭');

check('落在後頭：真氣過 300、又合上過呼吸才會發生', () => {
  const evt = events.events.find((e) => e.id === 'breath_left');
  assert(evt, '找不到落在後頭事件');
  assert(evt.once === true, '落在後頭不是一次性事件');

  const g = makeGame(memoryStorage(), 20270501);
  drain(g);
  g.state.player.exp = 320;
  g.state.flags.breath_settled = false;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '沒合上過呼吸也會落後');
  g.state.flags.breath_settled = true;
  g.state.player.exp = 260;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '真氣沒到 300 就落後');
  g.state.player.exp = 320;
  assert(testExpr(evt.expr, g.state, g.rng) === true, '條件齊了卻不落後');
  g.state.flags.breath_left = true;
  assert(testExpr(evt.expr, g.state, g.rng) === false, '落後兩次');
});

check('落在後頭之後：真氣照漲，融合卻推不開門', () => {
  const g = makeGame(memoryStorage(), 20270502);
  drain(g);
  g.state.flags.sect_joined = true;
  g.state.flags.breath_settled = true;
  g.state.flags.breath_left = true;
  g.state.player.realm = '开光';
  g.state.player.exp = 400;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;

  g.doActivity('sect_break');
  let ids = g.view().choices.map((c) => c.id);
  assert(!ids.includes('break_ronghe'), '那口氣沒回來就能融和');
  drain(g);

  g.state.flags.breath_returned = true;
  g.doActivity('sect_break');
  ids = g.view().choices.map((c) => c.id);
  assert(ids.includes('break_ronghe'), '等回來了卻還是推不開');
  drain(g);
});

check('調息在落後之後確實失效', () => {
  const g = makeGame(memoryStorage(), 20270503);
  drain(g);
  g.state.flags.breath_method = true;
  g.state.flags.breath_settled = true;
  g.state.flags.breath_left = true;
  assert(g.activityList().find((a) => a.id === 'tune_breath').enabled === false, '落後了還能調息');
});

check('「等那口氣」要先上山問，三次才回來', () => {
  const g = makeGame(memoryStorage(), 20270504);
  drain(g);
  g.state.flags.breath_left = true;
  assert(g.activityList().find((a) => a.id === 'wait_breath').enabled === false, '沒問就先會等');

  g._enter('breath_left_master', true);
  g.choose('breath_left_how');
  assert(g.state.flags.breath_wait_method === true, '問了卻沒拿到等的法子');
  g.advance();
  assert(g.activityList().find((a) => a.id === 'wait_breath').enabled === true, '拿到法子卻不能等');

  g.state.player.insight = 5;
  g.state.player.hpMax = 999999;
  g.state.player.hp = 999999;
  const exp0 = g.state.player.exp;
  for (let i = 0; i < 2; i += 1) {
    g.doActivity('wait_breath');
    drain(g);
  }
  assert(g.state.flags.breath_wait_tries === 2, '前兩夜沒有計數');
  assert(g.state.flags.breath_returned !== true, '第二夜就回來了');
  assert(g.state.player.exp === exp0, '等它回來的時候真氣還在漲');
  assert(g.state.player.insight === 5, '前兩夜不該給悟性');

  const insight2 = g.state.player.insight;
  g.doActivity('wait_breath');
  assert(g.state.flags.breath_returned === true, '第三夜沒有回來');
  assert(g.state.player.insight - insight2 === 5, '回來那夜的悟性不對');
  assert(g.state.journal.some((j) => j.text.includes('沒有拉它')), '見聞沒有記下沒有拉它');
  drain(g);
  assert(g.activityList().find((a) => a.id === 'wait_breath').enabled === false, '回來了還能一直等');
});

check('夜裡三條路：數到天亮、上山、或不管它', () => {
  const a = makeGame(memoryStorage(), 20270505);
  drain(a);
  a.state.flags.breath_settled = true;
  a.state.player.hpMax = 999999;
  a.state.player.hp = 999999;
  a._enter('breath_left_1', true);
  assert(a.state.flags.breath_left === true, '沒有留下 breath_left');
  const hp0 = a.state.player.hp;
  a.choose('breath_left_count');
  assert(hp0 - a.state.player.hp === 6, '數到天亮的氣血代價不對');

  const b = makeGame(memoryStorage(), 20270506);
  drain(b);
  b.state.flags.breath_settled = true;
  b._enter('breath_left_1', true);
  const exp0 = b.state.player.exp;
  const hp1 = b.state.player.hp;
  b.choose('breath_left_ignore');
  assert(b.state.player.exp - exp0 === 6, '不管它反而沒有漲真氣：+' + (b.state.player.exp - exp0));
  assert(hp1 - b.state.player.hp === 8, '不管它的氣血代價不對');
  assert(b.state.flags.breath_ignored === true, '沒有記下不管它');
});

const total = passed + failures.length;console.log(`\n${'─'.repeat(46)}`);
console.log(`冒煙測試：${passed}/${total} 通過`);
if (failures.length) {
  console.error(`失敗 ${failures.length} 項：`);
  for (const f of failures) console.error(`  × ${f.name}\n    ${f.err.stack}`);
  process.exit(1);
}
console.log('全部通過。');

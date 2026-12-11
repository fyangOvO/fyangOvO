/**
 * 遊戲主體：對話圖走訪、日常推進、存讀檔。
 *
 * 讀檔的關鍵行為：只還原 nodeId，不重跑該節點的 onEnter 效果。
 * （上一版會在讀檔時重複結算，導致屬性多算一次；這裡用 apply=false 修正。）
 */
import { applyEffects, createInitialState, describeDay, testExpr, tickDay, addJournal } from './state.js';
import { createRng, pickWeighted } from './rng.js';
import { loadState, saveState, hasSave } from './save.js';

const FREE_MODE = 'free';
const STORY_MODE = 'story';

export class Game {
  constructor({ dialogue, events, storage }) {
    if (!dialogue || !dialogue.nodes) throw new Error('缺少對話資料');
    this.dialogue = dialogue;
    this.events = events && events.events ? events : { activities: [], events: [] };
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.state = null;
    this._baseRng = null;
    this.rng = Math.random;
  }

  // ---------- 生命週期 ----------

  newGame(seed) {
    this.state = createInitialState();
    if (typeof seed === 'number' && seed > 0) this.state.meta.seed = seed >>> 0;
    this.state.meta.rolls = 0;
    this._rebuildRng();
    this.state.lastLog = [];
    this._enter(this.dialogue.startNode, true);
    return this.view();
  }

  _rebuildRng() {
    const seed = (this.state.meta && this.state.meta.seed) || 1;
    const rolls = (this.state.meta && this.state.meta.rolls) || 0;
    const base = createRng(seed);
    for (let i = 0; i < rolls; i += 1) base();
    this._baseRng = base;
    const state = this.state;
    this.rng = () => {
      state.meta.rolls = (state.meta.rolls || 0) + 1;
      return base();
    };
  }

  // ---------- 對話 ----------

  _enter(nodeId, applyOnEnter) {
    const node = this.dialogue.nodes[nodeId];
    if (!node) throw new Error('找不到對話節點: ' + nodeId);
    this.state.nodeId = nodeId;
    this.state.mode = STORY_MODE;
    this.state.freeMode = false;
    if (applyOnEnter && node.onEnter) {
      const logs = applyEffects(this.state, node.onEnter, this.rng);
      this.state.lastLog = logs;
    }
  }

  _backToFree() {
    this.state.nodeId = null;
    this.state.mode = FREE_MODE;
    this.state.freeMode = true;
  }

  currentNode() {
    return this.state && this.state.nodeId ? this.dialogue.nodes[this.state.nodeId] || null : null;
  }

  choose(choiceId) {
    const node = this.currentNode();
    if (!node || !Array.isArray(node.choices)) throw new Error('當前節點沒有選項');
    const choice = node.choices.find((c) => c.id === choiceId);
    if (!choice) throw new Error('不存在的選項: ' + choiceId);
    if (!testExpr(choice.expr, this.state, this.rng)) throw new Error('選項條件不滿足: ' + choiceId);

    const logs = applyEffects(this.state, choice.effects, this.rng);
    if (choice.once && !this.state.usedChoices.includes(choice.id)) {
      this.state.usedChoices.push(choice.id);
    }
    this.state.lastLog = logs;

    if (choice.next) {
      this._enter(choice.next, true);
    } else {
      this._backToFree();
    }
    return this.view();
  }

  advance() {
    const node = this.currentNode();
    if (!node) {
      this._backToFree();
      return this.view();
    }
    if (node.next) {
      this._enter(node.next, true);
    } else {
      this._backToFree();
    }
    return this.view();
  }

  view() {
    if (!this.state) return { mode: 'empty' };
    const day = describeDay(this.state);
    const player = this.state.player;
    const node = this.currentNode();

    if (!node) {
      return {
        mode: FREE_MODE,
        day,
        player,
        log: this.state.lastLog || [],
        activities: this.activityList(),
        journal: this.state.journal
      };
    }

    const choices = (node.choices || [])
      .filter((c) => !(c.once && this.state.usedChoices.includes(c.id)))
      .filter((c) => testExpr(c.expr, this.state, this.rng))
      .map((c) => ({ id: c.id, text: c.text }));

    return {
      mode: STORY_MODE,
      scene: node.scene || '',
      speaker: node.speaker || '',
      lines: node.lines || [],
      choices,
      canAdvance: Boolean(node.next),
      isEnd: !node.next && choices.length === 0,
      day,
      player,
      log: this.state.lastLog || [],
      journal: this.state.journal
    };
  }

  // ---------- 日常 ----------

  activityList() {
    return (this.events.activities || []).map((act) => {
      const enabled = !act.expr || testExpr(act.expr, this.state, this.rng);
      return { id: act.id, label: act.label, hint: act.hint || '', enabled };
    });
  }

  doActivity(activityId) {
    if (!this.state || this.state.mode !== FREE_MODE) {
      throw new Error('只在日常模式可以行動');
    }
    const act = (this.events.activities || []).find((a) => a.id === activityId);
    if (!act) throw new Error('不存在的日常行動: ' + activityId);
    if (act.expr && !testExpr(act.expr, this.state, this.rng)) {
      throw new Error('當前不滿足這個行動的條件');
    }

    const logs = applyEffects(this.state, act.effects, this.rng);

    // 行動自帶劇情節點：先結算行動，再進對話（例如第一次應鏢）。
    if (act.node) {
      tickDay(this.state);
      this.state.lastLog = logs;
      this._enter(act.node, true);
      return this.view();
    }

    const chance = typeof act.eventChance === 'number' ? act.eventChance : 0.45;
    const pool = (this.events.events || [])
      .filter((e) => !e.pool || e.pool.length === 0 || e.pool.includes(activityId))
      .filter((e) => !e.once || !this.state.flags['evt_once.' + e.id])
      .filter((e) => !e.expr || testExpr(e.expr, this.state, this.rng));

    let event = null;
    if (pool.length > 0 && this.rng() < chance) {
      event = pickWeighted(pool, this.rng);
    }

    if (event) {
      if (event.once) this.state.flags['evt_once.' + event.id] = true;
      logs.push(...applyEffects(this.state, event.effects || [], this.rng));
      const text = event.journal || (event.lines && event.lines[0]) || event.title || '今日有事。';
      addJournal(this.state, text);
      if (event.node) {
        tickDay(this.state);
        this.state.lastLog = logs;
        this._enter(event.node, true);
        return this.view();
      }
    } else {
      addJournal(this.state, act.journal || (act.label + '。日子照舊。'));
    }

    tickDay(this.state);
    this.state.lastLog = logs;
    return this.view();
  }

  // ---------- 存讀檔 ----------

  save() {
    if (!this.storage) throw new Error('沒有可用的存檔空間');
    this.state.meta.updatedAt = Date.now();
    return saveState(this.state, this.storage);
  }

  load() {
    if (!this.storage) throw new Error('沒有可用的存檔空間');
    const res = loadState(this.storage);
    if (!res.ok) return res;
    this.state = res.state;
    if (this.state.meta.rolls === undefined) this.state.meta.rolls = 0;
    // 舊存檔沒有 season 欄位：以天數補算，避免季節表達式全部落空。
    if (typeof this.state.season !== 'string') {
      this.state.season = describeDay(this.state).season;
    }
    this._rebuildRng();
    const nodeId = this.state.nodeId;
    if (nodeId && !this.dialogue.nodes[nodeId]) {
      this._backToFree();
    } else if (!nodeId) {
      this.state.mode = FREE_MODE;
      this.state.freeMode = true;
    }
    this.state.lastLog = ['讀檔完成。'];
    return { ok: true, source: res.source, savedAt: res.savedAt };
  }

  hasSave() {
    return this.storage ? hasSave(this.storage) : false;
  }
}

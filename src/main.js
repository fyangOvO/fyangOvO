import { Game } from './engine/game.js';
import { createLlmAdapter } from './llm/adapter.js';

const el = {
  state: document.getElementById('state-panel'),
  journal: document.getElementById('journal-panel'),
  dlg: document.getElementById('dlg-panel'),
  toast: document.getElementById('toast'),
  btnNew: document.getElementById('btn-new'),
  btnSave: document.getElementById('btn-save'),
  btnLoad: document.getElementById('btn-load')
};

const STAT_LABELS = {
  day: '日子',
  realm: '境界',
  hp: '氣血',
  insight: '悟性',
  body: '體魄',
  money: '銀錢',
  fame: '聲望',
  exp: '真氣'
};

let game = null;
let toastTimer = null;
let llm = null;

function toast(text, isError) {
  el.toast.textContent = text;
  el.toast.classList.toggle('err', Boolean(isError));
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2600);
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statRow(label, value) {
  const row = make('div', 'stat-row');
  row.append(make('span', 'k', label));
  row.append(make('span', 'v', String(value)));
  return row;
}

function renderState(view) {
  const p = view.player;
  clear(el.state);
  el.state.append(statRow(STAT_LABELS.realm, p.realm));
  el.state.append(statRow(STAT_LABELS.day, `第 ${view.day.day} 日 · ${view.day.season}`));

  const hpRow = make('div', 'stat-row');
  hpRow.append(make('span', 'k', STAT_LABELS.hp));
  hpRow.append(make('span', 'v', `${p.hp} / ${p.hpMax}`));
  el.state.append(hpRow);

  const bar = make('div', 'bar');
  const fill = make('i');
  fill.style.width = `${Math.max(0, Math.min(100, (p.hp / p.hpMax) * 100))}%`;
  bar.append(fill);
  el.state.append(bar);

  el.state.append(statRow(STAT_LABELS.exp, `${p.exp || 0}`));
  el.state.append(statRow(STAT_LABELS.insight, p.insight));
  el.state.append(statRow(STAT_LABELS.body, p.body));
  el.state.append(statRow(STAT_LABELS.money, `${p.money} 文`));
  el.state.append(statRow(STAT_LABELS.fame, p.fame));
  el.state.append(statRow('年歲', `${p.age}`));
}

function renderJournal(list) {
  clear(el.journal);
  const recent = list.slice(-40).reverse();
  if (recent.length === 0) {
    el.journal.append(make('li', 'empty', '尚無記錄。'));
    return;
  }
  for (const entry of recent) {
    const li = make('li');
    li.append(make('span', 'day', `第 ${entry.day} 日`));
    li.append(document.createTextNode(entry.text));
    el.journal.append(li);
  }
}

function renderLog(lines) {
  const box = make('div', 'daily-log');
  if (!lines || lines.length === 0) {
    box.append(make('p', null, '一日無事。'));
  } else {
    for (const line of lines) box.append(make('p', null, line));
  }
  return box;
}

function renderStory(view) {
  clear(el.dlg);
  const scene = make('div', 'scene-line', view.scene || '');
  el.dlg.append(scene);

  const body = make('div', 'lines');
  for (const line of view.lines) {
    const p = make('p');
    p.textContent = line;
    body.append(p);
  }
  if (view.speaker) {
    el.dlg.append(make('div', 'speaker', view.speaker));
  }
  el.dlg.append(body);

  const picks = make('div', 'picks');
  if (view.choices.length > 0) {
    picks.append(make('div', 'label', '選擇'));
    for (const choice of view.choices) {
      const btn = make('button', 'btn choice', choice.text);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        try {
          render(game.choose(choice.id));
        } catch (err) {
          toast(err.message, true);
        }
      });
      picks.append(btn);
    }
  } else if (view.canAdvance) {
    const btn = make('button', 'btn choice', '繼續');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      try {
        render(game.advance());
      } catch (err) {
        toast(err.message, true);
      }
    });
    picks.append(btn);
  } else {
    const btn = make('button', 'btn choice', '回到日常');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      try {
        render(game.advance());
      } catch (err) {
        toast(err.message, true);
      }
    });
    picks.append(btn);
  }
  el.dlg.append(picks);
}

function renderFree(view) {
  clear(el.dlg);
  el.dlg.append(make('div', 'free-head', `第 ${view.day.day} 日 · ${view.day.season} · ${view.player.name}`));
  el.dlg.append(renderLog(view.log));

  const grid = make('div', 'free-grid');
  for (const act of view.activities) {
    const btn = make('button', 'act');
    btn.type = 'button';
    btn.disabled = !act.enabled;
    btn.append(make('b', null, act.label));
    btn.append(make('span', null, act.enabled ? act.hint : '條件未足'));
    btn.addEventListener('click', () => {
      try {
        render(game.doActivity(act.id));
      } catch (err) {
        toast(err.message, true);
      }
    });
    grid.append(btn);
  }
  el.dlg.append(grid);
  el.dlg.append(make('div', 'free-head', '一日只做一件事。做完，日子就過去了。'));
}

function render(view) {
  if (!view || view.mode === 'empty') return;
  renderState(view);
  renderJournal(view.journal || []);
  if (view.mode === 'story') renderStory(view);
  else renderFree(view);
}

function boot() {
  game = new Game({
    dialogue: window.__DIALOGUE__,
    events: window.__EVENTS__,
    storage: window.localStorage
  });
  llm = createLlmAdapter({ enabled: false });
  render(game.newGame());
  if (llm.enabled) el.btnNew.title = 'LLM 模式已開啟';
}

function safeAction(fn, okMsg) {
  try {
    const res = fn();
    if (okMsg) toast(okMsg);
    return res;
  } catch (err) {
    toast(err.message, true);
    return null;
  }
}

el.btnNew.addEventListener('click', () => {
  if (game.hasSave() && !window.confirm('開新檔會蓋掉目前的進度，確定嗎？')) return;
  render(game.newGame());
  toast('新檔。');
});

el.btnSave.addEventListener('click', () => {
  const res = safeAction(() => game.save());
  if (res) toast('已存檔。');
});

el.btnLoad.addEventListener('click', () => {
  const res = game.load();
  if (!res.ok) {
    toast(res.errors && res.errors.length ? '存檔讀取失敗：' + res.errors.join(' / ') : '沒有存檔。', true);
    return;
  }
  render(game.view());
  toast(res.source && res.source.endsWith('.bak') ? '主檔壞了，已從備份讀回。' : '讀檔完成。');
});

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || !game) return;
  const view = game.view();
  if (view.mode === 'story' && view.canAdvance) {
    ev.preventDefault();
    render(game.advance());
  }
});

async function loadData() {
  const [dialogue, events] = await Promise.all([
    fetch('./data/dialogue.json').then((r) => {
      if (!r.ok) throw new Error('對話資料載入失敗: ' + r.status);
      return r.json();
    }),
    fetch('./data/events.json').then((r) => {
      if (!r.ok) throw new Error('事件資料載入失敗: ' + r.status);
      return r.json();
    })
  ]);
  window.__DIALOGUE__ = dialogue;
  window.__EVENTS__ = events;
}

loadData()
  .then(boot)
  .catch((err) => {
    clear(el.dlg);
    const box = make('div', 'lines');
    box.append(make('p', null, '資料沒有載入成功：' + err.message));
    box.append(make('p', null, '請用本地伺服器開啟（npm run serve），不要直接雙擊 index.html。'));
    el.dlg.append(box);
  });

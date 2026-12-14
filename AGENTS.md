# AGENTS.md — 《縹緲 · 凡人錄》項目約定

只寫死邊界。風格、審美、流程催促不在本文件範圍。

## 架構約定

- 根 `index.html` 只做外殼，引用 `src/style.css` 與 `<script type="module" src="src/main.js">`。
- `src/main.js`：DOM 綁定與渲染。業務邏輯不寫在這層。
- `src/engine/`：純邏輯，不碰 DOM、不讀 `window`。
  - `game.js`：對話圖走訪、日常行動、事件抽取、存讀檔編排。
  - `state.js`：初始狀態、`applyEffects`、`testExpr`、`tickDay`、`addJournal`、`SAVE_VERSION`。
  - `expr.js`：表達式求值。
  - `rng.js`：種子隨機，`meta.seed` + `meta.rolls` 可復現。
  - `save.js`：版本化存檔與 `.bak` 回退。
- `src/llm/adapter.js`：LLM 兜底，可開關，不得阻塞或改寫主流程狀態。
- `data/dialogue.json`、`data/events.json`：內容資料。文案不寫死在 JS 裡。
- `tools/*.mjs`：`serve.mjs` / `validate-dialogue.mjs` / `smoke-test.mjs`。
- 原生 ESM，無打包、無第三方 runtime 依賴；`package.json` 為 `"type": "module"`。

## 內容格式（程序解析，不可隨意改）

`dialogue.json`：`{ version, startNode, nodes }`
- node：`{ scene, speaker, lines[], onEnter[], choices[], next }`
- choice：`{ id, text, effects[], expr?, once?, next? }`

`events.json`：`{ version, activities[], events[] }`
- activity：`{ id, label, hint?, expr?, effects[], journal?, eventChance?, node? }`
- event：`{ id, pool[], expr?, once?, effects[], journal?, lines?, node? }`

效果指令 `op` 全集（新增必須同步 `state.js` 與 `tools/validate-dialogue.mjs`）：
`set` / `add` / `mul` / `clamp` / `journal` / `log` / `realm` / `if` / `roll` / `once` / `copy` / `dayskip`
- `set`/`add`/`mul`/`clamp`：`{ op, path, value }`
- `journal`/`log`：`{ op, text }`
- `if`：`{ op, expr, then[], else[] }`
- 路徑寫法：`player.hp`、`flags.xxx`，不得自造頂層欄位。

存檔契約：
- key `piaomiao.fanrenlu.save`，備份 `piaomiao.fanrenlu.save.bak`。
- payload `{ version, savedAt, state }`，`SAVE_VERSION = 2`；版本不符或 `isValidState` 失敗即拒讀並回退 `.bak`。
- 讀檔只還原 `nodeId`，不重跑該節點 `onEnter`（避免屬性重複結算）。

玩家狀態欄位（`state.player`）：`name age realm hp hpMax insight body money fame exp`。
新增欄位必須同步 `createInitialState`，否則 `validate-dialogue.mjs` 會拒收指向該路徑的 `set/add`。

境界階梯：`凡人 · 淬體` → `筑基` → `开光` → `融合` → `心动` → `灵寂`。
- 破境用 `realm` op，同時寫 `flags.realm_zhuji` / `realm_kaiguang` / `realm_ronghe` / `realm_xindong` / `realm_lingji`。
- 門檻只寫在 `sect_break_1` 的 `choice.expr`，不要在別處複製第二份判斷：真氣 40 / 120 / 300 / 800 / 1500。
  - `心动` 另需 `player.insight >= 20` 與 `flags.heart_night`（`heart_night` 事件寫入）。
  - `灵寂` 另需 `player.insight >= 30` 與 `flags.eyes_hold`（`eyes_hold` 事件的「不說」分支寫入；事件不是 `once`，問了可再遇）。
- 打坐的真氣收益靠 `sect_sit` 內的 `if` 疊加（融合 +3、心动 +4），不要另開一支活動。

## 設計 token（`src/style.css` 的 `:root`，不改值）

```
--ink: #14110f      --ink-soft: #2a2420
--paper: #ece4d6    --paper-dim: #ddd2c0
--line: rgba(20, 17, 15, 0.18)
--accent: #8c2f22   --jade: #3f5f52
```

字體鏈：`Songti TC → Noto Serif TC → Source Han Serif TC → STSong → SimSun`，`serif` 收尾。
新增樣式一律引用上述變數，不引入新的色值常數。

## 安全紅線

- 純前端、無後端。不引入統計上報、不蒐集個人資料；持久化只寫 `localStorage` 的存檔 key。
- 玩家輸入與內容文案一律以 `textContent` 渲染，不拼進 `innerHTML`。
- LLM adapter 不得上傳存檔或玩家完整狀態；密鑰不得落在前端；預設關閉。
- 不新增第三方 runtime 依賴，不改 `tools/` 腳本的 exit code 與輸出斷言語義。

## 提交

改動後跑 `npm test`（`validate-dialogue` + `smoke-test`），未過不提交；完成即 commit 並推送。

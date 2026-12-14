# 縹緲 · 凡人錄

以《飄邈之旅》為遠景大綱、原著只佔百分之一的**文字修仙對話遊戲**。
你是青溪村十六歲的凡人林九，天上有劍光、有大修士過境，你只負責挑水。

純前端、零依賴、無需構建。

## 跑起來

```bash
node tools/serve.mjs        # 預設 http://127.0.0.1:8080/
# 或
npm run serve 8123
```

打開 <http://127.0.0.1:8080/>。

> 不要直接雙擊 `index.html`：ES Modules 在 `file://` 下會被 CORS 擋掉，資料也載不進來。

## 怎麼玩

| 按鈕 | 作用 |
| --- | --- |
| 新檔 | 從河灘開始（有存檔會先問一次） |
| 存檔 | 寫入 localStorage，舊檔自動留一份 `.bak` |
| 讀檔 | 還原進度與當前對話節點；主檔壞了會自動讀備份 |

- 有選項就點選項，沒選項就點「繼續」（或按 Enter）。
- 主線走完進入**日常模式**：一日選一件事做，日子就往前走。
- 左側是人物狀態與見聞；見聞是唯一的長期記錄。
- 在縣城鏢局接過搬貨（`joined_escort`）之後，日常會多出「去鏢局應鏢」——那是北路支線；走完一次解鎖可重複的「跑鏢北路」。
- 讀過青石鎮牆上的告示（`notice_read`）、或賣掉名字（`name_signed`）之後，日常會多出「上半山觀」。入觀能打坐積**真氣**（面板上那行），到 40／120／300 就可以在後院閉關，依序破 `筑基 → 开光 → 融合`；每次破境有失敗機率，岔氣會掉氣血，但真氣不減，可以再進。
- 融合之後夜裡會有一次「心跳」（`heart_night`）：真氣 800、悟性 20、且心跳過那一夜，才推得開 `心动` 那道門。玄靜只說一句「看不看得住，是你的事」。
- 心动之後眼睛變了：井邊阿礫後頸的一線光、陳家女人胸口那團灰、還有夜裡玄靜身上——一點光都沒有。看見了不說，留下 `eyes_hold`；加上真氣 1500、悟性 30，才推得開 `灵寂`。那一夜之後玄靜下山，窗台只留鑰匙與一句話。

## 專案結構

```
index.html                  外殼
src/main.js                 渲染與事件綁定
src/style.css               樣式
src/engine/expr.js          白名單表達式求值（不用 eval）
src/engine/state.js         狀態、effect 指令、日期季節
src/engine/rng.js           確定性隨機
src/engine/save.js          版本化存檔 + .bak 回退
src/engine/game.js          對話圖 / 日常推進 / 存讀檔
src/llm/adapter.js          LLM 接頭（預設關閉）
data/dialogue.json          160 節點、203 選項
data/events.json            21 行動、46 事件
docs/01-技術大綱.md
docs/02-遊戲大綱.md
tools/serve.mjs             零依賴靜態伺服器
tools/validate-dialogue.mjs 靜態校驗
tools/smoke-test.mjs        引擎冒煙測試
```

## 測試

```bash
npm test        # = validate + smoke
node tools/validate-dialogue.mjs
node tools/smoke-test.mjs
```

目前：靜態校驗 0 錯，冒煙測試 75/75 通過。

## 改內容

- 加一段劇情：往 `data/dialogue.json` 的 `nodes` 裡加節點，`next` 指向新 id；跑一次 `npm test` 就會檢查有沒有斷鏈。
- 加一則日常事件：往 `data/events.json` 的 `events` 裡加一筆，`pool` 指定只在哪個行動後出現，`expr` 寫條件。
- 數值一律用 `{ "op": "add", "path": "player.hp", "value": -5 }`，不要在程式碼裡直接改 `state`。

## 存檔

- localStorage key：`piaomiao.fanrenlu.save`，備份為同名 `.bak`。
- 換版本、改結構時請遞增 `src/engine/state.js` 的 `SAVE_VERSION`，舊檔會被判定為不相容並回退到備份。
- 想清乾淨：瀏覽器 DevTools → Application → Local Storage 刪掉這兩個 key，或執行
  `localStorage.removeItem('piaomiao.fanrenlu.save'); localStorage.removeItem('piaomiao.fanrenlu.save.bak')`。

## 已知限制

- 單一存檔槽；沒有自動存檔。
- 沒有戰鬥系統，遇狼是一次性機率結算。
- 境界只到「凡人 · 淬體」，這是刻意的設計，不是沒做完。

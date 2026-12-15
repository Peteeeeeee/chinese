# 注音 / 單字練習系統

互動式注音符號(Bopomofo)與單字練習工具，給小朋友做閃卡、注音輸入、配對遊戲、錄音練習用，老師端有後台可以發布每日任務、管理學生、查看統計。

## 檔案結構

- `index.html` — 頁面結構
- `styles.css` — 所有樣式
- `app.js` — 所有邏輯（Firebase 讀寫、練習模式、後台管理）

原本是單一 HTML 檔案，2026-08-30 拆成這三個檔案方便維護，行為完全相同（已用 Playwright 驗證過）。

## 部署

這三個檔案要放在同一個目錄下（`index.html` 用相對路徑 `styles.css` / `app.js` 引用另外兩個檔案），直接推到 GitHub Pages 的 repo 裡對應資料夾即可，不需要任何建置流程。

## 資料存放

後端用 Firebase Realtime Database（專案 `zuyin-f8797`）：

- `students` — 學生名單，只有老師（`sophiahsieh1214@gmail.com`）能新增/修改
- `dailyTasks` — 每日任務內容，只有老師能新增/刪除/編輯；`studentStats` 子節點開放給已登入使用者（含匿名）寫入
- `studentCompletions` — 每位學生的完成狀態，讀寫都要求已登入
- `studentAudio` — 學生錄音，讀寫都要求已登入

小朋友端打開頁面時會自動用 Firebase 匿名登入（背景進行，不會跳出畫面），老師端後台則需要用 Email/密碼登入。

## 已知待辦

- 目前只有單日任務完成勾選，沒有跨天/跨週正確率趨勢、易錯字複習、間隔複習（spaced repetition）排程——如果要做需要另外規劃資料結構
- Part 2 配對遊戲進度存在瀏覽器 localStorage，已有「🔄 重新開始配對」按鈕可以清除重測

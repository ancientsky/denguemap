# 嵌入模式（iframe）使用說明

給網站維運／資訊人員：如何把登革熱地圖嵌入其他網站（第一個對象：[新版疾管署網站原型](https://ancientsky.github.io/new_cdc_prototype/)）。

地圖網址：<https://ancientsky.github.io/denguemap/>。加上 `embed=1` 即進入嵌入模式；不加則與一般網站完全相同。

## 1. 嵌入模式做了什麼

| 項目 | 嵌入模式的行為 |
|---|---|
| 版面 | 隱藏網站標題列、主導覽列與手機底部分頁列；保留各頁的控制面板。 |
| 控制面板 | iframe 高度 < 560 px 或手機寬度（≤ 760 px）時，預設收合成只剩標題列的精簡卡片，點一下展開；其餘情況照常展開。 |
| 底部資訊列 | 永遠顯示：「登革熱地圖 ↗」（在**新分頁**開啟完整版，相同頁面與篩選狀態，不含 `embed`）與「資料：衛生福利部疾病管制署｜更新 日期」。 |
| 地圖手勢 | 啟用 MapLibre `cooperativeGestures`：電腦需 Ctrl（Mac 為 ⌘）＋滾輪才縮放，手機需兩指才平移；一般捲動與單指滑動會捲動**宿主頁面**。提示文字隨語言切換（中／英）。 |
| 動畫 | 「境外移入」不自動播放、地球不自動旋轉（按「播放」才動），降低宿主頁面的 CPU 負擔。 |
| 偏好設定 | **不讀取、也不寫入**瀏覽器 `localStorage` 的佈景與語言設定（宿主與地圖可能同網域，不可覆蓋使用者在獨立網站上的偏好）。佈景與語言只由網址參數決定。 |
| 導覽 | 頁面內連結只做 iframe 內的 `#/…` 切換，外部連結一律 `target="_blank"` 且 `rel="noopener noreferrer"`；不會操作 `top` / `parent`（唯一的例外是對白名單宿主送 `postMessage`，見第 3 節）。 |
| 與宿主同步 | 以 `postMessage` 與**白名單內**的宿主頁面雙向同步縣市、回報目前頁面與篩選，內容頁回報高度（第 3 節）。 |

## 2. 網址參數

參數可放在 `?` 查詢字串（`location.search`），也可放在網址 `#` 後面、路由自己的查詢字串，兩處都認得：

```
https://ancientsky.github.io/denguemap/?embed=1&theme=dark&lang=en#/vector?county=64000
https://ancientsky.github.io/denguemap/#/map?embed=1&theme=dark&lang=en
https://ancientsky.github.io/denguemap/?embed=1&lang=zh#/map?p=custom&start=2025-12-01&end=2026-01-31&type=all
```

規則：值必須完全符合下表（區分大小寫）；不合法的值與未知參數一律忽略（視為未提供）。兩處都有時，先看 `?` 查詢字串，其值不合法才看 `#` 內的。使用者操作造成網址更新時，`#` 內的 `embed`／`theme`／`lang` 會保留；`?` 內的本來就不會被改動。`embed` 只在載入時讀取一次。

### 嵌入與外觀

| 參數 | 值 | 預設 | 說明 |
|---|---|---|---|
| `embed` | `1` | 無（一般模式） | 只有 `1` 有效（`true`、`yes`、`0` 都無效）。 |
| `theme` | `light`、`dark` | 跟隨作業系統（`prefers-color-scheme`） | 在嵌入模式不讀取已存的偏好。**非嵌入**頁面帶 `theme` 時，只套用於這次載入，不會存起來。 |
| `lang` | `zh`、`en` | 嵌入：瀏覽器語言（`zh*`→中文、`en*`→英文，其他→中文），不讀取已存偏好；一般模式：已存偏好→瀏覽器語言 | `zh-Hant`、`zh-TW` 視同 `zh`（舊連結）。 |

### 各頁面參數（網址 `#/頁面?參數`）

頁面：`#/map` 動態地圖、`#/clusters` 聚集警示、`#/vector` 蚊媒地圖、`#/trends` 病例趨勢、`#/imported` 境外移入、`#/about` 資料說明。省略的參數用預設值，超出範圍的值會被修正為合法值。

| 頁面 | 參數 | 值 | 預設 |
|---|---|---|---|
| `#/map` | `p` | 期間：`ytd`（今年）、`py`（去年 1 月 1 日起）、`90d`（近 90 天）、`12m`（近 12 個月）、`year`（指定年份）、`custom`（自訂） | `ytd`；**1 月**為 `py`（跨年病例仍可追蹤，同舊版疾管署地圖） |
| | `year` | 搭配 `p=year`：資料涵蓋的西元年（4 位數） | 最新年度 |
| | `start`、`end` | 搭配 `p=custom`：`YYYY-MM-DD`，可跨年；超出資料範圍會修正，最長 3 年（超過時調整起始日），`start` > `end` 時自動對調 | 結束日＝今天（臺灣時間） |
| | `from`、`to` | 期間內再選的發病日子區間（`YYYY-MM-DD`），超出期間會修正 | 期間起訖日 |
| | `type` | `local`（本土）、`imported`（境外移入）、`all` | `local` |
| | `county` | 5 碼縣市代碼，如 `64000`（高雄市） | 全國 |
| | `mode` | `points`（點位）、`heat`（熱度）、`towns`（鄉鎮面量圖） | `points` |
| | `color` | `recency`（距發病日）、`type`（本土／境外） | `recency` |
| | `ns1` | `1` 顯示 NS1 快篩院所 | 關 |
| | `mv` | `1` 顯示病媒蚊風險村里 | 關 |
| | `wx` | 未來三天鄉鎮天氣預報底色：`rain`（降雨機率）、`temp`（最高氣溫） | 關 |
| | `wd` | 搭配 `wx`：預報第幾天，`0`–`2` | `0` |
| `#/vector` | `week` | `0`（最新）至 `4`（前 4 週） | `0` |
| | `county` | 同上 | 全國 |
| | `cases` | `1` 疊加近 30 天病例 | 關 |
| `#/imported` | `year` | 西元年，或 `all`（全部年度） | 最新年度 |
| | `country` | 小寫 ISO 3166-1 兩碼國碼，如 `vn` | 無 |
| | `tab` | `rank`（排行）、`adv`（疫情資訊）、`news`（國際新聞） | `rank` |
| | `adv` | `vb`（病媒傳染病）、`all`（全部）、`off`（關閉） | `vb` |
| `#/trends` | `county` | 同上 | 全國 |
| | `gran` | `day`、`week` | `week` |
| | `type` | `local`、`imported`、`all` | `local` |
| | `years` | 以逗號分隔的比較年度，如 `2026,2025,2023`（最多 8 個） | 近年預設組合 |
| `#/clusters`、`#/about` | — | 無參數 | — |

`#/map` 的期間都以「資料結束日」為準：今天（臺灣時間），但不超過最新資料年度的 12 月 31 日、也不早於最新發病日。例如 `p=90d` 永遠是最近 90 天，年度切換時不需改網址。播放時起始日固定在期間（或子區間）起點，每一步把結束日往後推一天，顏色依發病日距當日的天數；暫停時網址的 `to` 即為播放到的日期。

**舊連結相容：**沒有 `p`、但有 4 位數 `year` 或數字的 `from`／`to`（當年第幾天，1–366）的舊網址，視為 `p=year`（沒有 `year` 時為最新年度），`from`／`to` 換算成該年日期，例如 `year=2015&from=150&to=300` → `p=year&year=2015&from=2015-05-30&to=2015-10-27`；載入後網址會改寫成新格式。只有 `start`／`end` 而沒有 `p` 時視為 `p=custom`。

網址與頁面狀態同步：使用者在嵌入的地圖上調整篩選後，iframe 網址的 `#` 部分會跟著更新，「登革熱地圖 ↗」連結也會指向同一狀態。

## 3. 建議的 iframe 寫法

```html
<iframe src="https://ancientsky.github.io/denguemap/?embed=1&lang=zh#/map"
        title="登革熱病例地圖" loading="lazy"
        referrerpolicy="strict-origin-when-cross-origin" allow="fullscreen"
        style="width:100%;height:560px;border:0"></iframe>
```

- `title` 供螢幕閱讀器使用，請依頁面內容修改（例如「病媒蚊風險地圖」）。
- `loading="lazy"` 讓頁面捲到附近才載入地圖。
- 宿主若設有 CSP，需允許 `frame-src https://ancientsky.github.io`（正式網域則換成該網域）。
- 地圖類頁面請依下表固定高度；`#/trends`、`#/about` 可改用地圖送出的高度訊息自動調整（見下方「與宿主頁面同步」）。
- 若要與地圖同步縣市，`referrerpolicy` 請維持 `strict-origin-when-cross-origin`（或瀏覽器預設），不要設成 `no-referrer`（原因見下方「地圖如何知道要回報給誰」）。

### 建議高度

| 頁面 | 桌機 | 手機 | 備註 |
|---|---|---|---|
| `#/map`、`#/vector`、`#/clusters` | 560–680 px | 480–600 px | 560 px 起面板預設展開；低於 560 px 時面板自動收合，地圖面積較大。 |
| `#/imported` | 560–680 px | 480–600 px | 地球投影；不自動播放，使用者按「播放」。 |
| `#/trends`、`#/about` | 720 px 以上 | 720 px 以上 | 一般頁面版型，內容超出時在 iframe 內捲動；圖表較高，建議不要小於 640 px。 |

### 與宿主頁面同步（postMessage）

宿主頁面（例如新官網原型的「我的縣市」）可以叫地圖切換縣市，地圖也會把使用者在地圖上的操作告訴宿主，兩邊保持一致。**只在嵌入模式（`embed=1`）、且宿主 origin 在白名單內時才有作用**；一般網站與白名單外的宿主完全不受影響。

#### 訊息一覽

| 方向 | `type` | 其他欄位 | 何時送出 |
|---|---|---|---|
| 宿主 → 地圖 | `denguemap:set` | `county`：5 碼縣市代碼（如 `'64000'` 高雄市），或 `null`＝全國 | 宿主想切換縣市時。地圖**不重新載入**，以與使用者改網址相同的路徑切換目前頁面的縣市（`#` 網址與「登革熱地圖 ↗」連結一併更新，且不在瀏覽器「上一頁」留下紀錄）。只有 `#/map`、`#/vector`、`#/trends` 有縣市篩選；在其他頁面（`#/clusters`、`#/imported`、`#/about`）收到時不改變任何東西，只回報目前狀態。 |
| 地圖 → 宿主 | `denguemap:state` | `view`：目前頁面（`map`、`clusters`、`vector`、`trends`、`imported`、`about`）<br>`county`：5 碼代碼或 `null`（全國，或該頁沒有縣市篩選）<br>`caseType`：`local`／`imported`／`all`（只有 `#/map`、`#/trends`；其他頁為 `null`） | ① 載入完成後一次（宿主得知起始狀態）；② 使用者切換頁面、縣市或病例類型時（同一操作只送一次，狀態沒變不重送）；③ 每收到一則被接受的 `denguemap:set` 後一次（即使縣市沒變也回覆，宿主可當作「已收到」）。 |
| 地圖 → 宿主 | `denguemap:height` | `px`：內容高度（整數像素，含底部資訊列） | 只在 `#/trends`、`#/about`：進入頁面時與內容高度改變時（以 `ResizeObserver` 偵測，約 0.1 秒防抖，高度沒變不重送）。地圖類頁面**不送**。 |

`county` 必須完全符合格式（5 位數字字串）且是 22 縣市之一；`type` 必須完全相符（區分大小寫）；物件只能有 `type` 與 `county` 兩個欄位。**不符合的訊息一律靜默忽略、不回覆**（不會出現錯誤訊息，方便除錯時請對照上表）。

> 註：需求單原本把病例類型也寫成 `type`，但同一個物件不能有兩個 `type` 欄位（`type` 已用來區分訊息種類），所以病例類型的欄位名稱是 `caseType`。

#### 白名單

允許的宿主 origin 只寫在一個地方：`src/lib/bridge.ts` 的 `BRIDGE_ORIGINS`。

```ts
export const BRIDGE_ORIGINS = ['https://ancientsky.github.io', /* 開發模式另加 http://localhost:5173、http://127.0.0.1:5173 */];
```

- 規則：完全比對 origin（通訊協定＋主機＋連接埠，**不含路徑、不含結尾斜線**）。`http://` 與 `https://` 不同、子網域不同都算不同。
- 地圖**只接受**同時符合以下條件的訊息：嵌入模式、地圖確實在 iframe 內、訊息來自直接上層視窗（`event.source === window.parent`）、`event.origin` 在白名單內、內容通過上述格式檢查。
- 地圖**只送給**白名單內的宿主：先由瀏覽器提供的上層 origin（`location.ancestorOrigins`，Firefox 則用 `document.referrer` 的 origin）判斷，或沿用已接受訊息的 `event.origin`；不在白名單內就不送。`targetOrigin` 一律是該 origin，從不使用 `'*'`。
- 開發用的本機 origin 只在 `npm run dev`（Vite 開發伺服器）時編進程式，`npm run build` 的正式版不含。
- **正式上線**：把 `'https://ancientsky.github.io'` 換成官方網站的 origin（例如 `'https://www.cdc.gov.tw'`；若有多個正式宿主就逐一列出），重新建置部署，並同步修改宿主程式裡比對的地圖 origin。`tests/unit/bridge.test.ts` 與 `scripts/smoke.mjs` 的 `bridge` 測試以原型網域驗證，改網域時一併更新。

#### 宿主端最小範例

```html
<iframe id="dengue-map" src="https://ancientsky.github.io/denguemap/?embed=1&lang=zh#/map"
        title="登革熱病例地圖" referrerpolicy="strict-origin-when-cross-origin"
        style="width:100%;height:600px;border:0"></iframe>
<script type="module">
  const MAP_ORIGIN = 'https://ancientsky.github.io'; // 地圖站的 origin（正式版換成實際網域）
  const frame = document.getElementById('dengue-map');
  let ready = false;

  window.addEventListener('message', (event) => {
    // 兩項都要檢查：來源網域，以及確實是「這個」iframe（同網域的其他 iframe 也會通過 origin 檢查）
    if (event.origin !== MAP_ORIGIN || event.source !== frame.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'denguemap:state') {
      ready = true;
      updateMyCountyCard(msg.county); // 宿主自己的函式：同步「我的縣市」小卡
    } else if (msg.type === 'denguemap:height' && Number.isInteger(msg.px)) {
      frame.style.height = `${Math.min(Math.max(msg.px, 480), 4000)}px`; // 自訂上下限
    }
  });

  // 「我的縣市」改變時通知地圖（code 為 5 碼字串或 null）
  function setMapCounty(code) {
    if (ready) frame.contentWindow.postMessage({ type: 'denguemap:set', county: code }, MAP_ORIGIN);
  }
</script>
```

- 地圖在載入完成後才開始收訊息，請等收到第一則 `denguemap:state`（上例的 `ready`）再送 `denguemap:set`；更早送出的訊息會被忽略。若一開始就知道縣市，直接寫在 iframe 網址（`#/map?county=64000`）最快。
- `postMessage` 第二個參數請寫地圖的 origin，不要寫 `'*'`。
- 地圖類頁面（`#/map` 等）不送高度，宿主請保持固定高度；切到這些頁面時（`state.view`）可把 iframe 恢復成固定高度。

#### 為什麼這樣設計

- **為什麼不用 `'*'`**：`'*'` 代表「不管上層是誰都送」；任何人把地圖嵌進自己的網頁，就能收到使用者的操作。收訊端同理，不檢查 origin，任何網站都能操控地圖顯示的內容。白名單讓兩個方向都只對已知的官方網站有效。訊息內容雖然只是縣市與頁面名稱、不含個資，仍依最小授權原則處理。
- **為什麼要同時檢查 `event.source`**：原型階段宿主與地圖都在 `ancientsky.github.io`，同網域的任何頁面（包括其他 iframe）origin 都相同；確認訊息來自直接上層視窗（宿主端則確認來自自己的 iframe），才不會被同網域的其他頁面混入。
- **為什麼不重新載入 iframe**：重新載入會重抓地圖程式與資料、地圖閃白數秒，也會丟失使用者在地圖上調整過的其他篩選。切換縣市走與「使用者改網址」相同的路徑，網址、畫面與「開啟完整版」連結一定一致，不另外維護一套狀態。
- **為什麼只有內容頁送高度**：趨勢與資料說明是一般文件版型，高度由內容決定，宿主依實際高度調整可避免 iframe 內外兩層捲軸。地圖類頁面會填滿宿主給的任何高度，若回報高度會與宿主互相調整、造成畫面跳動，所以不送。
- **為什麼格式檢查這麼嚴格**：不認得的訊息一律忽略，日後新增訊息種類或欄位時，舊版地圖與新版宿主互不干擾，也不會把外來的字串帶進網址或畫面。

#### 地圖如何知道要回報給誰

地圖必須知道上層頁面的 origin 才能指定 `targetOrigin`。Chrome、Edge、Safari 由 `location.ancestorOrigins` 直接提供；Firefox 沒有這個屬性，改用 iframe 載入時的 `document.referrer`。因此 iframe 若設 `referrerpolicy="no-referrer"`，在 Firefox 上地圖要等宿主送出第一則被接受的 `denguemap:set` 後才知道回報對象（起始狀態不會送出）。維持預設的 `strict-origin-when-cross-origin` 即可避免。

`sandbox` 若**沒有** `allow-same-origin`，地圖的 origin 會變成 `null`，宿主無法以 origin 檢查它的訊息，本功能也無法使用；請依第 4 節設定。

### 手機注意事項

- 寬度 ≤ 760 px 時控制面板是底部的收合卡片（只顯示標題列），點開後最多佔滿 iframe 高度減 36 px。
- 地圖需**兩指**拖曳平移與縮放；單指滑動會捲動宿主頁面，並短暫顯示「請用兩指移動地圖」。
- 不要把 iframe 放在會攔截觸控手勢（如 `touch-action: none`）的容器裡。
- 底部資訊列高 32 px，已包含在 iframe 高度內，不會遮住地圖控制項與圖資來源標示。

## 4. `sandbox` 與安全性

若宿主要加 `sandbox`，最少需要：

```html
sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
```

- `allow-scripts`、`allow-same-origin`：地圖執行與載入同網域的資料、Web Worker 所需。
- `allow-popups`、`allow-popups-to-escape-sandbox`：「登革熱地圖 ↗」與外部連結在新分頁開啟；後者讓新分頁不繼承 sandbox 限制。

- NS1 快篩院所彈出視窗內的電話連結是 `tel:`；在 `sandbox` 內瀏覽器可能不會撥號（需另加 `allow-top-navigation-to-custom-protocols`，若不需要此功能可略過）。

**注意：宿主與地圖同源（same origin）時，`allow-scripts` ＋ `allow-same-origin` 的 sandbox 沒有任何隔離效果**（內嵌頁面可以直接移除自己的 sandbox 屬性或存取宿主）。原型階段兩者都在 `ancientsky.github.io` 底下（`/new_cdc_prototype/` 與 `/denguemap/`），即屬此情況。

正式上線建議：

1. 把地圖放在**官方網域的子路徑**，或**獨立的來源（origin）**（例如 `denguemap.<官方網域>`），與宿主網站不同源，sandbox 才有意義。
2. 地圖站以 HTTP **回應標頭**限制誰能嵌入：`Content-Security-Policy: frame-ancestors <官方網站 origin>`。

**限制：** `frame-ancestors` 不能寫在 `<meta http-equiv="Content-Security-Policy">` 裡（瀏覽器會忽略），而 GitHub Pages 無法自訂回應標頭，所以目前任何網站都能嵌入這個地圖。本專案的 CSP（`index.html` 內的 `<meta>`）未因嵌入模式放寬：`script-src 'self'`、無 inline script、`form-action 'none'`、`object-src 'none'` 都維持原樣。

其他安全設計：網址參數只接受白名單值，不合法的一律丟棄，絕不原樣輸出到頁面；頁面內容一律以 `textContent` 產生，不使用 `innerHTML`；仍保留 `<meta name="referrer" content="strict-origin-when-cross-origin">`。

## 5. 驗證方式

```bash
npm run build && npm run smoke      # 含嵌入模式測試
SMOKE_PASSES=embed npm run smoke    # 只跑嵌入模式
SMOKE_PASSES=bridge npm run smoke   # 只跑與宿主同步（postMessage）
SMOKE_PASSES=period npm run smoke   # 期間選擇、跨年、逐日播放、舊連結、嵌入帶期間參數、2027 年度切換
npx vitest run tests/unit/embed.test.ts tests/unit/bridge.test.ts
```

`npm run smoke` 的嵌入測試涵蓋：動態地圖、蚊媒地圖、境外移入 × 中／英 × 淺／深色 × 800×560 桌機與 390×600 手機（以 `?embed=1&theme=…&lang=…` 載入）：檢查標題與導覽隱藏、「開啟完整版」連結（同頁面、無 `embed`、`_blank`＋`noopener noreferrer`）、佈景與語言、無主控台錯誤與 CSP 違規、`localStorage` 未被寫入；另在跨來源的真實 iframe 內驗證未按 Ctrl 的滾輪不會縮放地圖（宿主頁面照常捲動）、按 Ctrl 則會縮放。截圖輸出到 `test-results/screens/embed-*.png`。

`bridge` 測試：以 Playwright 攔截請求，把測試用宿主頁面放在**真正的白名單 origin** `https://ancientsky.github.io/new_cdc_prototype/` 上（正式版程式不含任何測試用開關），地圖放在另一個 origin，驗證：載入後宿主收到一次起始狀態；宿主送 `denguemap:set` 後縣市切換、iframe 沒有重新載入、`#` 網址與「開啟完整版」連結跟著更新、宿主收到回覆；格式錯誤的訊息不改變狀態也不回覆；在 iframe 內切換縣市與病例類型時宿主收到狀態；`#/trends` 送出整數高度、地圖頁不送高度；`#/about` 收到 `set` 不改變任何東西。另以白名單外的宿主 `https://evil.test` 驗證：它送的訊息不改變地圖，地圖也不送任何訊息給它。截圖：`test-results/screens/bridge-host.png`。單元測試 `tests/unit/bridge.test.ts` 涵蓋 origin 比對、訊息格式檢查與狀態計算。

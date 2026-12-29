# 資料契約（`public/data/`）

前端只讀這些檔案；資料管線（`scripts/data/`）只寫這些檔案。所有日期字串為台灣時區的 `YYYY-MM-DD`。
所有縣市／鄉鎮代碼採內政部代碼（同 `taiwan-atlas` 的 `COUNTYCODE`／`TOWNCODE`，例：高雄市 `64000`、前鎮區 `64000090`）。
JSON 一律 UTF-8、無縮排（minified）。

## manifest.json（每次都會重寫；前端先讀它）

```jsonc
{
  "schema": 1,
  "generatedAt": "2026-10-16T12:00:00Z",          // ISO UTC
  "latestOnset": "2026-10-14",                   // 全部病例中最新發病日
  "years": [1998, 1999, /* … */ 2026],           // 有 cases/{year}.json 的年份
  "sources": {                                    // 每個來源一筆
    "cases":    { "ok": true, "stale": false, "fetchedAt": "…", "records": 105232 },
    "imported": { "ok": true, "stale": false, "fetchedAt": "…", "records": 894 },
    "notices":  { "ok": true, "stale": false, "fetchedAt": "…", "records": 40 },
    "clusters": { "ok": true, "stale": false, "fetchedAt": "…", "records": 0 },
    "vector":   { "ok": true, "stale": false, "fetchedAt": "…", "records": 318,
                  "periodStart": "2026-09-06", "periodEnd": "2026-10-10" },
    "ns1":      { "ok": true, "stale": false, "fetchedAt": "…", "records": 2316, "sourceDate": "2016-06-03" }
  },
  "warnings": [                                   // 資料品質警示（見下）；沒有問題時為 []
    { "code": "cases-shortfall", "year": 2023, "type": "local", "got": 951, "expected": 24794 },
    { "code": "imported-shortfall", "got": 294, "expected": 894 },
    { "code": "imported-shortfall", "year": 2023, "got": 53, "expected": 271 }
  ],
  "files": { "summary.json": "a1b2c3d4", "cases/2026.json": "…" }   // 內容 sha256 前 8 碼，前端用作 ?v= 快取鍵
}
```
**來源狀態（`sources.*`）**（`cases`／`imported` 的 `ok`／`stale` 只指「當年」，並多了 `keptYears`／`yearsFetchedAt`，見文末「v3 增補」）

| `ok` | `stale` | 意義 |
|---|---|---|
| `true` | `false` | 這次抓取並驗證成功 |
| `false` | `true` | 這次抓取／驗證失敗，沿用上一版檔案（`fetchedAt`、`records` 等維持上一版的值） |
| `false` | `false` | 從未成功抓取過（沒有任何檔案；`fetchedAt: null`、`records: 0`） |

`fetchedAt` 是該份資料實際成功抓取的時間。manifest 只在「任何資料檔雜湊、`warnings` 或來源 `ok`／`stale` 旗標改變」時重寫，因此資料沒變時 `generatedAt`／`fetchedAt` 不會前進（排程每小時檢查一次，但不會每次都 commit）。

**`warnings`**（決定性、不含時間戳記；依 `code`、`year`、`type` 排序）：以目前已提交的資料對照固定的歷史基準（2026-10-16 觀測值，不隨新資料更新），任何計數低於基準的 80% 就產生一筆，讓前端能誠實標示上游資料短缺。
- `cases-shortfall`：`{ code, year, type: "local"|"imported", got, expected }`，逐年（1998 起）、逐類型比對 `cases/{year}.json` 的病例總數。
- `imported-shortfall`：`{ code, got, expected }`（無 `year`）為 `imported.json` 全部筆數對基準 894（2023-01-01..2026-10-14）；`{ code, year, got, expected }` 為逐年比對（基準 2023: 271、2024: 203、2025: 229、2026: 191）。

## geo/admin.topo.json

TopoJSON（由 taiwan-atlas `towns-10t.json` 精簡、量化），兩個 object：
- `counties`：properties `{ "code": "64000", "zh": "高雄市", "en": "Kaohsiung City" }`
- `towns`：properties `{ "code": "64000090", "county": "64000", "zh": "前鎮區", "en": "Qianzhen District" }`

名稱一律用「臺」→ 保留內政部原字（taiwan-atlas 用「台」者，管線統一轉為「臺」）。

## cases/{year}.json（每年一檔，依發病日年份）

```jsonc
{
  "year": 2026,
  "pts": [[120.54640, 24.07601, "10007010"], …],   // 本檔用到的唯一座標：[lng, lat, townCode|null]，5 位小數
  "c":   [[268, 0, 0, 1], …]                       // [dayOfYear(1-366), ptIndex, imported(0|1), count]
}
```
`c` 依 dayOfYear 遞增排序；同日同點同類別合併 count。

**年度切換：**年份依臺灣日期決定。1 月 1 日（臺灣時間）起，當年的檔案一定存在並列入 `manifest.years`，尚無病例時為 `{"year": 2027, "pts": [], "c": []}`；此時 `manifest.latestOnset` 可能仍在前一年。新年度沒有歷史基準，`cases-shortfall` 警示與縮水檢查只對照前一版檔案。前端「動態地圖」可跨年讀取多個年度檔（依座標合併同一最小統計區）。

## trend.json

```jsonc
{
  "start": "1998-01-01",
  "end": "2026-10-16",                       // 產生日（含）
  "national": { "local": [0, 1, …], "imported": [ … ] },   // 每日計數，長度 = end-start+1
  "county": {                                // 稀疏：[dayIndex, count]（dayIndex 自 start 起算 0-based）
    "64000": { "local": [[6200, 3], …], "imported": [[…]] }
  }
}
```

## summary.json

```jsonc
{
  "asOf": "2026-10-16",
  "latestOnset": "2026-10-14",
  "year": 2026,
  "ytd":   { "local": 14, "imported": 185 },
  "last7": { "local": 0, "imported": 5 },
  "last14":{ "local": 1, "imported": 12 },
  "last30":{ "local": 3, "imported": 33 },
  "prevYtd": { "local": 20, "imported": 160 },        // 去年同期（1/1 到去年同月同日）；year 於 1/1 切換，ytd 可為 0，last7/14/30 跨年計算
  "byCounty": { "64000": { "local": 10, "imported": 32,
                           "last14": { "local": 1, "imported": 4 },
                           "last30": { "local": 3, "imported": 9 } } },   // local/imported 為今年累計；last14/last30 為該縣市近 14/30 天
  "topTowns14": [["64000090", 2, 0]],                 // 近 14 天 [townCode, local, imported]，依 local 遞減，最多 20
  "townNames": { "64000090": { "county": "64000", "countyZh": "高雄市", "countyEn": "Kaohsiung City", "zh": "前鎮區", "en": "Qianzhen District" } }
                                                      // topTowns14 中各鄉鎮的名稱（內政部名稱，臺字；英文來自 taiwan-atlas），供外部網站（如新官網疫情小卡）不需代碼表即可顯示
}
```

### byCounty 欄位說明

- `local`、`imported`：該縣市今年累計（1/1 至 `asOf`）。
- `last14`、`last30`：該縣市近 14、30 天病例數，窗口定義與全國 `last14`、`last30` 完全相同（發病日 > `asOf` 往前 N 天，且 ≤ `asOf`），可跨年。舊版檔案可能沒有這兩個欄位，讀取端請視為「未提供」。
- **`byCounty` 只列出有病例的縣市**：今年累計有病例，或近 30 天有病例者。沒有出現的縣市，讀取端一律視為 0（例如新官網原型對缺席的縣市顯示「今年尚無通報病例」）。
- 每年 1 月初，近 30 天會包含去年底的病例，因此可能出現 `local`、`imported` 皆為 0，但 `last30` 大於 0 的縣市；這是正常現象，不是資料錯誤。
- 各縣市 `last14` 不大於 `last30`；各縣市加總不大於全國 `last14`、`last30`，因為無法對應到鄉鎮的病例不屬於任何縣市。

為什麼只列出有病例的縣市，而不是固定列出 22 個縣市？因為這樣檔案較小；對既有讀取端向下相容（舊欄位與舊行為不變，新欄位僅為追加）；而且既有的消費端已經依賴「沒有出現就是沒有病例」這個行為，若改成全列，反而可能改變它們的判斷。

## imported.json

```jsonc
{
  "from": "2023-01-01", "to": "2026-10-14",
  "countries": {
    "vn": { "zh": "越南", "lat": 14.06, "lng": 108.28,
            "byYear": { "2023": 60, "2026": 50 },
            "byMonth": { "2026-01": 4 } }
  }
}
```
國碼為小寫 ISO 3166-1 alpha-2。台灣端點固定 `[120.98, 23.97]`，前端常數即可。

## notices.json

```jsonc
{ "vn": [ { "date": "2026-09-29", "headline": "越南-登革熱", "text": "…", "url": "https://www.cdc.gov.tw/…" } ] }
```
只收近 365 天有移入病例的國家；每國最多 5 則，依日期遞減。`headline`/`text` 做 NFKC 正規化（原資料有「⾰」相容字）、去除 HTML、長度上限 600 字；`url` 必須以 `https://www.cdc.gov.tw/` 開頭，否則設為 `null`。

## vector.json

```jsonc
{
  "updated": "2026-10-12",
  "weeks": [["2026-10-04", "2026-10-10"], …],      // 5 週，最新在前
  "villages": [
    // [county 中文, town 中文, village 中文, lng, lat, villCode|null, overall, weeksData]
    // overall/顏色碼：0=無資料(灰) 1=低風險(黃) 2=注意(橘) 3=危險(紅)
    // weeksData：與 weeks 對齊，每週 [color, breteauLevel|null, ovitrapPos%|null, gravitrapPos%|null]
    ["屏東縣", "屏東市", "大同里", 120.48788, 22.66994, "10013010025", 3, [[3, null, 60, null], …]]
  ],
  "surveyed": { "10013": { "villages": 120, "total": 464 } }   // 各縣市近 5 週有調查的村里數／總村里數
}
```
只輸出 5 週內至少一週非灰色的村里。`villCode` 由名稱比對 taiwan-atlas `villages` 取得（台/臺正規化），比對不到為 `null`。

## geo/vector-villages.topo.json

TopoJSON，object `villages`：只含 vector.json 中 `villCode` 非 null 的村里多邊形，properties `{ "code": "10013010025" }`。

## clusters.json

```jsonc
{ "type": "FeatureCollection", "fetchedAt": "…", "features": [
  { "type": "Feature", "geometry": { /* Polygon/MultiPolygon，座標 5 位小數 */ },
    "properties": { "county": "屏東縣", "town": "屏東市", "village": "長安里", "code1": "A1301-59-004", "count": 2, "lastOnset": "2026-10-09" } } ] }
```
只保留上列 properties（白名單）。

- 上游（`GetDengueCluster_New`）實際欄位為 `CODE1`、`COUNTY`、`TOWN`、`VILLAGE`、`COUNT`、`lon`、`lat`（2026-10-19 第一次取得非空資料時確認），**沒有發病日**。
- `lastOnset` 由本站病例資料推得：近 60 天本土病例中，座標（最小統計區中心點）落在該多邊形內的最近發病日；找不到時為 `null`。

## ns1.json

```jsonc
{ "sourceDate": "2016-06-03",
  "h": [["長庚紀念醫院", "臺北市松山區敦化北路199號", "02-27135211", 121.54962, 25.05551, "1101010012", "63000"], …] }
```
`[name, address, tel, lng, lat, hospID, countyCode]`。

---

## v2 增補（2026-10-17）

### imported.json：新增 `events`

```jsonc
{ "from": "2023-01-01", "to": "2026-10-14", "countries": { … },
  "events": [[0, "ph", 1], [3, "vn", 2], …] }   // [dayIndex(自 from 起算 0-based), 國碼, 當日病例數]，依 dayIndex、國碼排序
```
供境外移入地球的逐日播放動畫使用。

### travel.json（新檔；來源：ancientsky/safetravel 的 `web/data/alerts.json`、`epidemics.json`）

```jsonc
{
  "updated": "2026-10-16T21:17:38+08:00",          // safetravel 資料的 generated_at（原樣，ISO 含時區）
  "levels": { "1": { "zh": "第一級：注意", "en": "Level 1: Watch", "adviceZh": "提醒遵守當地的一般預防措施", "adviceEn": "Practice usual precautions" }, "2": { … }, "3": { … } },
  "diseases": {                                     // 只收蚊媒傳染病；key 固定
    "dengue": { "zh": "登革熱", "en": "Dengue" }, "chikungunya": { … }, "zika": { … },
    "yellowFever": { … }, "malaria": { … }, "japaneseEncephalitis": { … }, "westNile": { … }
  },
  "countries": {                                    // 國碼小寫 ISO2；只收有任何有效建議的國家
    "vn": { "zh": "越南", "en": "Vietnam",
            "level": 1,                             // 所有疾病中最高等級（含全球性建議）
            "vb": [ { "d": "dengue", "level": 1, "since": "2025-06-01", "areaZh": "", "areaEn": "" } ] }  // 蚊媒疾病的建議（可空）
  },
  "news": [                                         // 蚊媒疾病的國際疫情新聞，近 2 年，依 date 遞減，最多 300 則
    { "id": "…", "date": "2026-10-15", "d": ["dengue"], "countries": ["vn", "th"],
      "headlineZh": "…", "headlineEn": "…", "summaryZh": "…", "summaryEn": "…",
      "url": "https://www.cdc.gov.tw/…" }           // 非 https://www.cdc.gov.tw/ 開頭者為 null
  ]
}
```
疾病對照（safetravel 中文病名 → key）：登革熱→dengue、屈公病→chikungunya、茲卡病毒感染症→zika、黃熱病→yellowFever、瘧疾→malaria、日本腦炎→japaneseEncephalitis、西尼羅熱→westNile。一則新聞的 `disease_zh` 可能以逗號列出多個病名，只要含任一蚊媒病名就收，`d` 只列蚊媒的 key。所有文字 NFKC、去 HTML、長度上限 600。

### geo/world.topo.json（新檔，建置時由 npm `world-atlas` 產生；不需每次重抓）

TopoJSON，object `countries`，properties `{ "iso2": "vn" }`（以 `i18n-iso-countries` 由 numeric id 轉 alpha-2，轉不到的國家略過；不含南極洲）。必須包含新加坡（sg）、馬爾地夫（mv）等小國（用 50m 版再簡化），gzip ≤ 120 KB。國名由前端 `Intl.DisplayNames` 產生。

### manifest.sources.travel

`{ "ok", "stale", "fetchedAt", "records"(新聞則數), "updated"(= travel.updated) }`，語意同其他來源。

### v2 實作備註

- `imported.json.events` 同一天同一國的多筆已合併；全部 `events` 的病例數總和等於 `countries.*.byYear` 的總和（manifest `imported.records`）。舊的（尚未重建的）`imported.json` 可能沒有 `events`，前端需容忍。
- `travel.levels.*.zh` 經 NFKC（全形冒號變半形 `:`），並去掉 safetravel 原文結尾的英文括號（「第一級:注意（Watch）」→「第一級:注意」）。
- `travel.countries.*.vb[].since` 為建議生效日；來源日期無效時為 `null`。`level` 由有效建議重新計算（不採用來源的 `max_level`）。
- `travel.news` 的 2 年視窗以台灣日期 `today` 往前 730 天計；`d` 順序固定為 dengue, chikungunya, zika, yellowFever, malaria, japaneseEncephalitis, westNile。
- 驗證：有效國家 < 150 或缺任一 `levels` 即視為來源失敗（保留前一版 `travel.json`，manifest 標 `stale`）。安全上限：單一檔案 8 MB。環境變數 `TRAVEL_BASE_URL` 可覆寫來源路徑。
- `geo/world.topo.json` 每次執行都從 `world-atlas`（countries-50m）離線重建（約 0.5 秒，位元組穩定，無變動即不寫檔）；不屬於 manifest 的 `sources`。

---

## v3 增補（2026-10-17）：逐年接受、凍結歷史、manifest 逐年欄位

上游（疾管署後端）會間歇地只回傳 2023–2025 被截斷的歷史（2026 與 ≤2022 一直完整，數分鐘到數小時後恢復）。管線因此改為「逐年獨立接受」：

- **作用中年份（ACTIVE）** = 台灣當年與前一年（一月時涵蓋 ≥13 個月）。排程的一般執行只抓這兩年（4 次 `GetDengueLocation`：每年 × 本土／境外）。**凍結年份**（≤ 當年−2）沿用已提交的 `cases/{year}.json`，不抓取；檔案不存在或損毀時才補抓（bootstrap）。跨年（台灣 01-01）時前年自動變為凍結。
- **每週完整驗證（full）**：`DATA_FULL=1`、workflow_dispatch 的布林輸入 `full`、或每週日 03:41（台灣；cron `41 19 * * 6`）。抓全部年份（58 次）；凍結年份只在新的總數 ≥ 已提交總數 − 容許量時才取代（成長或極小修正），否則沿用並記錄。
- **接受規則**（每個 `(年, 本土|境外)` 各自判斷）：新總數 ≥ 已提交檔案的總數 − 容許量（`max(5, 2%)`；該年沒有已提交檔案時對照固定的 REFERENCE_COUNTS）。被拒的組合沿用已提交檔案中該類型的資料（兩類都被拒則整檔沿用），並只重抓被拒的組合（預設等 90 秒、再等 180 秒，最多再試 2 次）。抓取失敗（HTTP 錯誤）的組合同樣沿用，不重試。`DATA_ALLOW_SHRINK=1` 略過。
- 該年沒有已提交檔案卻被拒 → 整個 `cases` 來源失敗（無從沿用）。
- `trend.json`／`summary.json` 每次由「新抓到的列 + 沿用年份由已提交的 `cases/{year}.json` 還原的列」重建（還原是 `buildYearFile` 的反函數，位元組一致）。**當年未被接受時不更新** `trend.json`／`summary.json`（其他被接受的年份檔仍會寫入）。
- `imported.json`（`GetImportedData` 一次回傳全部）逐「發病年」合併：該年事件數 ≥ 已提交 − 容許量就採用新事件，否則沿用已提交 `events` 中該年的事件；`countries`／`byYear`／`byMonth`／`from`／`to` 由合併後的事件重建（有沿用年份時國名與座標維持已提交值，避免來回跳動）。被拒的年份會重抓整個呼叫（最多再 2 次）。已提交檔案若是 v2 之前的（沒有 `events`），無法沿用任何年份，被拒時整個來源失敗。

### manifest：`sources.cases`／`sources.imported` 新增欄位

```jsonc
"cases": {
  "ok": true, "stale": false,            // 現在只指「當年」：當年被接受即 ok:true，即使較舊年份被沿用
  "fetchedAt": "2026-10-17T00:28:59Z",    // 當年成功抓取的時間
  "records": 105233,
  "keptYears": [2025],                    // 這次沿用上一版資料的年份（含只沿用了其中一類的年份）；沒有時 []
  "yearsFetchedAt": { "2025": "…Z", "2026": "…Z" }   // 各年最後一次「資料有變」或「由沿用恢復」的時間
}
```
- `ok:false, stale:true`：當年被拒（或整個來源失敗）；`fetchedAt`／`records` 維持上一版值，但 `keptYears`／`yearsFetchedAt` 反映這次的狀況（較舊年份仍可能已更新）。`keptYears` 此時含當年。
- `yearsFetchedAt[year]` 只在 (a) 該年檔案內容改變、(b) 該年由 `keptYears` 恢復、(c) 該年原本沒有記錄 時才更新；內容沒變的成功重抓不改動它，因此 manifest 不會每次都重寫。至少涵蓋作用中年份；凍結年份在第一次被抓（bootstrap 或 full）後出現。
- manifest 在「檔案雜湊、`warnings`、`ok`／`stale`、`keptYears` 或 `yearsFetchedAt` 任一改變」時才重寫。
- `warnings`（cases-shortfall／imported-shortfall）仍以已提交的檔案對照 REFERENCE 計算。

## v6 增補（2026-11-26）：逐月合併、只在網站過時時警告、每小時排程

觀察（2026-11 的執行紀錄與直接查詢）：上游會間歇地少掉**一整段日期**，而且這段缺口會移動。例如 11/25 16:43 時 2025 年 1–11 月、2024 大部分、2023 年 10 月後全部消失，12 月與 2026 完整；同日 03:21 則是 2026 全年空白。缺口狀態會持續數分鐘到數小時，換查詢方式（整年、全部類型、其他端點）都一樣。

- **逐月合併**：某個 `(年, 本土|境外)`（或 imported 的某年）在重試後仍低於已提交總數時，不再整年沿用，而是逐月比較。某月新數 ≥ 已提交 − ⌊2%⌋ 就採用新資料，否則沿用已提交的該月。逐月比較**沒有** `max(5, …)` 的絕對容許量，以免小月份被整個吃掉。所以「舊月份有缺口、近月份有新病例」時，新病例照樣上線。真正的小幅下修要等到「整年通過」的那次執行才會整年取代。
- **`ok`／`stale` 的意義**：只要「本月與上個月」都是從上游取得（沒被沿用），而且當年沒有抓取失敗，`cases`／`imported` 就是 `ok:true`，`trend.json`／`summary.json` 照常重建。近兩個月被沿用時，才是 `ok:false, stale:true`，此時不更新 trend／summary。
- `keptYears` 仍列出「有任何資料被沿用」的年份（前端提示用）。執行結果另有 `keptMonths: [{year, type, months}]`（只在執行紀錄與 step summary 中，不寫入 manifest）。
- **執行註記**：只在網站真的過時時（當年近兩個月沒更新，或來源失敗）才輸出 `::warning::`；沿用了較舊的月份只輸出 `::notice::`。
- **排程改為每小時**（`23 * * * *`），增加碰到完整資料的機會；GitHub 在尖峰時本來就會略過不少排程。
- 診斷探測改為探測實際被拒的「年份 × 類型」（優先當年），不再固定探測本土。

## v7 增補（2026-11-26）：疾管署開放資料（Dengue_Daily.csv）

疾管署開放資料比原網站後端完整。例如 2023 年 9 月本土病例：開放資料 9,233 例，本站原本只有 7,606 例。這段資料是本站第一次複製歷史時，後端正好缺漏所致。開放資料只允許台灣 IP 下載，所以由台灣的電腦定時上傳到 `ancientsky/dengue-opendata` 的 `latest` release（見 `tools/opendata-uploader/README.md`），管線透過 `OPENDATA_URL` 讀取；本機也可用 `OPENDATA_FILE=…/Dengue_Daily.csv` 讀檔。

- **新鮮度與完整性**：上傳器每次成功都更新 `Dengue_Daily.meta.json`（`downloadedAt`、`sha256`、`lines`）。管線在以下情況不使用開放資料，退回只用後端：下載時間超過 3 天、CSV 的 SHA-256 與 meta 不符、資料最新研判日超過 45 天、轉址到 GitHub 以外的主機、少於 10 萬列。沒有發布時輸出 notice；過期或損壞時輸出 warning。
- **病例點位（2021 年起）**：開放資料的「最小統計區中心點」與後端座標相同，因此逐點合併。每個（發病日、本土／境外、點位）取兩者中較大的病例數，任一邊缺的病例都補上，兩邊都有的只算一次。合併發生在逐年接受檢查**之前**，所以後端有缺口時不會被判定為縮水，也不會重試。凍結年份（2021–當年−2）也會合併，等於一次性補齊歷史，之後只會增加。2020 年以前開放資料沒有座標，仍只用後端。
- **境外移入（2023 年起）**：開放資料只有國名，以後端／已提交檔案的國名對應國碼（`印尼`、`中國`、`孟加拉國` 三個別名另外對照）。每個（發病日、國家）取較大值；對不到的國名略過並記錄於 `opendata.unmapped`。
- 沒有座標的病例（2026 年約 8 例）不會出現在點位地圖，與後端一致。
- 不發布個案層級的通報日、研判日、年齡、性別；通報延遲只用於預測模型的參數估計（`docs/forecast.md`）。

### 診斷（不入庫）

每個 asmx 請求都記錄狀態碼、耗時、位元組、回應 `Date`、`Server`／`X-Powered-By`，以及 `ARRAffinity` cookie 值的 8 碼雜湊（絕不輸出 cookie 本身）。任何年份被拒時執行一次探測：對被截斷的一年再發 4 次本土 `GetDengueLocation`（每次新連線 `Connection: close`、不帶 cookie、間隔 5 秒），外加每個已見過的實例各 1 次（帶回該實例的 cookie，最多 4 個），並把表格（attempt／instance／year／records／cases／truncated）與一句結論（「truncation correlates with instance X」／「all instances truncated → data-state issue upstream」／…）以及一行 JSON 健康紀錄寫入 `$GITHUB_STEP_SUMMARY`。這些資訊不寫入 repo。

## v4 增補（2026-10-19）：weather.json（只供內部預測頁）

不列入 `manifest.sources`（不影響全站的「資料更新延遲」提示），但與其他檔案一樣列在 `manifest.files` 以版本化載入。

```jsonc
{
  "updated": "2026-10-19",        // 臺灣日期；同一天內不重抓（管線每小時跑一次）
  "week0": "2001-01-01",          // 第 0 週的星期一；第 w 週 = week0 + 7w 天起的 7 天
  "weeks": 1347,                  // 每條序列的週數（到本週為止）
  "county": { "67000": "467410", … },   // 縣市 → 代表測站（無署屬有人站的縣市用鄰近低地測站）
  "series": {
    "467410": {
      "name": "臺南", "lat": 22.9932, "lng": 120.2047,
      "normals": { "t": [17.9, …], "r": [20.7, …] },  // CWA 1991–2020 月平均氣溫 °C、月雨量 mm（C-B0027-001）
      "normalsFrom": "cwa",       // cwa；或 power（CWA 沒有該站月平均時改用 NASA POWER 氣候值，歷史不做校正）
      "t": [182, …, null],        // 週平均氣溫 × 10（°C）
      "r": [5, …, null],          // 週雨量（mm）
      "s": "ppp…ccc-",            // 每週來源：c = CWA 觀測、p = NASA POWER 經測站月平均校正、- = 缺
      "daily": { "start": "2026-08-21", "t": [285, …], "r": [0.0, …] }  // 最近 60 天 CWA 日資料（× 10 / mm），用來湊滿整週
    }
  }
}
```

- **即時**：CWA 開放資料 C-B0024-001（加 `Date` 參數可取得最近約 31 天逐時觀測），每日彙整後，整週到齊才寫入週序列。
  金鑰來自 GitHub Actions secret `CWA`（環境變數 `CWA_KEY`），只放在送往 `opendata.cwa.gov.tw` 的 `Authorization` 標頭，不寫入檔案或紀錄。
- **歷史**：CWA API 沒有多年逐日資料，2001 年起的歷史改用 NASA POWER（T2M、PRECTOTCORR），
  依各測站 2002–2020 月平均與 CWA 1991–2020 月平均的差（氣溫）或比（雨量）校正。第一次執行或手動勾選 `weather_history` 時才抓。
- 測站遷移：設定的測站若已撤銷，依 C-B0074-001 的 `NewStationID` 改用新站（例：高雄 467440 → 467441），月平均沿用舊站；
  `county` 與 `series` 的鍵都是實際使用的新站代碼。
- 沒有金鑰（本機、測試）時此來源略過，既有檔案不動。

## v5 增補（2026-11-03）：alerts.json（防疫公告）

由 `scripts/alerts/build.mjs` 在**建置時**從 `content/alerts/*.json` 產生（不是資料管線寫的、不進 git、不列在 manifest），
前端以 `cache: 'no-cache'` 讀取。格式與編輯流程見 [`docs/alerts.md`](alerts.md)。

- `alerts.json`：生效中與結束 7 天內的公告（全文，格式如下）。
- `alerts-index.json`：所有公告的摘要 `{ generatedAt, alerts: [{ id, title, titleEn, county, town, countyZh, countyEn, townZh, townEn, issuedAt, validUntil, issuer, villages: 數量, stations: 數量 }] }`。
- `alerts/<id>.json`：單則公告全文（同下方 `alerts[]` 的元素），歷史查詢點選時載入；前端先檢查 id 格式才請求。

```jsonc
{ "generatedAt": "2026-11-03",
  "alerts": [{ "id", "title", "titleEn", "county", "town", "countyZh", "countyEn", "townZh", "townEn",
               "issuedAt", "validUntil", "issuer", "sourceUrl", "note", "noteEn",
               "villages": [{ "code": "64000110007", "zh": "港南里", "en": "Gangnan Vil.", "town": "小港區" }],
               "exposureSites": [{ "name", "address", "from", "to", "note", "lng", "lat" }],
               "screeningStations": [{ "name", "address", "dates", "hours", "lng", "lat" }],
               "area": { "type": "FeatureCollection", "features": [/* 村里界線，properties.code */] } }] }
```

## v6 增補（2026-12-29）：town-forecast.json（鄉鎮市區天氣預報）

動態地圖「未來三天天氣預報」圖層用。與 weather.json 相同：不列入 `manifest.sources`，列在 `manifest.files`；沒有金鑰時略過，既有檔案不動。

```jsonc
{
  "updated": "2026-12-29T10:23:00Z",   // 預報內容上次「變動」的時間（內容相同時整個檔案不變，不產生 commit）
  "days": ["2026-12-30", …],           // 1–4 個臺灣日期，遞增
  "wx": ["多雲", "陰短暫雨"],            // 天氣現象文字表（中央氣象署原文）
  "towns": {
    "64000110": [[0, 24, 18, 20], …, null]   // 每個日期一筆：[wx 索引|null, 最高溫 °C, 最低溫 °C, 降雨機率 %|null]；null = 該日無預報
  }
}
```

- 來源：CWA 開放資料 F-D0047-003 … -087（各縣市「未來 1 週逐 12 小時」鄉鎮預報，每縣市一次請求，共 22 次），以 `Geocode` 對應鄉鎮代碼。
- 一天 = 當日開始的 12 小時時段（白天 06–18、夜間 18–次日 06）：最高／最低溫取極值，降雨機率取較高的時段，天氣現象取白天。
  當日白天時段已結束就從隔天開始。降雨機率約只提供 3 天，之後為 `null`（不是 0%）。
- 檔案保留 4 天，前端只顯示今天起（18:00 後為明天起）最多 3 天；過期的日期不顯示。
- 個別縣市抓取失敗時沿用該縣市上一版（依日期對應）；全部失敗則保留舊檔。

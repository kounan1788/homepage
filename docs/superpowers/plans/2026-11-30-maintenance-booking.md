# 点検・整備のLINE予約と予約管理シート Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** お客様がLINEの予約フォームで作業を選び、空いている時間枠から点検・整備を予約できるようにする（その場で確定）。予約は新しいスプレッドシートで一覧・カレンダー・検索・設定とともに管理し、前日17時台に公式LINEで確認メッセージを送る。

**Architecture:** 新しいスプレッドシートに紐づく新しいGAS（コンテナバインド）が、空き枠の計算と予約の書き込みを担う。書き込みはロックの中で空きを確かめ直す。計算・判定・文面は外部APIを使わない純粋な関数として `rules.gs`・`messages.gs` に置き、vitest から `node:vm` で読み込んでテストする。サイト側は新しいページ（LIFF）と新しいServer Actionで、休業日（`lib/businessDays.ts`）を除き、LINEのIDトークンを検証してGASへ中継する。

**Tech Stack:** Next.js 14.2（App Router, Server Actions）, TypeScript, `@line/liff` 2.31, vitest 3, Google Apps Script（V8）

**Spec:** `docs/superpowers/specs/2026-11-30-maintenance-booking-design.md`

## Global Constraints
- **既存の車検の仕組みのファイルは、1行も変えない、読み込みもしない**：`app/shaken-booking/`・`app/shaken/`・`app/shaken-reminder/`・`app/actions/requestShakenBooking.ts`・`app/actions/registerShakenReminder.ts`・`lib/shakenBooking/`・`lib/shakenCalendar/`・`components/ShakenAvailabilityCalendar.tsx`・`docs/gas/reminder.gs`・`docs/gas/shaken-calendar.gs`。
- 読み込んでよい共通部品（中身は変えない）：`lib/businessDays.ts`（`isClosedDay`）、`lib/line/verifyLineUserId.ts`（`verifyLineUserId`）、`lib/chatFlow.ts`（`TEL`・`LINE_URL`）、`components/` の見た目部品（`SiteHeader`・`SiteFooter`・`Breadcrumb`・`ArrowRight`）、`lib/utils.ts`（`cn`）。これら以外の既存ファイルを変えたくなったら作業を止めて確認する（唯一の例外は Task 9 の `app/privacy/page.tsx` への追記）。
- コメント・docstring・TODOはすべて日本語。変数名・関数名は英語。既存のスタイル（4スペース、シングルクォート）に合わせる。
- 新しい依存関係は追加しない。
- 同じ時間に作業できる台数の初期値は **1**。枠の長さの初期値は **30分**。受付時間の初期値は **平日 9:00〜18:00、土曜 9:00〜17:00、日曜なし**。予約できる期間は **明日から60日先まで**、締切は **前日の17:00**、1人（LINE userId）が持てる先の予約は **3件まで**。
- 初期の作業メニュー：**タイヤ交換 30分／オイル交換 30分／12ヶ月点検 90分**（いずれもホームページで選べる）、**車検（所要時間なし・1日の上限2・ホームページで選べない）**。
- 状態の値は `予約済`・`来店済`・`キャンセル` の3つ。空き枠の計算・警告では `キャンセル` 以外を予約として数える。
- 受付番号は `M-0001` 形式（4桁ゼロ埋め、9999を超えたら桁を増やす）。
- 完了画面の見出しは「ご予約を承りました」。確定であることをはっきり示す。
- 環境変数（車検とは別名）：`MAINTENANCE_GAS_URL`・`MAINTENANCE_GAS_SECRET`（サーバー）、`NEXT_PUBLIC_MAINTENANCE_LIFF_ID`・`NEXT_PUBLIC_MAINTENANCE_BOOKING_ENABLED`（画面）。共通の値として `NEXT_PUBLIC_LINE_BASIC_ID`・`LINE_LOGIN_CHANNEL_ID` を読む（新しいLIFFアプリは、既存と同じLINEログインチャネルに追加する）。
- 日付・時刻は常に日本時間（JST、UTC+9固定）で扱う。Vercel・GASのサーバー時刻（UTC）に左右されないこと。
- このフォルダはgitリポジトリではない。各タスクの最後は「Commit」の代わりに、そのタスクのテストと `npx tsc --noEmit` が通ることを確かめる。

## Review Focus
1. **終わりと始まりが同じ時刻の予約**（10:00〜11:30 の予約がある日に 11:30 開始）：重ならないので選べる。閉店時刻ちょうどに終わる作業も選べる。→ Task 2 のテスト。
2. **スタッフが30分刻みでない時刻で手入力した予約**（10:15〜10:45）：その時間にかかる枠（10:00・10:30）はふさがる。→ Task 2 のテスト。
3. **設定シートの打ち間違い・空欄**（枠の長さが0や文字、終了が開始より前）：落ちずに初期値を使う。受付時間が読めない曜日は「受付なし」にする（全部を開けてしまわない）。→ Task 1 のテスト。
4. **締切と日付の境目**（JST 16:59／17:00、JSTでは翌日だがUTCではまだ当日の深夜0:30）：選べる最初の日が正しく変わる。→ Task 2 のテスト。
5. **ページを開いたあとに状況が変わる**（同じ枠が先に埋まった／スタッフが作業をメニューから外した）：申込は拒否され、「その時間は先に埋まりました」などの案内のあと、空き枠を取り直して時間選びに戻る。→ Task 3・Task 7 のテスト。

---

## ファイル構成

**GAS（新しいスプレッドシートにバインドしたGASプロジェクトへ貼り付ける。`docs/gas/maintenance-booking/`）**
- `rules.gs`：定数（シート名・列・状態・既定値）と、読み取り値の正規化、空き枠の計算、申込の判定、警告の判定。**GASのAPIを使わない**。
- `messages.gs`：前日のお知らせの対象選び・文面、店舗へのメール文面。**GASのAPIを使わない**。
- `main.gs`：`doPost`（合言葉の確認・振り分け）、シートの読み書き、ロック、受付番号、店舗へのメール。
- `setup.gs`：`setupSheets()`（全シートの見出し・プルダウン・色・初期値・カレンダーと検索の数式）、`onOpen()` のメニュー。
- `warnings.gs`：インストール型の編集トリガー `handleEdit(e)`、`refreshAllWarnings()`。
- `notify.gs`：`dailyNotice()`（毎日17時台）、`monthlyReport()`（毎月1日）。
- `appsscript.json`：`timeZone: "Asia/Tokyo"`、`runtimeVersion: "V8"`、ウェブアプリ設定。
- `loadGas.ts`：テスト用。`.gs` を `node:vm` の1つのコンテキストに読み込み、関数を取り出す。
- `rules.test.ts`・`messages.test.ts`・`allFiles.test.ts`：テスト。

**サイト**
- `lib/maintenanceBooking/config.ts`：公開スイッチ・文字数上限。
- `lib/maintenanceBooking/types.ts`：GASとのやりとりの型。
- `lib/maintenanceBooking/dates.ts`：JSTの今日・日付の表示。
- `lib/maintenanceBooking/booking.ts`：入力の検証、休業日の除外、控えの文面、トーク画面のURL、拒否理由の文言。
- `lib/maintenanceBooking/gasClient.ts`：GASの呼び出し（サーバー専用）。
- `app/actions/maintenanceBooking.ts`：Server Action 3つ。
- `app/maintenance-booking/page.tsx`・`BookingFormLoader.tsx`・`MaintenanceBookingForm.tsx`・`BookingDone.tsx`：予約フォームのページ。
- `docs/点検整備予約運用手順書.md`：準備と運用の手順書。
- 変更：`app/privacy/page.tsx`（追記のみ）。

---

## GASとサイトのやりとり（全タスク共通の約束）

すべて `POST`（`Content-Type: application/json`）。本文に必ず `secret`（スクリプトのプロパティ `SHARED_SECRET` と同じ値）と `type` を入れる。GASは常にHTTP 200でJSONを返すので、`ok` で成否を見る。

| type | 送る値 | 返る値（成功） | 返る値（失敗） |
|---|---|---|---|
| `menu` | なし | `{ ok: true, menu: [{ name, minutes }] }`（ホームページで選べる作業だけ、表示順） | `{ ok: false, code: 'bad_request' }` |
| `availability` | `works: string[]` | `{ ok: true, days: [{ date: 'YYYY-MM-DD', starts: ['HH:MM', …] }] }`（受付期間の全日。空きなしの日は `starts: []`） | `{ ok: false, code: 'invalid_work' \| 'bad_request' }` |
| `book` | `userId, works, date, start, displayName, phone, carModel, plateLast4, note` | `{ ok: true, bookingNumber: 'M-0001', end: 'HH:MM' }` | `{ ok: false, code: 'invalid_work' \| 'outside_window' \| 'slot_unavailable' \| 'user_limit' \| 'bad_request' }` |

合言葉が違うときは `{ ok: false, code: 'bad_request' }`（理由は返さない）。

## シートの列（`rules.gs` の `COL`。見出しは `HEADERS` に同じ順で）

**予約一覧**（1行目が見出し）：A 受付番号／B 受付日時／C 受付経路／D 予約種別／E 予約日／F 開始時刻／G 終了時刻（自動）／H 作業内容／I 所要時間（分・自動）／J お名前／K お電話番号／L 車種／M ナンバー下4桁／N ご連絡事項／O 状態／P LINE userId／Q 前日通知日時／R 通知した予約日／S 送信結果／T 警告（自動）／U 備考

**作業メニュー**：A 作業名／B 予約種別／C 所要時間（分）／D 1日の上限／E ホームページで選べる（○×）／F 表示順／G 備考

**日別の設定**：A 日付／B 受付停止（チェックボックス）／C 停止する時間帯／D 車検の上限（今は使わない）／E メモ

**設定**（A列の見出しで探す。行の順番が変わっても読める）：
| A | B | C |
|---|---|---|
| 枠の長さ（分） | 30 | |
| 同じ時間に受けられる台数 | 1 | |
| 予約できる期間（日） | 60 | |
| 締切（前日の時刻） | 17:00 | |
| 1人が持てる先の予約の数 | 3 | |
| 前日のお知らせ | 試運転（プルダウン：試運転／送信する／止める） | |
| 受け付けない時間帯（毎日） | （空欄。例 `12:00-13:00, 15:00-15:30`） | |
| 月曜（火曜・水曜・木曜・金曜も1行ずつ同じ値） | 9:00 | 18:00 |
| 土曜 | 9:00 | 17:00 |
| 日曜 | （空欄＝受付なし） | |

【計画での判断】設計書の「前日のお知らせの送信（試運転中はオフ）」と「試運転フラグ」を、この1つのプルダウンにまとめる。コードを書き換えずに試運転から本番へ切り替えられるようにするため。

---

### Task 1: GASのテスト土台と、読み取り値の正規化（`rules.gs` 前半）

**Files:**
- Create: `docs/gas/maintenance-booking/loadGas.ts`
- Create: `docs/gas/maintenance-booking/rules.gs`
- Test: `docs/gas/maintenance-booking/rules.test.ts`

**Interfaces:**
- Produces（`loadGas.ts`）：`loadGas(files: string[], globals?: Record<string, unknown>): Record<string, any>`。`docs/gas/maintenance-booking/` からの相対ファイル名を受け、`vm.createContext(globals)` に順に `vm.runInContext` し、そのコンテキストを返す。`const` で宣言した定数はコンテキストのプロパティにならないため、テストからは関数だけを使う。
- Produces（`rules.gs`。型はJSDocで書く）：
  - `SHEET`：`{ bookings: '予約一覧', calendar: 'カレンダー', search: '検索', settings: '設定', menu: '作業メニュー', overrides: '日別の設定' }`
  - `COL`（上の表、1始まり）、`HEADERS`、`STATUS = { booked: '予約済', visited: '来店済', cancelled: 'キャンセル' }`、`ROUTE = { line: 'LINE', phone: '電話' }`、`DEFAULT_TYPE = '点検・整備'`
  - `DEFAULT_SETTINGS`：`{ slotMinutes: 30, capacity: 1, windowDays: 60, cutoffMinutes: 1020, perUserLimit: 3, noticeMode: '試運転', dailyBlocked: [], hours: [null, {start:540,end:1080}×5, {start:540,end:1020}] }`（`hours` は添字 0=日曜〜6=土曜）
  - `parseHm(value): number | null`：0時からの分。`'9:00'`・`'09:30'`・全角（`'０９：３０'`）・`Date`（JSTの時分）を受ける。0〜1440以外・読めない値は `null`。
  - `formatHm(minutes: number): string`：`'09:00'` 形式。
  - `toYmd(value): string | null`：`Date`（JSTの年月日）・`'2026-12-10'`・`'2026/12/10'` を `'2026-12-10'` に。
  - `addDaysYmd(ymd: string, days: number): string`、`dayOfWeekYmd(ymd: string): number`（0=日曜）
  - `parseRanges(text): Array<{ start: number, end: number }>`：区切りは `,` `、` `;` 改行、範囲は `-` `~` `〜` `～` `–`。読めない部分と `start >= end` は捨てる。
  - `parseSettings(rows: any[][]): Settings`：`設定` シートの値（A:C）。数値の項目は正の整数でなければ既定値。曜日の行は「開始・終了とも読めて開始＜終了」のときだけ有効、それ以外は `null`（受付なし）。曜日の見出しは `月曜` `火曜` `水曜` `木曜` `金曜` `土曜` `日曜`。`前日のお知らせ` が3つの値以外なら `'試運転'`。
  - `parseMenu(rows: any[][]): MenuItem[]`（見出し行を除いた値）：`{ name, type, minutes: number | null, dailyLimit: number | null, web: boolean, order: number }`。作業名が空の行は捨てる。`web` は `'○'` `'〇'` `'◯'` `'o'` `'O'` `true` のとき真。`type` が空なら `DEFAULT_TYPE`。`order` が空なら行の順。
  - `parseOverrides(rows: any[][]): Record<string, { stopped: boolean, blocked: Range[] }>`：同じ日付が複数あれば、受付停止はどれかが真なら真、時間帯は合わせる。
  - `bookingMinutes(works: string[], menu: MenuItem[]): number | null`：所要時間の合計。メニューにない作業・所要時間のない作業が含まれれば `null`。
  - `parseWorks(value): string[]`：`'オイル交換, タイヤ交換'` を配列に（`,` `、` で区切り、前後の空白を落とし、空と重複を捨てる）。
  - `parseBookings(rows: any[][], menu: MenuItem[], firstRow: number): Booking[]`：`{ row, number, date, start, end, works, status, userId, name, notifiedDate }`。予約日か開始時刻が読めない行は捨てる。終了時刻が読めなければ `start + bookingMinutes` で補い、それも `null`（メニューにない作業など）なら `end: null` のまま残す（Task 2 の手順7で開始の1枠をふさぐ扱いにする）。状態が空なら `予約済` とみなす。

- [ ] **Step 1: `loadGas.ts` と、失敗するテストを書く**

```ts
const gas = loadGas(['rules.gs']);

it('parseHm は半角・全角・Date を分に直す', () => {
    expect(gas.parseHm('9:00')).toBe(540);
    expect(gas.parseHm('０９：３０')).toBe(570);
    expect(gas.parseHm(new Date('1899-12-30T00:30:00Z'))).toBe(570); // JST 9:30
    expect(gas.parseHm('25:00')).toBeNull();
    expect(gas.parseHm('')).toBeNull();
});
it('toYmd は Date を JST の日付にする', () => {
    expect(gas.toYmd(new Date('2026-12-09T15:00:00Z'))).toBe('2026-12-10');
    expect(gas.toYmd('2026/12/10')).toBe('2026-12-10');
});
it('parseRanges は区切りの違いを吸収し、壊れた部分を捨てる', () => {
    expect(gas.parseRanges('12:00-13:00、15:00〜15:30, 16:00-15:00, abc')).toEqual([
        { start: 720, end: 780 },
        { start: 900, end: 930 },
    ]);
});
it('parseSettings は空欄・不正値で既定値を使う', () => {
    const s = gas.parseSettings([['枠の長さ（分）', 0], ['同じ時間に受けられる台数', 'abc']]);
    expect(s.slotMinutes).toBe(30);
    expect(s.capacity).toBe(1);
    expect(s.hours[1]).toEqual({ start: 540, end: 1080 });
});
it('parseSettings は終了が開始より前の曜日を受付なしにする', () => {
    const s = gas.parseSettings([['月曜', '18:00', '9:00'], ['日曜', '', '']]);
    expect(s.hours[1]).toBeNull();
    expect(s.hours[0]).toBeNull();
});
it('parseMenu は ○× と空欄の上限を読む', () => {
    const menu = gas.parseMenu([
        ['オイル交換', '', 30, '', '○', 1, ''],
        ['車検', '車検', '', 2, '×', 9, ''],
        ['', '', 30, '', '○', 2, ''],
    ]);
    expect(menu).toHaveLength(2);
    expect(menu[0]).toMatchObject({ name: 'オイル交換', type: '点検・整備', minutes: 30, dailyLimit: null, web: true });
    expect(menu[1]).toMatchObject({ minutes: null, dailyLimit: 2, web: false });
});
it('parseBookings は終了時刻が空なら作業の合計で補う', () => {
    const menu = gas.parseMenu([['オイル交換', '', 30, '', '○', 1, ''], ['タイヤ交換', '', 30, '', '○', 2, '']]);
    const row = Array(21).fill('');
    row[4] = '2026-12-10'; row[5] = '10:00'; row[7] = 'オイル交換, タイヤ交換';
    const [b] = gas.parseBookings([row], menu, 2);
    expect(b).toMatchObject({ row: 2, date: '2026-12-10', start: 600, end: 660, works: ['オイル交換', 'タイヤ交換'], status: '予約済' });
});
```

- [ ] **Step 2: 失敗を確認**：`npx vitest run docs/gas/maintenance-booking/rules.test.ts` → `parseHm is not a function` などで FAIL
- [ ] **Step 3: `rules.gs` に上の Interfaces を実装する**。JSTは `new Date(date.getTime() + 9 * 3600 * 1000)` の `getUTC*` で求める（GASの `Utilities` を使わない）。
- [ ] **Step 4: 通過を確認**：同じコマンドで PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

---

### Task 2: 空き枠の計算（`rules.gs` 後半）

**Files:**
- Modify: `docs/gas/maintenance-booking/rules.gs`
- Test: `docs/gas/maintenance-booking/rules.test.ts`

**Interfaces:**
- Consumes: Task 1 の関数。
- Produces:
  - `Ctx = { settings: Settings, menu: MenuItem[], overrides: Record<string, Override>, bookings: Booking[] }`
  - `bookableWindow(now: Date, settings: Settings): { first: string, last: string }`：JSTの今日を `today` として、`first = today+1`（JSTの今の時刻が `cutoffMinutes` 以上なら `today+2`）、`last = today + windowDays`。
  - `computeDayStarts(ymd: string, works: string[], ctx: Ctx): number[]`：その日に選べる開始時刻（分）の昇順。
  - `computeAvailability(works: string[], ctx: Ctx, now: Date): Array<{ date: string, starts: string[] }>`：`first`〜`last` の全日。`starts` は `formatHm` 済み。

`computeDayStarts` の手順（この順で判定する）：
1. `bookingMinutes(works)` が `null`、または作業のどれかが `web: false` なら `[]`。
2. 必要時間 = `ceil(合計 / slotMinutes) * slotMinutes`（例：40分 → 60分。合計してから切り上げる）。
3. 曜日の受付時間が `null`、または `overrides[ymd].stopped` なら `[]`。
4. 選んだ作業のうち `dailyLimit` があるものについて、その日の有効な予約（`キャンセル` 以外）でその作業を含む件数が上限以上なら `[]`。
5. 開始候補 `t = open, open+slot, …` で `t + 必要時間 <= close` のもの。
6. `[t, t+必要時間)` が `dailyBlocked` または `overrides[ymd].blocked` の範囲と重なれば除く（重なり＝ `a.start < b.end && b.start < a.end`）。
7. `[t, t+必要時間)` を `slotMinutes` ごとの区間に分け、各区間に重なる有効な予約が `capacity` 件以上ある区間が1つでもあれば除く。終了時刻が `null` の予約は `[start, start+slotMinutes)` として数える。

- [ ] **Step 1: 失敗するテストを書く**（基準の `ctx` は既定の設定、メニューはタイヤ交換30・オイル交換30・12ヶ月点検90・車検（null, 上限2, web×）、予約なし。2026-12-10は木曜、12-12は土曜、12-13は日曜）

```ts
it('平日のオイル交換は 9:00〜17:30 の30分刻み', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx());
    expect(starts).toHaveLength(18);
    expect(starts[0]).toBe(540);
    expect(starts.at(-1)).toBe(1050);
});
it('12ヶ月点検は閉店までに終わる 16:30 開始が最後', () => {
    expect(gas.computeDayStarts('2026-12-10', ['12ヶ月点検'], ctx()).at(-1)).toBe(990);
});
it('土曜は17:00閉店、日曜は受付なし', () => {
    expect(gas.computeDayStarts('2026-12-12', ['オイル交換'], ctx()).at(-1)).toBe(990);
    expect(gas.computeDayStarts('2026-12-13', ['オイル交換'], ctx())).toEqual([]);
});
it('既存予約 10:00〜11:30 と重なる開始は出ず、11:30 開始は出る', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['12ヶ月点検'], ctx({ bookings: [booking('10:00', '11:30')] }));
    expect(starts).not.toContain(540);
    expect(starts).not.toContain(660);
    expect(starts).toContain(690);
});
it('キャンセルの予約は数えない', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ bookings: [booking('10:00', '10:30', { status: 'キャンセル' })] }));
    expect(starts).toContain(600);
});
it('ずれた時刻の手入力予約 10:15〜10:45 は 10:00 と 10:30 をふさぐ', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ bookings: [booking('10:15', '10:45')] }));
    expect(starts).not.toContain(600);
    expect(starts).not.toContain(630);
    expect(starts).toContain(660);
});
it('同じ時間に受けられる台数が2なら、1件ある時間も選べる', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ capacity: 2, bookings: [booking('10:00', '10:30')] }));
    expect(starts).toContain(600);
});
it('受け付けない時間帯 12:00-13:00 にかかる開始は出ない', () => {
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ dailyBlocked: [{ start: 720, end: 780 }] }));
    expect(starts).toContain(690);
    expect(starts).not.toContain(720);
    expect(starts).not.toContain(750);
});
it('日別の設定：受付停止の日は空、停止する時間帯 13:00-18:00 なら 12:30 が最後', () => {
    expect(gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ overrides: { '2026-12-10': { stopped: true, blocked: [] } } }))).toEqual([]);
    const starts = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ overrides: { '2026-12-10': { stopped: false, blocked: [{ start: 780, end: 1080 }] } } }));
    expect(starts.at(-1)).toBe(750);
});
it('1日の上限に達した作業を含むと空、含まなければ選べる', () => {
    const c = ctx({ limits: { '12ヶ月点検': 1 }, bookings: [booking('9:00', '10:30', { works: ['12ヶ月点検'] })] });
    expect(gas.computeDayStarts('2026-12-10', ['12ヶ月点検'], c)).toEqual([]);
    expect(gas.computeDayStarts('2026-12-10', ['オイル交換'], c)).toContain(660);
});
it('複数の作業は合計、40分の作業は60分として扱う', () => {
    expect(gas.computeDayStarts('2026-12-10', ['オイル交換', 'タイヤ交換'], ctx()).at(-1)).toBe(1020);
    expect(gas.computeDayStarts('2026-12-10', ['40分の作業'], ctx({ extraMenu: [['40分の作業', '', 40, '', '○', 9, '']] })).at(-1)).toBe(1020);
});
it('メニューにない作業・ホームページで選べない作業は空', () => {
    expect(gas.computeDayStarts('2026-12-10', ['洗車'], ctx())).toEqual([]);
    expect(gas.computeDayStarts('2026-12-10', ['車検'], ctx())).toEqual([]);
});
it('締切：JST 16:59 なら明日から、17:00 なら明後日から', () => {
    const s = gas.parseSettings([]);
    expect(gas.bookableWindow(new Date('2026-11-30T07:59:00Z'), s)).toEqual({ first: '2026-12-01', last: '2027-01-29' });
    expect(gas.bookableWindow(new Date('2026-11-30T08:00:00Z'), s).first).toBe('2026-12-02');
});
it('UTCではまだ当日でも、JSTで日付が変わっていれば翌日基準になる', () => {
    expect(gas.bookableWindow(new Date('2026-11-30T15:30:00Z'), gas.parseSettings([]))).toEqual({ first: '2026-12-02', last: '2027-01-30' });
});
it('computeAvailability は期間の全日を返し、空きなしの日も starts: [] で含める', () => {
    const days = gas.computeAvailability(['オイル交換'], ctx(), new Date('2026-11-30T03:00:00Z'));
    expect(days).toHaveLength(60);
    expect(days.find((d: { date: string }) => d.date === '2026-12-13').starts).toEqual([]);
    expect(days.find((d: { date: string }) => d.date === '2026-12-10').starts[0]).toBe('09:00');
});
```
（`ctx(opts)`・`booking()` はテストファイル内の小さな組み立て関数。`ctx` は `parseSettings([])` と上のメニューから作り、`opts` の `capacity`・`dailyBlocked` で設定を、`limits`（作業名→上限）で `dailyLimit` を、`extraMenu`（作業メニューの行）でメニューの追加を、`overrides`・`bookings` でそのまま上書きする。`booking(start, end, extra)` は `row: 2`・2026-12-10・オイル交換・予約済・`number: 'M-0001'`・`userId: ''` を既定にし、`start`/`end` は `parseHm` で分に直す。）

- [ ] **Step 2: 失敗を確認**：`npx vitest run docs/gas/maintenance-booking/rules.test.ts` → FAIL
- [ ] **Step 3: Interfaces と上の手順どおりに実装する**
- [ ] **Step 4: 通過を確認**：PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

---

### Task 3: 申込の判定と警告（`rules.gs`）

**Files:**
- Modify: `docs/gas/maintenance-booking/rules.gs`
- Test: `docs/gas/maintenance-booking/rules.test.ts`

**Interfaces:**
- Consumes: Task 1・2。
- Produces:
  - `decideBooking(req: { userId, works, date, start: string }, ctx: Ctx, now: Date): { ok: true, start: number, end: number, minutes: number } | { ok: false, code }`。判定の順：作業が空・重複・メニューにない・`web: false` → `'invalid_work'`／`date` が `bookableWindow` の外 → `'outside_window'`／その userId の有効な予約（`キャンセル` と `来店済` 以外、かつ予約日がJSTの今日以降）が `perUserLimit` 件以上 → `'user_limit'`／`parseHm(start)` が `computeDayStarts` に無い → `'slot_unavailable'`。`end` は `start + 必要時間`（切り上げ後）、`minutes` は切り上げ前の合計。
  - `checkWarnings(target: Booking, ctx: Ctx): string[]`：`target` が `キャンセル` なら `[]`。それ以外は次の文言を、当てはまる順に返す（`ctx.bookings` に `target` 自身が含まれていてよい。`row` で自分を見分ける）。
    - `'作業メニューにない作業です（洗車）'`（メニューにない作業名を `、` でつなぐ）
    - `'受付時間外です'`（曜日の受付時間が `null`、または `[start, end)` が受付時間からはみ出す）
    - `'受付停止の日です'`
    - `'受付を止めている時間帯です'`（`dailyBlocked` か日別の停止時間帯と重なる）
    - `'時間が重なっています（M-0002、M-0003）'`（`slotMinutes` ごとの区間で、自分を含めた有効な予約数が `capacity` を超える区間があるとき、その区間で重なる他の予約の受付番号。番号が空なら `'行5'` のように行番号）
    - `'「12ヶ月点検」は1日の上限（1件）を超えています'`（自分を含めた件数が上限を超えるとき）

- [ ] **Step 1: 失敗するテストを書く**

```ts
const now = new Date('2026-11-30T03:00:00Z'); // JST 12:00
it('空いていれば終了時刻つきで受け付ける', () => {
    expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-12-10', start: '09:00' }, ctx(), now))
        .toEqual({ ok: true, start: 540, end: 570, minutes: 30 });
});
it('先に埋まった枠は slot_unavailable', () => {
    const c = ctx({ bookings: [booking('9:00', '9:30')] });
    expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-12-10', start: '09:00' }, c, now)).toEqual({ ok: false, code: 'slot_unavailable' });
});
it('期間外は outside_window、選べない作業は invalid_work', () => {
    expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-11-30', start: '09:00' }, ctx(), now).code).toBe('outside_window');
    expect(gas.decideBooking({ userId: USER, works: ['車検'], date: '2026-12-10', start: '09:00' }, ctx(), now).code).toBe('invalid_work');
    expect(gas.decideBooking({ userId: USER, works: [], date: '2026-12-10', start: '09:00' }, ctx(), now).code).toBe('invalid_work');
});
it('先の予約が3件あれば user_limit。キャンセル・来店済・過去の予約は数えない', () => {
    const mine = (date: string, extra = {}) => booking('9:00', '9:30', { date, userId: USER, ...extra });
    const full = ctx({ bookings: [mine('2026-12-01'), mine('2026-12-02'), mine('2026-12-03')] });
    expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-12-10', start: '10:00' }, full, now).code).toBe('user_limit');
    const notCounted = ctx({ bookings: [mine('2026-12-01'), mine('2026-12-02', { status: 'キャンセル' }), mine('2026-12-03', { status: '来店済' }), mine('2026-11-20')] });
    expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-12-10', start: '10:00' }, notCounted, now).ok).toBe(true);
});
it('重なる手入力には相手の受付番号つきの警告', () => {
    const a = booking('10:00', '10:30', { row: 2, number: 'M-0001' });
    const b = booking('10:15', '10:45', { row: 3, number: '' });
    expect(gas.checkWarnings(b, ctx({ bookings: [a, b] }))).toEqual(['時間が重なっています（M-0001）']);
    expect(gas.checkWarnings(a, ctx({ bookings: [a, b] }))).toEqual(['時間が重なっています（行3）']);
});
it('終わりと始まりが同じなら警告しない', () => {
    const a = booking('10:00', '10:30', { row: 2 });
    const b = booking('10:30', '11:00', { row: 3 });
    expect(gas.checkWarnings(b, ctx({ bookings: [a, b] }))).toEqual([]);
});
it('受付停止・停止時間帯・受付時間外・上限・メニューにない作業', () => {
    const stopped = ctx({ overrides: { '2026-12-10': { stopped: true, blocked: [] } } });
    const t = booking('9:00', '9:30', { row: 2 });
    expect(gas.checkWarnings(t, { ...stopped, bookings: [t] })).toEqual(['受付停止の日です']);
    const late = booking('17:30', '18:30', { row: 2 });
    expect(gas.checkWarnings(late, ctx({ bookings: [late] }))).toEqual(['受付時間外です']);
    const x = booking('9:00', '9:30', { row: 2, works: ['洗車'] });
    expect(gas.checkWarnings(x, ctx({ bookings: [x] }))).toEqual(['作業メニューにない作業です（洗車）']);
    const p1 = booking('9:00', '10:30', { row: 2, works: ['12ヶ月点検'], number: 'M-0001' });
    const p2 = booking('13:00', '14:30', { row: 3, works: ['12ヶ月点検'] });
    expect(gas.checkWarnings(p2, ctx({ limits: { '12ヶ月点検': 1 }, bookings: [p1, p2] }))).toEqual(['「12ヶ月点検」は1日の上限（1件）を超えています']);
});
it('キャンセルの行には警告を出さない', () => {
    const c = booking('9:00', '9:30', { row: 2, status: 'キャンセル' });
    expect(gas.checkWarnings(c, ctx({ overrides: { '2026-12-10': { stopped: true, blocked: [] } }, bookings: [c] }))).toEqual([]);
});
```

- [ ] **Step 2: 失敗を確認**：`npx vitest run docs/gas/maintenance-booking/rules.test.ts` → FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通過を確認**：PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

---

### Task 4: 前日のお知らせの対象と文面（`messages.gs`）

**Files:**
- Create: `docs/gas/maintenance-booking/messages.gs`
- Test: `docs/gas/maintenance-booking/messages.test.ts`

**Interfaces:**
- Consumes: `rules.gs`（`loadGas(['rules.gs', 'messages.gs'])`）。
- Produces:
  - `formatJpDate(ymd: string): string`：`'12月10日（木）'`
  - `selectNoticeTargets(bookings: Booking[], tomorrow: string): Booking[]`：`date === tomorrow` かつ `status === '予約済'` かつ `userId` が `/^U[0-9a-f]{32}$/` かつ `notifiedDate !== date`。
  - `buildNoticeMessage(b: Booking, tel: string): string`（文面は下。お店の確認で変わる前提の初版）
  - `buildOwnerBookingMail(b: { number, date, start, end, works, name, phone, carModel, plateLast4, note }): { subject: string, body: string }`：件名 `【点検・整備の予約】12月10日（木）9:00〜 港南 太郎 様（M-0001）`、本文は全項目と「予約一覧に記録しました」。

前日のお知らせの初版（このとおりに作る）：
```
【明日のご予約のお知らせ】
港南 太郎 様

明日 12月10日（木）9:00〜 にご予約をいただいています。
作業：オイル交換、タイヤ交換

ご変更・キャンセルは、このトークかお電話（076-268-1788）でご連絡ください。
ご来店をお待ちしております。
港南自動車サービス
```
開始時刻は先頭のゼロを付けない（`9:00`）。

- [ ] **Step 1: 失敗するテストを書く**

```ts
it('明日・予約済・userIdあり・未通知だけを選ぶ', () => {
    const ok = b({ row: 2 });
    const list = [ok, b({ row: 3, status: 'キャンセル' }), b({ row: 4, status: '来店済' }), b({ row: 5, userId: '' }),
        b({ row: 6, notifiedDate: '2026-12-10' }), b({ row: 7, date: '2026-12-11' }), b({ row: 8, notifiedDate: '2026-12-08' })];
    expect(gas.selectNoticeTargets(list, '2026-12-10').map((x: { row: number }) => x.row)).toEqual([2, 8]);
});
it('文面に日時・作業・電話番号が入る', () => {
    const text = gas.buildNoticeMessage(b({ start: 540, works: ['オイル交換', 'タイヤ交換'], name: '港南 太郎' }), '076-268-1788');
    expect(text).toContain('港南 太郎 様');
    expect(text).toContain('明日 12月10日（木）9:00〜 にご予約');
    expect(text).toContain('作業：オイル交換、タイヤ交換');
    expect(text).toContain('076-268-1788');
});
it('店舗へのメール件名', () => {
    expect(gas.buildOwnerBookingMail(mail()).subject).toBe('【点検・整備の予約】12月10日（木）9:00〜 港南 太郎 様（M-0001）');
});
```
- [ ] **Step 2: 失敗を確認**：`npx vitest run docs/gas/maintenance-booking/messages.test.ts` → FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通過を確認**：PASS

---

### Task 5: GASの入出力（受付・シート作成・警告・お知らせ）

**Files:**
- Create: `docs/gas/maintenance-booking/main.gs`・`setup.gs`・`warnings.gs`・`notify.gs`・`appsscript.json`
- Test: `docs/gas/maintenance-booking/allFiles.test.ts`

**Interfaces:**
- Consumes: Task 1〜4 の関数・定数。
- Produces（GASエディタ・トリガーから呼ぶ関数）：`doPost(e)`、`setupSheets()`、`onOpen()`、`handleEdit(e)`、`refreshAllWarnings()`、`dailyNotice()`、`monthlyReport()`、`installTriggers()`。
- 設定値はスクリプトのプロパティ：`SHARED_SECRET`（必須）、`LINE_CHANNEL_ACCESS_TOKEN`（必須）、`OWNER_EMAIL`（空なら `kounan.lease@gmail.com`）。コードには値を書かない（貼り替えで本番の値を消さないため）。
- `TEL = '076-268-1788'`（`main.gs`）。

各ファイルの中身：
- **`main.gs`**
  - `readCtx_(): Ctx`：`SpreadsheetApp.getActiveSpreadsheet()` の各シートを読み、Task 1 の関数で組み立てる。
  - `doPost(e)`：本文をJSONとして読み、`secret` を `SHARED_SECRET` と比べる → `type` で振り分け → `ContentService` でJSONを返す（上の「やりとり」の表どおり）。想定外の例外は `console.error` して `{ ok: false, code: 'bad_request' }`。
  - `book`：`LockService.getScriptLock().waitLock(10000)` → `readCtx_()` → `decideBooking` → 受付番号を振る（スクリプトのプロパティ `NEXT_BOOKING_NUMBER`、無ければ予約一覧の最大番号＋1）→ 予約一覧へ1行追加（受付日時＝今、経路 `LINE`、種別＝作業の `type`、予約日は日付の値、開始・終了は `'H:mm'` 表示の時刻、所要時間、状態 `予約済`、userId）→ `SpreadsheetApp.flush()` → ロック解除 → `MailApp.sendEmail`（`buildOwnerBookingMail`。失敗しても予約は成功として返し、ログだけ残す）。入力の文字列はシートに書く前に、先頭が `= + - @` なら `'` を付けて数式にならないようにする。
- **`setup.gs`**
  - `setupSheets()`：何度実行しても壊れない（すでにあるシートは見出し・書式だけ整え、データは消さない。初期値は空のときだけ入れる）。スプレッドシートのタイムゾーンを `Asia/Tokyo` にする。
    - 予約一覧：見出し、固定行、基本フィルタ、プルダウン（C：`LINE` `電話`／O：`予約済` `来店済` `キャンセル`／H：`作業メニュー!A2:A` の範囲）、日付・時刻の表示形式、自動の列（A B G I P Q R S T）の見出しを灰色に、条件付き書式（O＝キャンセルは行を灰色、T が空でなければ行を赤）。
    - 作業メニュー・日別の設定・設定：見出しと初期値（Global Constraints の値）。日別の設定のBはチェックボックス、設定の「前日のお知らせ」はプルダウン。
    - カレンダー：B1に表示する月（既定 `=DATE(YEAR(TODAY()),MONTH(TODAY()),1)`）、3行目に `月`〜`日`、4行目から6週ぶん（日付の行と中身の行を交互に）。日付のセル `=$B$1-WEEKDAY($B$1,3)+週*7+列`（当月以外は文字を灰色）。中身のセル：
      `=IF(COUNTIFS('日別の設定'!$A:$A,日付セル,'日別の設定'!$B:$B,TRUE)>0,"【受付停止】"&CHAR(10),"")&IFERROR(TEXTJOIN(CHAR(10),TRUE,SORT(FILTER(TEXT('予約一覧'!$F$2:$F,"h:mm")&" "&'予約一覧'!$J$2:$J&"（"&'予約一覧'!$H$2:$H&"）",'予約一覧'!$E$2:$E=日付セル,'予約一覧'!$O$2:$O<>"キャンセル"),FILTER('予約一覧'!$F$2:$F,'予約一覧'!$E$2:$E=日付セル,'予約一覧'!$O$2:$O<>"キャンセル"),TRUE)),"")`
      （2つ目の `FILTER` が並べ替えのキー＝開始時刻。`"9:00"` と `"10:00"` の文字順で並ばないようにするため。）受付停止の日はマスの背景を赤みにする条件付き書式。
    - 検索：B1 に検索語、B2 に「キャンセルも含める」チェックボックス、A4 に予約一覧の見出し、A5 に
      `=IF(B1="","検索語を入力してください",IFERROR(FILTER('予約一覧'!A2:U,(ISNUMBER(SEARCH(B1,'予約一覧'!J2:J))+ISNUMBER(SEARCH(B1,'予約一覧'!M2:M&""))+ISNUMBER(SEARCH(B1,'予約一覧'!K2:K&""))+ISNUMBER(SEARCH(B1,'予約一覧'!A2:A)))>0,(B2=TRUE)+('予約一覧'!O2:O<>"キャンセル")),"該当する予約はありません"))`
  - `onOpen()`：メニュー「予約管理」に「警告を更新」（`refreshAllWarnings`）と「シートを整える」（`setupSheets`）。
  - `installTriggers()`：既存の同名トリガーを消してから、`handleEdit`（編集時）、`dailyNotice`（毎日17時台）、`monthlyReport`（毎月1日9時台）を作る。
- **`warnings.gs`**
  - `handleEdit(e)`：ロックを取り、編集されたシートで分岐する。
    - 予約一覧（2行目以降）：編集された各行で、予約日とお名前が入っていて受付番号が空なら番号を振り、受付日時（空なら今）・経路（空なら `電話`）・種別（空なら作業の種別、無ければ `点検・整備`）・状態（空なら `予約済`）を補う。終了時刻（G）と所要時間（I）を作業から計算して入れる（作業が読めなければ空）。そのあと、編集された行の予約日と、編集前の値 `e.oldValue` が日付ならその日も含めて、その日の全予約の警告（T）を書き直す。
    - 日別の設定：編集された行の日付（と `e.oldValue`）の予約の警告を書き直す。
    - 設定・作業メニュー：`refreshAllWarnings()`。
  - `refreshAllWarnings()`：JSTの今日以降の全予約の警告を書き直す（`checkWarnings` の結果を `、` でつなぐ。無ければ空）。
- **`notify.gs`**
  - `dailyNotice()`：設定の「前日のお知らせ」が `止める` なら何もしない。`selectNoticeTargets(bookings, JSTの明日)` の対象について、`試運転` なら送らずに対象一覧（受付番号・時刻・お名前・送る文面）を `OWNER_EMAIL` に1通。`送信する` なら `https://api.line.me/v2/bot/message/push` へ1件ずつ送り、成功したら Q に今、R に予約日、S に `送信済`。失敗したら S に `失敗：HTTP 400` などを書き、最後に失敗の一覧を店舗へ1通。
  - `monthlyReport()`：前月に Q が入っていて S が `送信済` の件数を店舗へメール（「車検のお知らせのレポートとは別です。LINEの無料送信数は両方を合わせて見てください」と書く）。
- **`appsscript.json`**：`{ "timeZone": "Asia/Tokyo", "runtimeVersion": "V8", "exceptionLogging": "STACKDRIVER", "webapp": { "executeAs": "USER_DEPLOYING", "access": "ANYONE_ANONYMOUS" } }`

- [ ] **Step 1: 失敗するテストを書く**（全ファイルが1つのGASプロジェクトとして矛盾なく読み込めること）

```ts
it('全ファイルを1つのコンテキストに読み込める（構文エラー・同名の宣言がない）', () => {
    const gas = loadGas(['rules.gs', 'messages.gs', 'main.gs', 'setup.gs', 'warnings.gs', 'notify.gs']);
    for (const name of ['doPost', 'setupSheets', 'onOpen', 'handleEdit', 'refreshAllWarnings', 'dailyNotice', 'monthlyReport', 'installTriggers']) {
        expect(typeof gas[name]).toBe('function');
    }
});
it('appsscript.json は日本時間・V8', () => {
    const manifest = JSON.parse(readFileSync(new URL('./appsscript.json', import.meta.url), 'utf8'));
    expect(manifest).toMatchObject({ timeZone: 'Asia/Tokyo', runtimeVersion: 'V8' });
});
```
- [ ] **Step 2: 失敗を確認**：`npx vitest run docs/gas/maintenance-booking/allFiles.test.ts` → FAIL（ファイルがない）
- [ ] **Step 3: 上の中身どおりに4つの `.gs` と `appsscript.json` を書く**（GASのAPIは関数の中でだけ呼ぶ。読み込んだ時点では何も実行しない）
- [ ] **Step 4: 通過を確認**：`npx vitest run docs/gas/maintenance-booking` → 全 PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

※ シートやLINEを実際に動かす確認は、Task 9 の手順書の「試運転」で行う。

---

### Task 6: サイトの共通部品（`lib/maintenanceBooking/`）

**Files:**
- Create: `lib/maintenanceBooking/config.ts`・`types.ts`・`dates.ts`・`booking.ts`・`gasClient.ts`
- Test: `lib/maintenanceBooking/booking.test.ts`・`dates.test.ts`

**Interfaces:**
- Produces:
  - `config.ts`：`MAINTENANCE_BOOKING_PUBLISHED = process.env.NEXT_PUBLIC_MAINTENANCE_BOOKING_ENABLED === 'true'`、`MAINTENANCE_LIMITS = { displayName: 100, phone: 20, carModel: 50, note: 200, works: 10 } as const`
  - `types.ts`：`MenuItem = { name: string; minutes: number }`、`AvailabilityDay = { date: string; starts: string[] }`、`BookingRejectCode = 'invalid_work' | 'outside_window' | 'slot_unavailable' | 'user_limit' | 'bad_request'`
  - `dates.ts`：`todayInJst(now?: Date): string`、`formatJpDate(ymd: string): string`（`'12月10日（木）'`）、`formatStart(hm: string): string`（`'09:00'` → `'9:00'`）
  - `booking.ts`：
    - `MaintenanceBookingInput = { works: string[]; date: string; start: string; displayName: string; phone: string; carModel: string; plateLast4: string; note: string; consent: boolean }`
    - `ValidMaintenanceBooking`（同じ項目。文字列は前後の空白を除き、全角数字は半角に）
    - `validateMaintenanceInput(input: MaintenanceBookingInput, menuNames: string[]): { ok: true; value: ValidMaintenanceBooking } | { ok: false; error: string }`：作業は1〜10個・重複なし・すべて `menuNames` にある／`date` は `YYYY-MM-DD`／`start` は `HH:MM`／お名前・車種は必須・改行なし・上限以内／電話番号は数字とハイフンだけで数字が10〜11桁／ナンバーは数字4桁／ご連絡事項は200文字以内（改行可）／同意が真。
    - `removeClosedDays(days: AvailabilityDay[]): AvailabilityDay[]`：`lib/businessDays.ts` の `isClosedDay(year, monthIndex, day)` が真の日を除く。
    - `buildReceiptMessage(b: ValidMaintenanceBooking & { bookingNumber: string; end: string }): string`
    - `buildOaMessageUrl(basicId: string, text: string): string`：`https://line.me/R/oaMessage/{encodeURIComponent(basicId)}/?{encodeURIComponent(text)}`
    - `rejectMessage(code: BookingRejectCode, tel: string): string`
  - `gasClient.ts`（先頭に `import 'server-only'` は使わない＝依存追加になるため。ファイル冒頭コメントでサーバー専用と明記）：`callMaintenanceGas(payload: Record<string, unknown>, logPrefix: string): Promise<Record<string, unknown> | null>`。`MAINTENANCE_GAS_URL`・`MAINTENANCE_GAS_SECRET` が無ければ `console.error` して `null`。`secret` を足して POST、`cache: 'no-store'`、タイムアウト10秒。HTTPエラー・JSONでない・通信失敗は `null`（原因はログに）。

控えの文面（このとおり）：
```
【点検・整備のご予約】受付番号 M-0001
日時：12月10日（木）9:00〜10:00
作業：オイル交換、タイヤ交換
お名前：港南 太郎
車種：N-BOX（ナンバー 1234）
※このまま送信してください（ご予約内容の控えになります）
```

拒否理由の文言：
- `slot_unavailable`：`その時間は先に埋まりました。お手数ですが、別の時間をお選びください。`
- `invalid_work`：`作業メニューが変わりました。お手数ですが、作業を選び直してください。`
- `outside_window`：`受付期間外の日付です。お手数ですが、日付を選び直してください。`
- `user_limit`：`お一人さまがお持ちいただけるご予約の数の上限に達しています。お電話（{tel}）かLINEのチャットでご相談ください。`
- `bad_request`：`受付処理でエラーが発生しました。お手数ですが、お電話（{tel}）でご予約ください。`

- [ ] **Step 1: 失敗するテストを書く**

```ts
const menuNames = ['オイル交換', 'タイヤ交換', '12ヶ月点検'];
const input = { works: ['オイル交換'], date: '2026-12-10', start: '09:00', displayName: '港南 太郎', phone: '076-268-1788', carModel: 'N-BOX', plateLast4: '１２３４', note: '', consent: true };
it('全角のナンバーを半角にして受け付ける', () => {
    const r = validateMaintenanceInput(input, menuNames);
    expect(r.ok && r.value.plateLast4).toBe('1234');
});
it('作業なし・メニューにない作業・同意なし・ナンバー3桁・電話番号の桁不足は弾く', () => {
    for (const bad of [{ works: [] }, { works: ['洗車'] }, { consent: false }, { plateLast4: '123' }, { phone: '123' }, { displayName: '港南\n太郎' }]) {
        expect(validateMaintenanceInput({ ...input, ...bad }, menuNames).ok).toBe(false);
    }
});
it('年間休日表の休業日を除く', () => {
    const days = [{ date: '2026-12-10', starts: ['09:00'] }, { date: '2026-12-13', starts: ['09:00'] }];
    expect(removeClosedDays(days).map((d) => d.date)).toEqual(['2026-12-10']);
});
it('控えの文面', () => {
    const r = validateMaintenanceInput({ ...input, works: ['オイル交換', 'タイヤ交換'] }, menuNames);
    if (!r.ok) throw new Error();
    expect(buildReceiptMessage({ ...r.value, start: '09:00', end: '10:00', bookingNumber: 'M-0001' })).toBe(
        '【点検・整備のご予約】受付番号 M-0001\n日時：12月10日（木）9:00〜10:00\n作業：オイル交換、タイヤ交換\nお名前：港南 太郎\n車種：N-BOX（ナンバー 1234）\n※このまま送信してください（ご予約内容の控えになります）'
    );
});
it('JSTの今日（UTCではまだ前日の深夜でも）', () => {
    expect(todayInJst(new Date('2026-11-30T15:30:00Z'))).toBe('2026-12-01');
    expect(formatJpDate('2026-12-10')).toBe('12月10日（木）');
});
```
- [ ] **Step 2: 失敗を確認**：`npx vitest run lib/maintenanceBooking` → FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通過を確認**：PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

---

### Task 7: Server Action（`app/actions/maintenanceBooking.ts`）

**Files:**
- Create: `app/actions/maintenanceBooking.ts`
- Test: `app/actions/maintenanceBooking.test.ts`

**Interfaces:**
- Consumes: Task 6、`verifyLineUserId(idToken, logPrefix)`、`TEL`。
- Produces（`'use server'`）：
  - `getMaintenanceMenu(): Promise<{ ok: true; menu: MenuItem[] } | { ok: false; error: string }>`
  - `getMaintenanceAvailability(works: string[]): Promise<{ ok: true; days: AvailabilityDay[] } | { ok: false; error: string; code?: BookingRejectCode }>`：`works` が配列でない・文字列以外を含む・0個・11個以上なら GAS を呼ばずにエラー。GASの結果に `removeClosedDays` をかける。
  - `MaintenanceBookingFormData = MaintenanceBookingInput & { idToken: string; website?: string }`
  - `requestMaintenanceBooking(form: MaintenanceBookingFormData): Promise<{ success: true; bookingNumber: string; end: string } | { success: false; error: string; code?: BookingRejectCode }>`

`requestMaintenanceBooking` の順（車検の守り方と同じ考え。コードは新しく書く）：
1. ハニーポット `website` に値 → `{ success: true, bookingNumber: '', end: '' }`（GASを呼ばない）
2. `getMaintenanceMenu` 相当で最新のメニュー名を得て `validateMaintenanceInput`。失敗ならその文言。メニュー取得に失敗したら `rejectMessage('bad_request')`。
3. 予約日が休業日（`isClosedDay`）なら `rejectMessage('outside_window')`、`code: 'outside_window'`
4. 同一IPから60秒以内の再送信 → `送信間隔が短すぎます。1分ほどおいてからお試しください。`
5. `verifyLineUserId(idToken, 'requestMaintenanceBooking')`。失敗ならその文言。
6. `callMaintenanceGas({ type: 'book', userId: 検証済みのuserId, ...検証済みの入力 })`。`null` なら `rejectMessage('bad_request')`。`ok: false` なら `rejectMessage(code)` と `code`。`ok: true` なら受付番号と終了時刻。

- [ ] **Step 1: 失敗するテストを書く**（`next/headers`・`@/lib/line/verifyLineUserId` を `vi.mock`、`fetch` を `vi.stubGlobal`。GASの応答は `type` ごとに返し分ける）

```ts
it('ハニーポットなら成功を装い、予約を送らない', ...);           // fetch の type:'book' が呼ばれない
it('入力が不正なら GAS に予約を送らない', ...);                    // plateLast4: '12'
it('休業日（2026-12-13）は GAS に予約を送らず outside_window', ...);
it('同じIPから60秒以内の2回目は弾く', ...);
it('LINEの検証に失敗したら予約を送らない', ...);
it('GASへは検証済みの userId と合言葉を送る（クライアントの値は使わない）', async () => {
    await requestMaintenanceBooking({ ...form, userId: 'Uevil' } as never);
    const body = JSON.parse(bookCall().body);
    expect(body).toMatchObject({ secret: 'secret', type: 'book', userId: USER_ID, works: ['オイル交換'], date: '2026-12-10', start: '09:00' });
});
it('先に埋まっていたら slot_unavailable の文言と code を返す', async () => {
    gasReplies.book = { ok: false, code: 'slot_unavailable' };
    expect(await requestMaintenanceBooking(form)).toEqual({ success: false, code: 'slot_unavailable', error: 'その時間は先に埋まりました。お手数ですが、別の時間をお選びください。' });
});
it('成功なら受付番号と終了時刻を返す', async () => {
    gasReplies.book = { ok: true, bookingNumber: 'M-0001', end: '09:30' };
    expect(await requestMaintenanceBooking(form)).toEqual({ success: true, bookingNumber: 'M-0001', end: '09:30' });
});
it('環境変数が未設定なら GAS を呼ばずにエラー', ...);
it('空き枠は休業日を除いて返す', async () => {
    gasReplies.availability = { ok: true, days: [{ date: '2026-12-10', starts: ['09:00'] }, { date: '2026-12-13', starts: ['09:00'] }] };
    expect(await getMaintenanceAvailability(['オイル交換'])).toEqual({ ok: true, days: [{ date: '2026-12-10', starts: ['09:00'] }] });
});
it('空き枠の作業が不正（空・文字列以外・11個）なら GAS を呼ばない', ...);
```
（`...` のテストは、同じ組み立て関数で「GASの `book` が呼ばれたか」と返り値の `success: false` を確かめる。）
- [ ] **Step 2: 失敗を確認**：`npx vitest run app/actions/maintenanceBooking.test.ts` → FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通過を確認**：PASS
- [ ] **Step 5: `npx tsc --noEmit` が通る**

---

### Task 8: 予約フォームのページ（`app/maintenance-booking/`）

**Files:**
- Create: `app/maintenance-booking/page.tsx`・`BookingFormLoader.tsx`・`MaintenanceBookingForm.tsx`・`BookingDone.tsx`

**Interfaces:**
- Consumes: Task 6・7、`TEL`・`LINE_URL`、`SiteHeader`・`SiteFooter`・`Breadcrumb`・`ArrowRight`、`cn`。
- 見た目は `app/shaken-booking/` と同じ部品・クラスにそろえる（**ファイルは読み込まず、必要なクラス名を新しいファイルに書く**）。

内容：
- `page.tsx`：`metadata` は `title: { absolute: 'LINEで点検・整備を予約｜港南自動車サービス（金沢市）' }`、`alternates.canonical: '/maintenance-booking'`、`robots: { index: false, follow: false }`。見出し「LINEで点検・整備を予約する」、説明「作業と空いている時間を選んで、その場でご予約いただけます。」、手順 `['作業と日時を選ぶ', 'お客様情報を入力', 'ご予約完了']`、フォーム、電話の締め（「お電話でも承ります」）。`MAINTENANCE_BOOKING_PUBLISHED` が偽なら、フォームの代わりに「準備中です。お電話でご予約ください。」と電話ボタン。
- `BookingFormLoader.tsx`：`dynamic(() => import('./MaintenanceBookingForm'), { ssr: false, loading: … })`。
- `MaintenanceBookingForm.tsx`（`'use client'`）：段階は `loading` → (`pc` | `needFriend` | `error` | `noMenu`) → `ready` → `done`。
  - 準備：`NEXT_PUBLIC_MAINTENANCE_LIFF_ID`・`NEXT_PUBLIC_LINE_BASIC_ID` が無ければ `error`。`liff.init` → `liff.getOS() === 'web'` なら `pc` → 未ログインなら `liff.login({ redirectUri: location.href })` → `getProfile`・`getFriendship`（友だちでなければ `needFriend` と `LINE_URL` の追加ボタン）→ `getMaintenanceMenu()`（空・失敗なら `noMenu`＋電話）。
  - ① 作業：チェックボックス（作業名・所要時間）。選ぶたびに合計時間を表示し、`getMaintenanceAvailability(works)` を呼ぶ（呼んでいる間は「空き状況を確認しています…」、結果が来る前に選択が変わったら古い結果は捨てる）。
  - ② 日付：空き枠のある日だけ押せるボタンの並び（`12/10（木）`。空きなしは押せない灰色で「×」）。
  - ③ 時間：その日の `starts` をボタンで（`9:00` 表記）。
  - ④ 入力欄：お名前（初期値はLINEの表示名）・お電話番号（`type="tel"`）・車種・ナンバー下4桁（`inputMode="numeric"`、最大4文字）・ご連絡事項・プライバシーポリシーへの同意（`/privacy` へのリンク）・画面に出ないハニーポット `website`。
  - 送信：二重送信を防ぐ。先に `validateMaintenanceInput` を画面で行う。結果が `slot_unavailable` なら、文言を出して空き枠を取り直し、時間の選択を外して③へ戻す。`invalid_work` ならメニューを取り直して作業の選択を外す。`outside_window` なら日付の選択を外す。
- `BookingDone.tsx`：見出し「ご予約を承りました」、受付番号・日時（`12月10日（木）9:00〜10:00`）・作業、「ご変更・キャンセルはLINEのチャットかお電話（076-268-1788）でご連絡ください。前日の夕方に公式LINEから確認のメッセージをお送りします。」、ボタン「LINEで予約内容を送る（控え）」＝ `buildOaMessageUrl(basicId, buildReceiptMessage(...))`。表示したら画面の先頭へスクロールし、見出しにフォーカスを移す。

- [ ] **Step 1: 4つのファイルを書く**
- [ ] **Step 2: `npx tsc --noEmit` と `npm run lint` が通る**
- [ ] **Step 3: `npm run build` が通る**（`/maintenance-booking` が出力に含まれる）
- [ ] **Step 4: 開発サーバー（`.claude/launch.json` に無ければ `npm run dev` の設定を足す）で `/maintenance-booking` を開き、公開スイッチなしでは「準備中」と電話ボタンが出ること、`NEXT_PUBLIC_MAINTENANCE_BOOKING_ENABLED=true` でLIFF IDなしならエラーの案内が出ることを確かめる。スマートフォン幅（375px）で横にはみ出さないこと。
- [ ] **Step 5: 既存のページが変わっていないことを確かめる**：`/shaken`・`/shaken-booking` を開き、表示が以前と同じこと。

---

### Task 9: プライバシーポリシーの追記・運用手順書・最終確認

**Files:**
- Modify: `app/privacy/page.tsx`（**既存の項目は1文字も変えず、行を足すだけ**）
- Create: `docs/点検整備予約運用手順書.md`

内容：
- プライバシーポリシー：取得する情報に「ご予約の日時・作業内容・お電話番号（LINEでの点検・整備のご予約の場合）」を、利用目的に「点検・整備のご予約の受付・前日のご案内」を足す。LINEの識別子の行は、既存の行の括弧書きを変えずに、別の行として「LINEの利用者識別子・表示名（LINEでの点検・整備のご予約をご利用の場合）」を足す。
- 運用手順書（非エンジニア向け。車検の手順書と同じ書きぶり）：
  1. 準備：新しいスプレッドシートを作る → 拡張機能 → Apps Script → `docs/gas/maintenance-booking/` の6つの `.gs` を同じ名前のファイルで貼り付け、`appsscript.json` を表示して貼り替え → スクリプトのプロパティ（`SHARED_SECRET`・`LINE_CHANNEL_ACCESS_TOKEN`・`OWNER_EMAIL`）→ `setupSheets` → `installTriggers` を実行して許可 → ウェブアプリとして公開しURLを控える。アクセストークンは既存の車検のGASから**値を写すだけ**で、既存のGASは保存しない。
  2. 作業メニューの「作業内容」の複数選択：予約一覧のH列のデータの入力規則で「複数選択を許可」をオンにする（スクリプトからは設定できないため）。
  3. LINE Developers：既存と**同じLINEログインチャネル**に、新しいLIFFアプリ（エンドポイント `https://{サイト}/maintenance-booking`、スコープ `openid`・`profile`）を追加。
  4. Vercel：`MAINTENANCE_GAS_URL`・`MAINTENANCE_GAS_SECRET`・`NEXT_PUBLIC_MAINTENANCE_LIFF_ID`・（公開するとき）`NEXT_PUBLIC_MAINTENANCE_BOOKING_ENABLED=true` を足して再デプロイ。
  5. 試運転：「前日のお知らせ」を `試運転` のまま、スタッフのLINEで予約 → 予約一覧・メール・カレンダー・検索を確認 → 同じ時間をもう一度選べないこと → 翌日17時台に対象一覧のメールが届くこと → 問題なければ `送信する` に変える。
  6. 毎日の使い方：一覧の見方、フィルタ表示の作り方（予約日順／今日以降だけ／キャンセルを除く）、カレンダーの月の切り替え、検索、電話予約の入れ方（予約日・開始時刻・作業・お名前・電話番号などを入れると、受付番号や終了時刻は自動で入る）、キャンセル（状態を「キャンセル」に）、日時の変更、受付停止（日別の設定）、作業メニューの直し方、警告が出たとき、17時以降に翌日の予約を手入力したときは前日のお知らせが届かないこと、LINEの無料送信数を車検と分け合っていること。
  7. GASのコードを貼り替えるとき：スクリプトのプロパティはそのまま残る。貼り替え後はウェブアプリを「新しいバージョン」で公開し直す（URLは変わらない）。

- [ ] **Step 1: プライバシーポリシーに行を足す**
- [ ] **Step 2: 運用手順書を書く**
- [ ] **Step 3: 全体の確認**：`npm test`（既存の車検のテストも含めて全 PASS）、`npx tsc --noEmit`、`npm run lint`、`npm run build` がすべて通る。
- [ ] **Step 4: 車検に触れていないことの確認**：Global Constraints に挙げた車検のファイルの更新日時が、作業開始前から変わっていないこと（`ls -l --time-style=full-iso` で作業前に控えた値と比べる）。

---

## 計画で決めたこと（設計書に書かれていなかったもの）
- 「前日のお知らせ」の試運転・本番・停止を、設定シートの1つのプルダウンにまとめた。
- GASはスプレッドシートにバインドし、設定値はスクリプトのプロパティに置く（スプレッドシートIDは不要）。
- 計算と判定はGASに一本化し、`node:vm` でテストする（サイトとGASで同じ計算を二重に書かない）。
- 複数の作業は「合計してから切り上げ」（30分＋40分＝70分 → 90分）。
- 「作業内容」の複数選択の設定だけは手作業（手順書に記載）。
- 公開の入口（サイトのどこにリンクを置くか）はこの計画に含めない。公開の前にユーザーと決める。

/**
 * 車検受け入れ状況カレンダー用の Google Apps Script
 *
 * 役割:
 *   - setupSheet() ............... 「受け入れ状況」シートを作り、見出し・プルダウン・色分けを設定する（初回・更新時）
 *   - addDates() ................. 今日から MONTHS_AHEAD か月先の月末まで、足りない日付の行を追加する（初期値も入れる）
 *   - deletePastDates() .......... 今日より前の日付の行を消し、残りを上に詰める（今日の行は残す）
 *   - refreshClosedLabels() ...... ホームページの定休日を読み、D列「区分」に「定休日」と表示する
 *   - checkInput() ............... 日付の重複や入力ミスを探して知らせる
 *   - sendUncheckedReminder() .... 近日中で、まだ誰も確認していない日をメールで知らせる
 *   - onEdit(e) .................. status・memo を変えたとき、E列「最終更新」に日時を記録する
 *   - enable〜() ................. 上の処理を自動で実行するよう設定する
 *
 * 列の構成: A=date / B=status / C=memo / D=区分（自動） / E=最終更新（自動）
 * Webサイトは A〜B 列だけを読む。D・E 列はシート上の目安で、サイトの表示には影響しない。
 *
 * 置き場所: スプレッドシートの「拡張機能 → Apps Script」に、このファイルの中身を貼り付けて使う。
 * このスクリプトはサイトへ書き込まない。定休日の確認のため、サイトの公開API（読み取り）だけを読む。
 */

// ───────────────────────────────────────────────
// 設定（必要に応じて書き換える）
// ───────────────────────────────────────────────

/** シート名。Webサイト側の環境変数 SHAKEN_SHEET_RANGE と合わせること */
const SHEET_NAME = '受け入れ状況';

/** 何か月先の月末まで日付を用意するか（Webサイトの表示期間と同じ 3） */
const MONTHS_AHEAD = 3;

/** 入力できる記号 */
const STATUS_LIST = ['〇', '△', '×'];

/**
 * 日付を追加したときに最初から入れておく記号（曜日ごと）。空文字なら空欄のまま。
 * 定休日の行には入れない（サイトで「定休日」と表示されるため）。
 * 安全のため〇は使わないこと（確認前に「受付可能」と出てしまう）。
 */
const DEFAULT_STATUS = { 月: '△', 火: '△', 水: '△', 木: '△', 金: '△', 土: '△', 日: '' };

/** 未確認の日のお知らせで、今日から何日分を調べるか */
const REMIND_DAYS_AHEAD = 7;

/** お知らせの送り先。空なら「お知らせを自動にする」を設定した人のアドレスに送る */
const NOTIFY_EMAIL = '';

/** ホームページのURL。定休日の判定はサイトの年間休日表（公開API）から読む */
const SITE_URL = 'https://www.kounan-auto.jp';

// ───────────────────────────────────────────────
// 固定値
// ───────────────────────────────────────────────

const COL_DATE = 1;
const COL_STATUS = 2;
const COL_MEMO = 3;
const COL_LABEL = 4;
const COL_CHECKED = 5;
const NUM_COLS = 5;
const CLOSED_LABEL = '定休日';
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** スプレッドシートを開いたときにメニューを出す（パソコンのブラウザでのみ表示される） */
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('車検カレンダー')
    .addItem('日付を追加する', 'addDates')
    .addItem('過ぎた日付を削除する', 'deletePastDates')
    .addItem('定休日の表示を更新する', 'refreshClosedLabels')
    .addItem('入力ミス・重複を確認する', 'checkInput')
    .addItem('未確認の日をメールで知らせる（今すぐ）', 'sendUncheckedReminder')
    .addSeparator()
    .addItem('シートを準備する（初回・更新時）', 'setupSheet')
    .addSubMenu(
      ui.createMenu('自動化の設定')
        .addItem('毎月の日付追加を自動にする', 'enableMonthlyAutoAdd')
        .addItem('過ぎた日付の削除を自動にする', 'enableDailyCleanup')
        .addItem('未確認の日のお知らせを自動にする', 'enableDailyReminder'),
    )
    .addToUi();
}

/**
 * status（B列）・memo（C列）が手で変更されたら、その行の E列「最終更新」に日時を記録する。
 * スクリプトによる書き込み（日付追加・削除）では動かないので、E列は「人が確認した印」になる。
 */
function onEdit(e) {
  const range = e && e.range;
  if (!range) return;
  const sheet = range.getSheet();
  if (sheet.getName() !== SHEET_NAME) return;
  if (range.getLastRow() < 2) return;
  // B〜C 列に掛からない編集（日付・区分・最終更新だけの編集）は記録しない
  if (range.getLastColumn() < COL_STATUS || range.getColumn() > COL_MEMO) return;

  const firstRow = Math.max(range.getRow(), 2);
  const count = range.getLastRow() - firstRow + 1;
  const now = new Date();
  sheet.getRange(firstRow, COL_CHECKED, count, 1).setValues(Array.from({ length: count }, () => [now]));
}

/** 「受け入れ状況」シートを用意する。何度実行しても入力済みの値は消えない（列を増やすときも実行する） */
function setupSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);

  // 見出し（1行目）。Webサイトは2行目から読む
  sheet.getRange(1, 1, 1, NUM_COLS).setValues([['date', 'status', 'memo', '区分', '最終更新']])
    .setFontWeight('bold').setBackground('#0E6469').setFontColor('#FFFFFF');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(COL_DATE, 170);
  sheet.setColumnWidth(COL_STATUS, 80);
  sheet.setColumnWidth(COL_MEMO, 320);
  sheet.setColumnWidth(COL_LABEL, 80);
  sheet.setColumnWidth(COL_CHECKED, 120);

  const maxRows = sheet.getMaxRows();
  const body = (col) => sheet.getRange(2, col, maxRows - 1, 1);
  // 日付は「2026-11-10（火）」の形で表示する（中身は日付データ）
  body(COL_DATE).setNumberFormat('yyyy-mm-dd（ddd）');
  body(COL_STATUS).setHorizontalAlignment('center').setFontSize(14);
  body(COL_LABEL).setHorizontalAlignment('center').setFontColor('#414B49');
  body(COL_CHECKED).setNumberFormat('m/d hh:mm').setFontColor('#667370');

  // status 列はプルダウンで 〇・△・× だけを選べるようにする（それ以外は入力を拒否）
  const statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(STATUS_LIST, true)
    .setAllowInvalid(false)
    .setHelpText('〇・△・× のいずれかを選んでください。空欄の日はサイトで「△」（定休日は「定休日」）になります。')
    .build();
  body(COL_STATUS).setDataValidation(statusRule);

  // date 列は日付だけを受け付ける
  const dateRule = SpreadsheetApp.newDataValidation()
    .requireDate()
    .setAllowInvalid(false)
    .setHelpText('日付を入力してください（例：2026-11-10）')
    .build();
  body(COL_DATE).setDataValidation(dateRule);

  // 色分け（上にある規則ほど優先）
  const rowRange = sheet.getRange(2, 1, maxRows - 1, NUM_COLS);
  const statusRange = body(COL_STATUS);
  const rules = [
    // 同じ日付が2行以上ある → 赤字で警告
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND($A2<>"",COUNTIF($A$2:$A,$A2)>1)')
      .setBackground('#FDE2E2').setFontColor('#A0171F').setBold(true)
      .setRanges([body(COL_DATE)]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('〇')
      .setBackground('#DCFCE7').setFontColor('#15803D').setRanges([statusRange]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('△')
      .setBackground('#FFEDD5').setFontColor('#C2410C').setRanges([statusRange]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('×')
      .setBackground('#FEE2E2').setFontColor('#C0202A').setRanges([statusRange]).build(),
    // 定休日の行は灰色（D列はホームページの年間休日表から自動で入る）
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(`=$D2="${CLOSED_LABEL}"`)
      .setBackground('#DDE3E2').setRanges([rowRange]).build(),
  ];
  sheet.setConditionalFormatRules(rules);

  // 見出し行は誤って消さないよう保護する（編集時に警告を出す）。前回の保護は付け直す
  const description = '見出し行（変更しないでください）';
  sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter((p) => p.getDescription() === description)
    .forEach((p) => p.remove());
  sheet.getRange(1, 1, 1, NUM_COLS).protect().setDescription(description).setWarningOnly(true);

  // この列を追加する前から入力済みの行は「確認済み」とみなす（お知らせが大量に届かないように）
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const range = sheet.getRange(2, 1, lastRow - 1, NUM_COLS);
    const values = range.getValues();
    const now = new Date();
    let changed = false;
    values.forEach((row) => {
      if (row[COL_STATUS - 1] !== '' && row[COL_CHECKED - 1] === '') {
        row[COL_CHECKED - 1] = now;
        changed = true;
      }
    });
    if (changed) range.setValues(values);
  }

  addDates();
}

/**
 * 今日から MONTHS_AHEAD か月先の月末まで、まだ無い日付の行を追加して日付順に並べる。
 * 追加した行には DEFAULT_STATUS の記号を入れる（定休日の行は空欄）。
 * ホームページから定休日を読めなかったときは、安全のため記号を入れず空欄にする。
 */
function addDates() {
  const sheet = getSheet_();
  const tz = tz_();
  const existing = new Set(readDates_(sheet).map((d) => dateKey_(d)));
  const closed = fetchClosedDates_();

  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const end = new Date(today.getFullYear(), today.getMonth() + MONTHS_AHEAD + 1, 0);

  const rows = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    if (existing.has(key)) continue;
    const isClosed = closed ? closed.has(key) : false;
    const status = closed && !isClosed ? DEFAULT_STATUS[weekday_(d)] || '' : '';
    rows.push([new Date(d), status, '', isClosed ? CLOSED_LABEL : '', '']);
  }
  if (rows.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, NUM_COLS).setValues(rows);
  }
  sortRows_(sheet);
  if (closed) writeClosedLabels_(sheet, closed);

  let message = rows.length > 0 ? `${rows.length}日分の日付を追加しました。` : '追加する日付はありませんでした。';
  if (rows.length > 0 && !closed) {
    message += '\nホームページから定休日を読めなかったため、記号は入れずに空欄にしました。';
  }
  notify_(message);
}

/**
 * 今日より前の日付の行を消し、残りの行を上に詰める（例：12月5日に実行すると12月4日までの行が消える）。
 * - 今日の行は残す
 * - 日付が読めない行は、入力ミスに気づけるよう消さずに残す
 * - 空の行は詰める
 * 行そのものは削除せず中身だけを書き直すので、プルダウンや色分けの設定はそのまま残る。
 * 最後に定休日の表示も更新する。
 */
function deletePastDates() {
  const sheet = getSheet_();
  const lastRow = sheet.getLastRow();
  let removed = 0;

  if (lastRow >= 2) {
    const todayKey = dateKey_(new Date());
    const range = sheet.getRange(2, 1, lastRow - 1, NUM_COLS);
    const values = range.getValues();
    const kept = values.filter((row) => {
      const [date, status, memo] = row;
      if (date === '' && status === '' && memo === '') return false; // 空の行は詰める
      if (!(date instanceof Date)) return true; // 読めない日付は残す
      if (dateKey_(date) >= todayKey) return true;
      removed++;
      return false;
    });
    if (removed > 0 || kept.length < values.length) {
      range.clearContent();
      if (kept.length > 0) sheet.getRange(2, 1, kept.length, NUM_COLS).setValues(kept);
    }
  }

  const closed = fetchClosedDates_();
  if (closed) writeClosedLabels_(sheet, closed);

  notify_(removed > 0 ? `${removed}日分の過ぎた日付を削除しました。` : '削除する過ぎた日付はありませんでした。');
}

/** ホームページの定休日を読み、D列「区分」を更新する */
function refreshClosedLabels() {
  const sheet = getSheet_();
  const closed = fetchClosedDates_();
  if (!closed) return notify_('ホームページから定休日を読めませんでした。時間をおいて、もう一度お試しください。');
  const count = writeClosedLabels_(sheet, closed);
  notify_(`定休日の表示を更新しました（${count}日）。`);
}

/** 日付の重複・読めない日付・〇△×以外の記号を探して知らせる */
function checkInput() {
  const sheet = getSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return notify_('データがありません。');

  const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
  const seen = {};
  const problems = [];
  values.forEach(([date, status], i) => {
    const rowNo = i + 2;
    if (date === '' && status === '') return;
    if (!(date instanceof Date)) {
      problems.push(`${rowNo}行目：日付が読めません（${date}）`);
      return;
    }
    const key = dateKey_(date);
    if (seen[key]) problems.push(`${rowNo}行目：${key} が ${seen[key]}行目と重複しています`);
    else seen[key] = rowNo;
    if (status !== '' && STATUS_LIST.indexOf(String(status).trim()) === -1) {
      problems.push(`${rowNo}行目：status「${status}」は使えません（〇・△・× のみ）`);
    }
  });

  notify_(problems.length === 0
    ? '問題は見つかりませんでした。'
    : `${problems.length}件の問題があります。\n\n${problems.slice(0, 30).join('\n')}` +
      '\n\n※重複している日は、サイトでは厳しい方（× → △ → 〇 の順）が表示されます。');
}

/**
 * 今日から REMIND_DAYS_AHEAD 日分で、まだ誰も確認していない日をメールで知らせる。
 * 対象：status が空欄の日 ／ 自動で入れた記号のまま E列「最終更新」が空の日 ／ 行が無い日。
 * 定休日（D列が「定休日」）は対象外。該当が無ければメールは送らない。
 */
function sendUncheckedReminder() {
  const sheet = getSheet_();
  const tz = tz_();
  const lastRow = sheet.getLastRow();
  const byDate = {};
  if (lastRow >= 2) {
    sheet.getRange(2, 1, lastRow - 1, NUM_COLS).getValues().forEach((row) => {
      if (row[0] instanceof Date) byDate[dateKey_(row[0])] = row;
    });
  }

  const lines = [];
  const today = new Date();
  for (let i = 0; i < REMIND_DAYS_AHEAD; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const key = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    const label = `${Utilities.formatDate(d, tz, 'M/d')}（${weekday_(d)}）`;
    const row = byDate[key];
    if (!row) {
      lines.push(`${label}：シートに行がありません（サイトでは△）`);
      continue;
    }
    if (row[COL_LABEL - 1] === CLOSED_LABEL) continue;
    const status = String(row[COL_STATUS - 1]).trim();
    if (status === '') lines.push(`${label}：未入力（サイトでは△）`);
    else if (row[COL_CHECKED - 1] === '') lines.push(`${label}：${status}（自動で入れた記号のまま、未確認）`);
  }

  if (lines.length === 0) return notify_('未確認の日はありません。');

  const to = NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
  const url = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  MailApp.sendEmail(
    to,
    `【車検受け入れ状況】未確認の日が${lines.length}日あります`,
    `今日から${REMIND_DAYS_AHEAD}日分で、まだ確認されていない日があります。\n\n` +
      `${lines.join('\n')}\n\n` +
      '記号を選び直すか memo に一言書くと「確認済み」になり、次回から知らせません。\n' +
      `スプレッドシート：${url}\n`,
  );
  notify_(`未確認の日が${lines.length}日あります。${to} にメールを送りました。`);
}

/** 毎月1日の朝6時ごろに日付を自動追加する（すでに設定済みなら何もしない） */
function enableMonthlyAutoAdd() {
  const exists = ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'addDates');
  if (!exists) {
    ScriptApp.newTrigger('addDates').timeBased().onMonthDay(1).atHour(6).create();
  }
  notify_(exists ? 'すでに自動追加が設定されています。' : '毎月1日に日付を自動で追加するよう設定しました。');
}

/** 毎日の深夜1時台に過ぎた日付を自動で削除する（すでに設定済みなら何もしない） */
function enableDailyCleanup() {
  const exists = ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'deletePastDates');
  if (!exists) {
    ScriptApp.newTrigger('deletePastDates').timeBased().everyDays(1).atHour(1).create();
  }
  notify_(exists ? 'すでに自動削除が設定されています。' : '毎日深夜に、過ぎた日付を自動で削除するよう設定しました。');
}

/** 毎朝8時台に未確認の日をメールで知らせる（すでに設定済みなら何もしない） */
function enableDailyReminder() {
  const exists = ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'sendUncheckedReminder');
  if (!exists) {
    ScriptApp.newTrigger('sendUncheckedReminder').timeBased().everyDays(1).atHour(8).create();
  }
  const to = NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
  notify_(exists ? 'すでにお知らせが設定されています。' : `毎朝、未確認の日があれば ${to} にメールで知らせるよう設定しました。`);
}

// ───────────────────────────────────────────────
// 内部用
// ───────────────────────────────────────────────

function getSheet_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(`「${SHEET_NAME}」シートがありません。メニューの「シートを準備する」を実行してください。`);
  return sheet;
}

/** スプレッドシートのタイムゾーン（東京にしておくこと） */
function tz_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
}

/** 日付を 'yyyy-MM-dd' にする（比較・照合用） */
function dateKey_(date) {
  return Utilities.formatDate(date, tz_(), 'yyyy-MM-dd');
}

/** 曜日（'日'〜'土'） */
function weekday_(date) {
  // 'u' は ISO の曜日番号（1=月曜〜7=日曜）
  return WEEKDAYS[Number(Utilities.formatDate(date, tz_(), 'u')) % 7];
}

function readDates_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, 1, lastRow - 1, 1).getValues().map((r) => r[0]).filter((v) => v instanceof Date);
}

/** 見出しを除いて日付順に並べる */
function sortRows_(sheet) {
  if (sheet.getLastRow() > 2) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, NUM_COLS).sort({ column: COL_DATE, ascending: true });
  }
}

/**
 * ホームページの公開API（/api/shaken-availability）から定休日の一覧を読む。
 * サイトがシートを読めていないとき（503）も、年間休日表の定休日は返ってくるのでそのまま使う。
 * 読めなかったら null。
 */
function fetchClosedDates_() {
  try {
    const res = UrlFetchApp.fetch(`${SITE_URL}/api/shaken-availability`, { muteHttpExceptions: true });
    const code = res.getResponseCode();
    if (code !== 200 && code !== 503) return null;
    const json = JSON.parse(res.getContentText());
    if (!json || !Array.isArray(json.days)) return null;
    return new Set(json.days.filter((d) => d.reason === 'closed').map((d) => d.date));
  } catch (e) {
    console.log(`定休日の取得に失敗しました: ${e}`);
    return null;
  }
}

/** D列「区分」を定休日の一覧に合わせて書き直す。書いた定休日の数を返す */
function writeClosedLabels_(sheet, closed) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const dates = sheet.getRange(2, COL_DATE, lastRow - 1, 1).getValues();
  let count = 0;
  const labels = dates.map(([date]) => {
    const isClosed = date instanceof Date && closed.has(dateKey_(date));
    if (isClosed) count++;
    return [isClosed ? CLOSED_LABEL : ''];
  });
  sheet.getRange(2, COL_LABEL, labels.length, 1).setValues(labels);
  return count;
}

/** 画面があればダイアログ、トリガー実行中ならログに出す */
function notify_(message) {
  try {
    SpreadsheetApp.getUi().alert(message);
  } catch (e) {
    console.log(message);
  }
}

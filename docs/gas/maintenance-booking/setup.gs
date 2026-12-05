/**
 * 点検・整備予約：シートの準備（見出し・プルダウン・書式・初期値・カレンダー・検索）とメニュー・トリガー
 *
 * setupSheets は何度実行しても壊れない。
 *   - シートは無いときだけ作る
 *   - 見出し・固定行・書式・プルダウン・条件付き書式は毎回整え直す
 *   - 初期値は、そのシートのデータ欄が空のときだけ入れる（既存のデータ行は消さない・上書きしない）
 * GASのAPIは関数の中でだけ呼ぶ（読み込んだ時点では何も実行しない）。
 */

/** タイムゾーン */
const SETUP_TIME_ZONE = 'Asia/Tokyo';

/** 灰色（自動の列の見出し・キャンセル行） */
const SETUP_GREY = '#d9d9d9';

/** カレンダーの受付停止の日の先頭に付ける文言（中身の数式と色付けの規則で共有する） */
const SETUP_STOP_LABEL = '【受付停止】';

/** 赤み（警告のある行・受付停止の日） */
const SETUP_RED = '#f4cccc';

/** 見出しの背景（自動でない列） */
const SETUP_HEADER_BG = '#ffffff';

/** 予約一覧のうち自動で入る列（見出しを灰色にする） */
const SETUP_AUTO_COLUMNS = [
    COL.number,
    COL.receivedAt,
    COL.end,
    COL.minutes,
    COL.userId,
    COL.notifiedAt,
    COL.notifiedDate,
    COL.result,
    COL.warning,
];

/** 作業メニューの見出し */
const SETUP_MENU_HEADERS = [
    '作業名',
    '予約種別',
    '所要時間（分）',
    '1日の上限',
    'ホームページで選べる',
    '表示順',
    '備考',
];

/** 作業メニューの初期値 */
const SETUP_MENU_ROWS = [
    ['タイヤ交換', '点検・整備', 30, '', '○', 1, ''],
    ['オイル交換', '点検・整備', 30, '', '○', 2, ''],
    ['12ヶ月点検', '点検・整備', 90, '', '○', 3, ''],
    ['車検', '車検', '', 2, '×', 4, ''],
];

/** 日別の設定の見出し */
const SETUP_OVERRIDE_HEADERS = ['日付', '受付停止', '停止する時間帯', '車検の上限（今は使わない）', 'メモ'];

/** 設定の見出し */
const SETUP_SETTINGS_HEADERS = ['項目', '値', ''];

/** 設定の初期値（A 見出し／B 値／C 終了時刻）。先頭7行が数値などの項目、続く7行が日曜以外→日曜の曜日 */
const SETUP_SETTINGS_ROWS = [
    [SETTING_LABELS.slotMinutes, DEFAULT_SETTINGS.slotMinutes, ''],
    [SETTING_LABELS.capacity, DEFAULT_SETTINGS.capacity, ''],
    [SETTING_LABELS.windowDays, DEFAULT_SETTINGS.windowDays, ''],
    [SETTING_LABELS.cutoffMinutes, '17:00', ''],
    [SETTING_LABELS.perUserLimit, DEFAULT_SETTINGS.perUserLimit, ''],
    [SETTING_LABELS.noticeMode, DEFAULT_SETTINGS.noticeMode, ''],
    [SETTING_LABELS.dailyBlocked, '', ''],
    [WEEKDAY_LABELS[1], '9:00', '18:00'],
    [WEEKDAY_LABELS[2], '9:00', '18:00'],
    [WEEKDAY_LABELS[3], '9:00', '18:00'],
    [WEEKDAY_LABELS[4], '9:00', '18:00'],
    [WEEKDAY_LABELS[5], '9:00', '18:00'],
    [WEEKDAY_LABELS[6], '9:00', '17:00'],
    [WEEKDAY_LABELS[0], '', ''],
];

/** カレンダーの曜日見出し（月曜始まり） */
const SETUP_CALENDAR_WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日'];

/** カレンダーに出す週の数 */
const SETUP_CALENDAR_WEEKS = 6;

/**
 * シート名を数式用に '名前' の形にする。
 * @param {string} name
 * @return {string}
 */
function quoteSheet_(name) {
    return "'" + name + "'";
}

/**
 * シートを取る。無ければ作る。
 * @param {Object} ss スプレッドシート
 * @param {string} name
 * @return {Object} シート
 */
function ensureSheet_(ss, name) {
    return ss.getSheetByName(name) || ss.insertSheet(name);
}

/**
 * データ欄（2行目以降）が空か。
 * @param {Object} sheet
 * @return {boolean}
 */
function isDataEmpty_(sheet) {
    return sheet.getLastRow() <= 1;
}

/**
 * 1行目に見出しを書き、太字・固定行にする。
 * @param {Object} sheet
 * @param {string[]} headers
 */
function writeHeader_(sheet, headers) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
}

/**
 * 全シートを整える（何度実行してもよい）。
 */
function setupSheets() {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ss.setSpreadsheetTimeZone(SETUP_TIME_ZONE);

    // プルダウンが他のシートを参照するので、先に全シートを作る
    const bookings = ensureSheet_(ss, SHEET.bookings);
    const calendar = ensureSheet_(ss, SHEET.calendar);
    const search = ensureSheet_(ss, SHEET.search);
    const settings = ensureSheet_(ss, SHEET.settings);
    const menu = ensureSheet_(ss, SHEET.menu);
    const overrides = ensureSheet_(ss, SHEET.overrides);

    setupBookings_(bookings, menu);
    setupMenu_(menu);
    setupOverrides_(overrides);
    setupSettings_(settings);
    setupCalendar_(calendar);
    setupSearch_(search);
}

/**
 * 予約一覧：見出し・固定行・フィルタ・プルダウン・表示形式・条件付き書式。
 * @param {Object} sheet 予約一覧
 * @param {Object} menuSheet 作業メニュー
 */
function setupBookings_(sheet, menuSheet) {
    const numCols = HEADERS.length;
    writeHeader_(sheet, HEADERS);
    sheet.getRange(1, 1, 1, numCols).setBackground(SETUP_HEADER_BG);
    for (let i = 0; i < SETUP_AUTO_COLUMNS.length; i++) {
        sheet.getRange(1, SETUP_AUTO_COLUMNS[i]).setBackground(SETUP_GREY);
    }

    // 基本フィルタ（無いときだけ作る。後から足した行も含むよう、シートの最終行まで）
    if (!sheet.getFilter()) {
        sheet.getRange(1, 1, sheet.getMaxRows(), numCols).createFilter();
    }

    const rows = Math.max(sheet.getMaxRows() - 1, 1);
    const listRule = function (values) {
        return SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
    };
    sheet.getRange(2, COL.route, rows, 1).setDataValidation(listRule([ROUTE.line, ROUTE.phone]));
    sheet
        .getRange(2, COL.status, rows, 1)
        .setDataValidation(listRule([STATUS.booked, STATUS.visited, STATUS.cancelled]));
    // 作業内容は「作業名, 作業名」とつないで入るので、範囲の外の値も許す（スクリプトからの書き込みは入力規則を通らないが、手入力で複数の作業を入れても警告が出ないようにする）
    // 手作業で「複数選択を許可」にした設定を消さないよう、入力規則がまだ無いときだけ付ける
    if (sheet.getRange(2, COL.works).getDataValidation() === null) {
        sheet
            .getRange(2, COL.works, rows, 1)
            .setDataValidation(
                SpreadsheetApp.newDataValidation()
                    .requireValueInRange(menuSheet.getRange('A2:A'), true)
                    .setAllowInvalid(true)
                    .build()
            );
    }

    // 表示形式（電話番号・ナンバーは先頭の0を守るため文字列）
    sheet.getRange(2, COL.receivedAt, rows, 1).setNumberFormat('yyyy/MM/dd H:mm');
    sheet.getRange(2, COL.date, rows, 1).setNumberFormat('yyyy/MM/dd');
    sheet.getRange(2, COL.start, rows, 1).setNumberFormat('H:mm');
    sheet.getRange(2, COL.end, rows, 1).setNumberFormat('H:mm');
    sheet.getRange(2, COL.phone, rows, 1).setNumberFormat('@');
    sheet.getRange(2, COL.plateLast4, rows, 1).setNumberFormat('@');

    // 条件付き書式（先に書いた規則が優先：キャンセル → 警告）
    const area = sheet.getRange(2, 1, rows, numCols);
    const cancelRule = SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$O2="' + STATUS.cancelled + '"')
        .setBackground(SETUP_GREY)
        .setRanges([area])
        .build();
    const warningRule = SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$T2<>""')
        .setBackground(SETUP_RED)
        .setRanges([area])
        .build();
    sheet.setConditionalFormatRules([cancelRule, warningRule]);
}

/**
 * 作業メニュー：見出しと（空のときだけ）初期値。
 * @param {Object} sheet
 */
function setupMenu_(sheet) {
    writeHeader_(sheet, SETUP_MENU_HEADERS);
    if (isDataEmpty_(sheet)) {
        sheet.getRange(2, 1, SETUP_MENU_ROWS.length, SETUP_MENU_HEADERS.length).setValues(SETUP_MENU_ROWS);
    }
    const rows = Math.max(sheet.getMaxRows() - 1, 1);
    sheet
        .getRange(2, 5, rows, 1)
        .setDataValidation(
            SpreadsheetApp.newDataValidation().requireValueInList(['○', '×'], true).setAllowInvalid(true).build()
        );
}

/**
 * 日別の設定：見出し・日付の表示形式・受付停止のチェックボックス。初期値はなし。
 * @param {Object} sheet
 */
function setupOverrides_(sheet) {
    writeHeader_(sheet, SETUP_OVERRIDE_HEADERS);
    const rows = Math.max(sheet.getMaxRows() - 1, 1);
    sheet.getRange(2, 1, rows, 1).setNumberFormat('yyyy/MM/dd');
    // insertCheckboxes() は全セルを FALSE に戻してしまうので、入力規則だけを付ける（受付停止の TRUE を守る）
    sheet.getRange(2, 2, rows, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
    sheet.getRange(2, 3, rows, 1).setNumberFormat('@');
}

/**
 * 設定：見出しと（空のときだけ）初期値、「前日のお知らせ」のプルダウン。
 * @param {Object} sheet
 */
function setupSettings_(sheet) {
    writeHeader_(sheet, SETUP_SETTINGS_HEADERS);
    if (isDataEmpty_(sheet)) {
        const count = SETUP_SETTINGS_ROWS.length;
        // 時刻の値は表示形式を先に決めてから入れる（文字列として読まれないように）
        sheet.getRange(2, 2, count, 2).setNumberFormat('H:mm');
        sheet.getRange(2, 2, 3, 1).setNumberFormat('0');
        sheet.getRange(6, 2, 1, 1).setNumberFormat('0');
        sheet.getRange(7, 2, 1, 1).setNumberFormat('@');
        sheet.getRange(8, 2, 1, 1).setNumberFormat('@');
        sheet.getRange(2, 1, count, 3).setValues(SETUP_SETTINGS_ROWS);
    }
    // 行の順番が変わっても動くよう、A列の見出しで「前日のお知らせ」の行を探す
    const labels = sheet.getRange(2, 1, Math.max(sheet.getLastRow() - 1, 1), 1).getValues();
    for (let i = 0; i < labels.length; i++) {
        if (normalizeText(labels[i][0]) === normalizeText(SETTING_LABELS.noticeMode)) {
            sheet
                .getRange(2 + i, 2)
                .setDataValidation(
                    SpreadsheetApp.newDataValidation().requireValueInList(NOTICE_MODES, true).setAllowInvalid(false).build()
                );
        }
    }
}

/**
 * 列番号（1始まり）をA1表記の列名にする。
 * @param {number} col
 * @return {string}
 */
function columnLetter_(col) {
    return String.fromCharCode(64 + col);
}

/**
 * カレンダー：表示月・曜日見出し・6週ぶんの日付と中身の数式・条件付き書式。
 * 表示月（B1）は、空のときだけ既定の数式を入れる（手で変えた月を守る）。
 * @param {Object} sheet
 */
function setupCalendar_(sheet) {
    const b = quoteSheet_(SHEET.bookings);
    const o = quoteSheet_(SHEET.overrides);
    sheet.getRange('A1').setValue('表示する月').setFontWeight('bold');
    const monthCell = sheet.getRange('B1');
    if (monthCell.getFormula() === '' && monthCell.getValue() === '') {
        monthCell.setFormula('=DATE(YEAR(TODAY()),MONTH(TODAY()),1)');
    }
    monthCell.setNumberFormat('yyyy/MM');
    sheet.getRange(3, 1, 1, 7).setValues([SETUP_CALENDAR_WEEKDAYS]).setFontWeight('bold').setHorizontalAlignment('center');

    const formulas = [];
    const rules = [];
    for (let w = 0; w < SETUP_CALENDAR_WEEKS; w++) {
        const dateRow = 4 + w * 2;
        const bodyRow = dateRow + 1;
        const dateFormulas = [];
        const bodyFormulas = [];
        for (let c = 0; c < 7; c++) {
            const dateCell = columnLetter_(c + 1) + dateRow;
            // キャンセル以外のその日の予約の件数（0件のときは出さない）
            const count = 'COUNTIFS(' + b + '!$E$2:$E,' + dateCell + ',' + b + '!$O$2:$O,"<>' + STATUS.cancelled + '")';
            dateFormulas.push('=$B$1-WEEKDAY($B$1,3)+' + w * 7 + '+' + c);
            // 並びは「【受付停止】」→「n件」→一覧（色付けの規則が先頭の文言を見るため、受付停止を先頭に保つ）
            bodyFormulas.push(
                '=IF(COUNTIFS(' + o + '!$A:$A,' + dateCell + ',' + o + '!$B:$B,TRUE)>0,"' + SETUP_STOP_LABEL + '"&CHAR(10),"")' +
                    '&IF(' + count + '>0,' + count + '&"件"&CHAR(10),"")' +
                    '&IFERROR(TEXTJOIN(CHAR(10),TRUE,SORT(FILTER(TEXT(' + b + '!$F$2:$F,"h:mm")&" "&' + b + '!$J$2:$J&"（"&' + b + '!$H$2:$H&"）",' +
                    b + '!$E$2:$E=' + dateCell + ',' + b + '!$O$2:$O<>"' + STATUS.cancelled + '"),' +
                    'FILTER(' + b + '!$F$2:$F,' + b + '!$E$2:$E=' + dateCell + ',' + b + '!$O$2:$O<>"' + STATUS.cancelled + '"),TRUE)),"")'
            );
        }
        formulas.push(dateFormulas, bodyFormulas);

        // 行ごとに規則を分ける（相対参照は範囲の左上が基準のため）
        rules.push(
            SpreadsheetApp.newConditionalFormatRule()
                .whenFormulaSatisfied('=MONTH(A' + dateRow + ')<>MONTH($B$1)')
                .setFontColor('#999999')
                .setRanges([sheet.getRange(dateRow, 1, 1, 7)])
                .build(),
            SpreadsheetApp.newConditionalFormatRule()
                .whenFormulaSatisfied('=LEFT(A' + bodyRow + ',LEN("' + SETUP_STOP_LABEL + '"))="' + SETUP_STOP_LABEL + '"')
                .setBackground(SETUP_RED)
                .setRanges([sheet.getRange(bodyRow, 1, 1, 7)])
                .build()
        );
    }
    const area = sheet.getRange(4, 1, SETUP_CALENDAR_WEEKS * 2, 7);
    area.setFormulas(formulas);
    area.setVerticalAlignment('top');
    for (let w = 0; w < SETUP_CALENDAR_WEEKS; w++) {
        sheet.getRange(4 + w * 2, 1, 1, 7).setNumberFormat('d').setFontWeight('bold').setBackground('#f3f3f3');
        sheet.getRange(5 + w * 2, 1, 1, 7).setWrap(true);
    }
    sheet.setColumnWidths(1, 7, 150);
    sheet.setConditionalFormatRules(rules);
}

/**
 * 検索：検索語・キャンセルを含めるチェックボックス・見出しの写し・結果の数式。
 * B1・B2 の入力値は触らない（B2 はチェックボックスの設定だけ）。
 * @param {Object} sheet
 */
function setupSearch_(sheet) {
    const b = quoteSheet_(SHEET.bookings);
    sheet.getRange('A1').setValue('検索語（お名前・電話・ナンバー・受付番号）').setFontWeight('bold');
    sheet.getRange('A2').setValue('キャンセルも含める').setFontWeight('bold');
    // 値（TRUE/FALSE）を変えないよう、入力規則だけを付ける
    sheet.getRange('B2').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
    sheet.getRange('B1').setNumberFormat('@');
    sheet.getRange(4, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold').setBackground(SETUP_GREY);
    sheet.setFrozenRows(4);
    sheet
        .getRange('A5')
        .setFormula(
            '=IF(B1="","検索語を入力してください",IFERROR(FILTER(' + b + '!A2:U,' +
                '(ISNUMBER(SEARCH(B1,' + b + '!J2:J))+ISNUMBER(SEARCH(B1,' + b + '!M2:M&""))+ISNUMBER(SEARCH(B1,' + b + '!K2:K&""))+ISNUMBER(SEARCH(B1,' + b + '!A2:A)))>0,' +
                '(B2=TRUE)+(' + b + '!O2:O<>"' + STATUS.cancelled + '")),"該当する予約はありません"))'
        );
}

/**
 * スプレッドシートを開いたときにメニュー「予約管理」を出す。
 */
function onOpen() {
    SpreadsheetApp.getUi()
        .createMenu('予約管理')
        .addItem('警告を更新', 'refreshAllWarnings')
        .addItem('シートを整える', 'setupSheets')
        .addToUi();
}

/**
 * トリガーを作り直す（手動で1回実行する）。
 * 既存の handleEdit・dailyNotice・monthlyReport・inspectionNotice のトリガーを消してから作る。
 */
function installTriggers() {
    const handlers = ['handleEdit', 'dailyNotice', 'monthlyReport', 'inspectionNotice'];
    const existing = ScriptApp.getProjectTriggers();
    for (let i = 0; i < existing.length; i++) {
        if (handlers.indexOf(existing[i].getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(existing[i]);
    }
    ScriptApp.newTrigger('handleEdit').forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet()).onEdit().create();
    ScriptApp.newTrigger('dailyNotice').timeBased().everyDays(1).atHour(17).create();
    ScriptApp.newTrigger('monthlyReport').timeBased().onMonthDay(1).atHour(9).create();
    // 12ヶ月点検のお知らせ。車検リマインダー（9時台）と前日のお知らせ（17時台）と重ならない時間にする
    ScriptApp.newTrigger('inspectionNotice').timeBased().everyDays(1).atHour(10).create();
}

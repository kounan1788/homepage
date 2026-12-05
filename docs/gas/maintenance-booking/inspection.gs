/**
 * 12ヶ月点検のお知らせ（LINE push）
 *
 * 車検リマインダー（docs/gas/reminder.gs）に登録された方へ、12ヶ月点検の時期が近づいたことを知らせる。
 * 車検リマインダーのスプレッドシートは「読むだけ」。書き込みは一切しない（車検の仕組みには手を入れないため）。
 * 送ったかどうかの記録は、このスプレッドシートの「点検のお知らせ」シートに残す。
 *
 * inspectionNotice      … 毎日10時台のトリガー。設定「12ヶ月点検のお知らせ」で 試運転／送信する／止める を切り替える
 * setupInspectionNotice … 初回に手動で1回実行する。記録のシートと設定の行（試運転）を作る
 *
 * スクリプトのプロパティ：
 *   REMINDER_SPREADSHEET_ID（必須）… 車検リマインダーのスプレッドシートのID
 *   INSPECTION_BOOKING_URL（任意）… 文面に載せる予約ページのURL（空なら載せない）
 *   LINE_CHANNEL_ACCESS_TOKEN（送信する のとき必須）
 *
 * 上半分は GASのAPIを使わない純粋な関数（テストから node:vm で読み込むため）。
 * rules.gs の normalizeText・toYmd・addDaysYmd・NOTICE_MODES、messages.gs の LINE_USER_ID_PATTERN、
 * main.gs の getProp_・getSheet_・readRows_・ymdToSheetDate_・TEL・SHEET、notify.gs の mailOwner_・LINE_PUSH_URL・NOTICE_SENT を使う。
 */

/** 設定シートA列の見出し。この行が無いあいだは何もしない */
const INSPECTION_MODE_LABEL = '12ヶ月点検のお知らせ';

/** 送ったかどうかの記録のシート */
const INSPECTION_LOG_SHEET = '点検のお知らせ';

/** 記録のシートの見出し */
const INSPECTION_LOG_HEADERS = ['送信日時', 'LINE userId', 'お名前', '点検の時期', '結果'];

/** 試運転で一覧に載せたことを示す結果の値 */
const INSPECTION_DRY_RUN = '試運転';

/** 点検の時期の何日前から知らせるか */
const INSPECTION_NOTICE_DAYS_BEFORE = 30;

/** 車検リマインダーのシート名（reminder.gs の SHEET_NAME） */
const REMINDER_SHEET_NAME = 'registrations';

/** 車検リマインダーのシートから読む列の見出し（reminder.gs の HEADERS と同じ文字） */
const REMINDER_COLUMNS = {
    expiryDate: '満了日',
    name: '氏名',
    userId: 'LINE userId',
    carModel: '車種',
    plate: 'ナンバー下4桁',
    noticeDate: '通知予定日',
    result: '送信結果',
    intervalYears: '次回間隔（年）',
};

// ---------------------------------------------------------------------------
// 純粋な関数
// ---------------------------------------------------------------------------

/**
 * 「次回間隔（年）」を読む。reminder.gs の parseIntervalYears_ と同じ読み方にそろえる
 * （空欄・0・読めない値は2年、3年を超える値は3年）。
 * @param {*} value
 * @return {number}
 */
function parseReminderInterval(value) {
    const years = Math.round(Number(normalizeText(value)));
    if (normalizeText(value) === '' || !isFinite(years) || years <= 0) return 2;
    return years > 3 ? 3 : years;
}

/**
 * 日付に年を足す（負の数も可）。2月29日から先が無い年は3月1日になる（reminder.gs の addYears_ と同じ）。
 * @param {string} ymd 'YYYY-MM-DD'
 * @param {number} years
 * @return {string}
 */
function addYearsYmd(ymd, years) {
    const p = ymd.split('-');
    return addDaysYmd(String(Number(p[0]) + years) + '-' + p[1] + '-01', Number(p[2]) - 1);
}

/**
 * 満了日と車検の間隔から、次の車検までにある12ヶ月点検の時期を返す（古い順）。
 * 車検のある年は車検と一緒に点検するので、それ以外の年の「満了日と同じ月日」を点検の時期とする。
 * @param {string} expiryDate 'YYYY-MM-DD'
 * @param {number} intervalYears 1〜3
 * @return {string[]}
 */
function inspectionDueDates(expiryDate, intervalYears) {
    const dates = [];
    for (let back = intervalYears - 1; back >= 1; back--) dates.push(addYearsYmd(expiryDate, -back));
    return dates;
}

/**
 * 車検リマインダーのシートの値（見出し行を含む）を読む。列は見出しの名前で探す。
 * @param {any[][]} values
 * @return {Array<{userId: string, name: string, carModel: string, plate: string, expiryDate: (string|null), intervalYears: number, stopped: boolean}>}
 */
function parseRegistrations(values) {
    const header = (values[0] || []).map(normalizeText);
    const index = {};
    const missing = [];
    Object.keys(REMINDER_COLUMNS).forEach(function (key) {
        const i = header.indexOf(normalizeText(REMINDER_COLUMNS[key]));
        if (i < 0) missing.push(REMINDER_COLUMNS[key]);
        index[key] = i;
    });
    if (missing.length > 0) {
        throw new Error('車検リマインダーのシートに見出しがありません：' + missing.join('、'));
    }

    return values.slice(1).map(function (row) {
        return {
            userId: normalizeText(row[index.userId]),
            name: normalizeText(row[index.name]),
            carModel: normalizeText(row[index.carModel]),
            plate: normalizeText(row[index.plate]),
            expiryDate: toYmd(row[index.expiryDate]),
            intervalYears: parseReminderInterval(row[index.intervalYears]),
            // 車検の通知を送れずに止めた行（通知予定日が空・送信結果あり）。ブロックされている見込みが高い
            stopped: toYmd(row[index.noticeDate]) === null && normalizeText(row[index.result]) !== '',
        };
    });
}

/**
 * 今日お知らせを送る対象を選ぶ。
 * 点検の時期の30日前から前日までのあいだで、その方・その点検の時期の記録がまだ無いもの。
 * 期間で判定するので、トリガーが1日動かなかった日があっても翌日に拾える。
 * @param {Array<Object>} registrations parseRegistrations の結果
 * @param {string} today 'YYYY-MM-DD'
 * @param {Set<string>} sentKeys 'userId|点検の時期' の集合
 * @return {Array<{userId: string, name: string, carModel: string, plate: string, dueDate: string}>}
 */
function selectInspectionTargets(registrations, today, sentKeys) {
    const targets = [];
    registrations.forEach(function (r) {
        if (r.stopped || r.expiryDate === null || !LINE_USER_ID_PATTERN.test(r.userId)) return;
        inspectionDueDates(r.expiryDate, r.intervalYears).forEach(function (due) {
            const from = addDaysYmd(due, -INSPECTION_NOTICE_DAYS_BEFORE);
            if (today < from || today >= due) return;
            if (sentKeys.has(r.userId + '|' + due)) return;
            targets.push({ userId: r.userId, name: r.name, carModel: r.carModel, plate: r.plate, dueDate: due });
        });
    });
    return targets;
}

/**
 * 記録のシートの行（見出し行を除く）から、もう扱った 'userId|点検の時期' を集める。
 * 送信する のときは試運転の記録を数えない（試運転では実際には送っていないため）。
 * 失敗の記録は数える（電話でフォローするので、毎日送り直さない）。
 * @param {any[][]} rows 送信日時／LINE userId／お名前／点検の時期／結果
 * @param {string} mode 試運転 または 送信する
 * @return {Set<string>}
 */
function collectSentKeys(rows, mode) {
    const keys = new Set();
    rows.forEach(function (row) {
        if (mode !== INSPECTION_DRY_RUN && normalizeText(row[4]) === INSPECTION_DRY_RUN) return;
        const due = toYmd(row[3]);
        if (due !== null) keys.add(normalizeText(row[1]) + '|' + due);
    });
    return keys;
}

/**
 * 設定シート（A:C）から「12ヶ月点検のお知らせ」の値を読む。
 * 行が無ければ 止める（初回の setupInspectionNotice を実行するまでは何もしない）、読めない値は 試運転。
 * @param {any[][]} rows
 * @return {string}
 */
function readInspectionMode(rows) {
    for (let i = 0; i < rows.length; i++) {
        if (normalizeText(rows[i][0]) !== normalizeText(INSPECTION_MODE_LABEL)) continue;
        const mode = normalizeText(rows[i][1]);
        return NOTICE_MODES.indexOf(mode) >= 0 ? mode : NOTICE_MODES[0];
    }
    return '止める';
}

/**
 * お知らせの文面。テキスト1通に収める（車検リマインダーの文面に形をそろえる）。
 * ※公開前にお店で確認して直すこと（運用手順書を参照）
 * @param {{name: string, carModel: string, plate: string, dueDate: string}} target
 * @param {string} tel お店の電話番号
 * @param {string} bookingUrl 予約ページのURL（空なら載せない）
 * @return {string}
 */
function buildInspectionMessage(target, tel, bookingUrl) {
    const p = target.dueDate.split('-');
    const carParts = [];
    if (target.carModel) carParts.push('車種：' + target.carModel);
    if (target.plate) carParts.push('ナンバー：' + target.plate);

    const lines = [
        target.name ? target.name + '様' : 'お客様',
        '港南自動車サービスです。いつもありがとうございます。',
        '',
        'ご登録いただいたお車の12ヶ月点検の時期が近づいてまいりました。',
        '■ 点検の時期の目安：' + Number(p[0]) + '年' + Number(p[1]) + '月ごろ',
    ];
    if (carParts.length > 0) lines.push('■ ' + carParts.join('／'));
    lines.push(
        '',
        '12ヶ月点検を受けられた方は、次回の車検で「点検実施割引 2,200円」の対象になります。',
        '',
        '■ ご予約'
    );
    // URLは文字と続けるとLINEでリンクにならないことがあるため、URLだけの行にする
    if (bookingUrl) lines.push(bookingUrl);
    lines.push(
        (bookingUrl ? '' : 'ご予約は、') + 'このLINEへのご返信、またはお電話でも承ります。',
        '',
        '■ お電話',
        tel,
        '平日 9:00〜18:00 ／ 土曜 9:00〜17:00',
        '',
        '※このお知らせの停止をご希望の場合は、本アカウントをブロック、または ' + tel + ' までご連絡ください。'
    );
    return lines.join('\n');
}

// ---------------------------------------------------------------------------
// GASのAPIを使う処理
// ---------------------------------------------------------------------------

/**
 * 12ヶ月点検のお知らせ。毎日10時台のトリガーで実行する。
 */
function inspectionNotice() {
    const mode = readInspectionMode(readRows_(SHEET.settings, 1, 3));
    if (mode === '止める') return;

    const reminderId = getProp_('REMINDER_SPREADSHEET_ID');
    if (reminderId === '') {
        mailOwner_(
            '【要対応】12ヶ月点検のお知らせを確認できませんでした',
            'スクリプトのプロパティ REMINDER_SPREADSHEET_ID（車検リマインダーのスプレッドシートのID）が設定されていません。'
        );
        return;
    }

    let registrations;
    try {
        // 車検リマインダーのシートは読むだけ
        const sheet = SpreadsheetApp.openById(reminderId).getSheetByName(REMINDER_SHEET_NAME);
        if (sheet === null) throw new Error('車検リマインダーのスプレッドシートに「' + REMINDER_SHEET_NAME + '」シートがありません');
        registrations = parseRegistrations(sheet.getDataRange().getValues());
    } catch (err) {
        console.error(err);
        mailOwner_('【要対応】12ヶ月点検のお知らせを確認できませんでした', String(err && err.message ? err.message : err));
        return;
    }

    const today = toYmd(new Date());
    const logRows = readRows_(INSPECTION_LOG_SHEET, 2, INSPECTION_LOG_HEADERS.length);
    const targets = selectInspectionTargets(registrations, today, collectSentKeys(logRows, mode));
    if (targets.length === 0) return;

    const bookingUrl = getProp_('INSPECTION_BOOKING_URL');
    if (mode === INSPECTION_DRY_RUN) {
        sendInspectionDryRun_(targets, today, bookingUrl);
        return;
    }
    sendInspectionNotices_(targets, bookingUrl);
}

/**
 * 記録のシートへ1行足す。
 * @param {{userId: string, name: string, dueDate: string}} target
 * @param {string} result
 */
function appendInspectionLog_(target, result) {
    const sheet = getSheet_(INSPECTION_LOG_SHEET);
    sheet
        .getRange(sheet.getLastRow() + 1, 1, 1, INSPECTION_LOG_HEADERS.length)
        .setValues([[new Date(), target.userId, toTextCell_(target.name), ymdToSheetDate_(target.dueDate), result]]);
}

/**
 * 試運転：送らずに、対象の一覧と送る文面を店舗へメールし、記録に 試運転 と書く（同じ方を毎日載せないため）。
 * @param {Array<Object>} targets
 * @param {string} today 'YYYY-MM-DD'
 * @param {string} bookingUrl
 */
function sendInspectionDryRun_(targets, today, bookingUrl) {
    const lines = ['12ヶ月点検のお知らせの試運転です（LINEには送っていません）。', ''];
    targets.forEach(function (t) {
        lines.push('お名前：' + (t.name || '（なし）') + ' ／ 点検の時期：' + t.dueDate + ' ／ userId：' + t.userId);
        lines.push(buildInspectionMessage(t, TEL, bookingUrl));
        lines.push('----------');
        appendInspectionLog_(t, INSPECTION_DRY_RUN);
    });
    lines.push(
        '設定シートの「' + INSPECTION_MODE_LABEL + '」を「送信する」にすると、この方々へ送られます' +
            '（点検の時期の前日までに切り替えた場合）。'
    );
    mailOwner_('【試運転】12ヶ月点検のお知らせ（' + today + '）' + targets.length + '件', lines.join('\n'));
}

/**
 * 1件ずつ LINE へ送り、結果を記録のシートへ書く。送れなかった方はまとめて店舗へメールする。
 * @param {Array<Object>} targets
 * @param {string} bookingUrl
 */
function sendInspectionNotices_(targets, bookingUrl) {
    const token = getProp_('LINE_CHANNEL_ACCESS_TOKEN');
    if (token === '') {
        console.error('LINE_CHANNEL_ACCESS_TOKEN が設定されていないため、12ヶ月点検のお知らせを送れません');
        mailOwner_(
            '【要対応】12ヶ月点検のお知らせを送れませんでした',
            'スクリプトのプロパティ LINE_CHANNEL_ACCESS_TOKEN が設定されていません。' + targets.length + '件が未送信です。'
        );
        return;
    }

    const failures = [];
    targets.forEach(function (t) {
        let result;
        try {
            const res = UrlFetchApp.fetch(LINE_PUSH_URL, {
                method: 'post',
                headers: { Authorization: 'Bearer ' + token },
                contentType: 'application/json',
                payload: JSON.stringify({ to: t.userId, messages: [{ type: 'text', text: buildInspectionMessage(t, TEL, bookingUrl) }] }),
                muteHttpExceptions: true,
            });
            const code = res.getResponseCode();
            result = code >= 200 && code < 300 ? NOTICE_SENT : '失敗：HTTP ' + code;
        } catch (err) {
            console.error(err);
            result = '失敗：通信エラー';
        }
        // 送るたびにすぐ記録する（途中で止まっても、送った方へ二度送らないため）
        appendInspectionLog_(t, result);
        if (result !== NOTICE_SENT) failures.push((t.name || '（お名前なし）') + ' 様（点検の時期 ' + t.dueDate + '・' + result + '）');
    });

    if (failures.length > 0) {
        mailOwner_(
            '【要確認】12ヶ月点検のお知らせの送信に失敗しました',
            'ブロックや友だち解除が原因のことが多いため、必要に応じてお電話でご案内ください。翌日以降の送り直しはしません。\n\n' +
                failures.join('\n')
        );
    }
}

/**
 * 指定した月に送った12ヶ月点検のお知らせの件数（月次レポート用）。記録のシートが無ければ0。
 * @param {string} ym 'YYYY-MM'
 * @return {number}
 */
function countInspectionSent_(ym) {
    if (SpreadsheetApp.getActiveSpreadsheet().getSheetByName(INSPECTION_LOG_SHEET) === null) return 0;
    return readRows_(INSPECTION_LOG_SHEET, 2, INSPECTION_LOG_HEADERS.length).filter(function (row) {
        const sentYmd = toYmd(row[0]);
        return sentYmd !== null && sentYmd.slice(0, 7) === ym && normalizeText(row[4]) === NOTICE_SENT;
    }).length;
}

/**
 * 初回に手動で1回実行する。記録のシートと、設定シートの「12ヶ月点検のお知らせ」の行（試運転）を作る。
 * すでにあるものは触らない（何度実行してもよい）。
 */
function setupInspectionNotice() {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss.getSheetByName(INSPECTION_LOG_SHEET) === null) {
        const log = ss.insertSheet(INSPECTION_LOG_SHEET);
        log.getRange(1, 1, 1, INSPECTION_LOG_HEADERS.length).setValues([INSPECTION_LOG_HEADERS]);
        log.setFrozenRows(1);
    }

    const labels = readRows_(SHEET.settings, 1, 1);
    for (let i = 0; i < labels.length; i++) {
        if (normalizeText(labels[i][0]) === normalizeText(INSPECTION_MODE_LABEL)) return;
    }
    const settings = getSheet_(SHEET.settings);
    const row = settings.getLastRow() + 1;
    settings.getRange(row, 1, 1, 3).setValues([[INSPECTION_MODE_LABEL, INSPECTION_DRY_RUN, '']]);
    settings
        .getRange(row, 2)
        .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(NOTICE_MODES, true).setAllowInvalid(false).build());
}

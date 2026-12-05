/**
 * 点検・整備予約：前日のお知らせ（LINE push）と月次レポート
 *
 * dailyNotice  … 毎日17時台のトリガー。設定「前日のお知らせ」で 試運転／送信する／止める を切り替える
 * monthlyReport … 毎月1日のトリガー。前月に送った件数を店舗へメールする
 *
 * スクリプトのプロパティ：LINE_CHANNEL_ACCESS_TOKEN（送信する のとき必須）／OWNER_EMAIL
 * main.gs の readCtx_・getProp_・getOwnerEmail_・ymdToSheetDate_ などを使う。
 */

/** LINE の push API */
const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';

/** 送信結果の値 */
const NOTICE_SENT = '送信済';

/**
 * 店舗へメールする。失敗してもログだけ残す（お知らせ処理は止めない）。
 * @param {string} subject
 * @param {string} body
 */
function mailOwner_(subject, body) {
    try {
        MailApp.sendEmail(getOwnerEmail_(), subject, body);
    } catch (err) {
        console.error('店舗へのメールに失敗しました', err);
    }
}

/**
 * 前日のお知らせ。明日の予約のうち、まだ通知していない予約済の予約が対象。
 */
function dailyNotice() {
    // 予約を書き込み中の行を読まないよう、対象の選び出しだけスクリプトロックの中で行う
    // （LINEへ送る間はロックを離す。送信中に予約受付を待たせないため。書くのは Q〜S列だけで、行は後ろへ足されるだけなので安全）
    let mode = '止める';
    let tomorrow = '';
    let targets = [];
    withScriptLock_(function () {
        const ctx = readCtx_();
        mode = ctx.settings.noticeMode;
        if (mode === '止める') return;
        tomorrow = addDaysYmd(toYmd(new Date()), 1);
        targets = selectNoticeTargets(ctx.bookings, tomorrow);
    });
    if (mode === '止める') return;

    if (mode === '試運転') {
        sendNoticeDryRun_(targets, tomorrow);
        return;
    }
    sendNotices_(targets);
}

/**
 * 試運転：送らずに、対象の一覧と送る文面を店舗へメールする（シートには何も書かない）。
 * @param {Array<Object>} targets Booking[]
 * @param {string} tomorrow 'YYYY-MM-DD'
 */
function sendNoticeDryRun_(targets, tomorrow) {
    const lines = ['前日のお知らせの試運転です（LINEには送っていません）。', '対象日：' + tomorrow, ''];
    if (targets.length === 0) {
        lines.push('対象なし');
    } else {
        targets.forEach(function (b) {
            lines.push('受付番号：' + b.number + ' ／ 開始：' + formatHm(b.start) + ' ／ お名前：' + b.name);
            lines.push(buildNoticeMessage(b, TEL));
            lines.push('----------');
        });
    }
    mailOwner_('【試運転】前日のお知らせ（' + tomorrow + '）', lines.join('\n'));
}

/**
 * 1件ずつ LINE へ送り、結果を Q・R・S列へ書く（他の列は触らない）。
 * @param {Array<Object>} targets Booking[]
 */
function sendNotices_(targets) {
    if (targets.length === 0) return;
    const token = getProp_('LINE_CHANNEL_ACCESS_TOKEN');
    if (token === '') {
        console.error('LINE_CHANNEL_ACCESS_TOKEN が設定されていないため、前日のお知らせを送れません');
        mailOwner_(
            '【要対応】前日のお知らせを送れませんでした',
            'スクリプトのプロパティ LINE_CHANNEL_ACCESS_TOKEN が設定されていません。' + targets.length + '件が未送信です。'
        );
        return;
    }

    const sheet = getSheet_(SHEET.bookings);
    const failures = [];
    targets.forEach(function (b) {
        let result;
        let sentAt = null;
        try {
            const res = UrlFetchApp.fetch(LINE_PUSH_URL, {
                method: 'post',
                headers: { Authorization: 'Bearer ' + token },
                contentType: 'application/json',
                payload: JSON.stringify({ to: b.userId, messages: [{ type: 'text', text: buildNoticeMessage(b, TEL) }] }),
                muteHttpExceptions: true,
            });
            const code = res.getResponseCode();
            if (code >= 200 && code < 300) {
                result = NOTICE_SENT;
                sentAt = new Date();
            } else {
                result = '失敗：HTTP ' + code;
            }
        } catch (err) {
            console.error(err);
            result = '失敗：通信エラー';
        }

        if (sentAt !== null) {
            sheet.getRange(b.row, COL.notifiedAt, 1, 3).setValues([[sentAt, ymdToSheetDate_(b.date), result]]);
        } else {
            sheet.getRange(b.row, COL.result, 1, 1).setValues([[result]]);
            failures.push(b.number + ' ' + b.name + '（' + result + '）');
        }
    });

    if (failures.length > 0) {
        mailOwner_('【要確認】前日のお知らせの送信に失敗しました', failures.join('\n'));
    }
}

/**
 * 前月に送った前日のお知らせの件数を店舗へメールする。
 */
function monthlyReport() {
    const today = toYmd(new Date());
    const prev = addDaysYmd(today.slice(0, 8) + '01', -1).slice(0, 7);
    const rows = readRows_(SHEET.bookings, 2, HEADERS.length);
    let count = 0;
    rows.forEach(function (row) {
        const sentYmd = toYmd(row[COL.notifiedAt - 1]);
        if (sentYmd !== null && sentYmd.slice(0, 7) === prev && normalizeText(row[COL.result - 1]) === NOTICE_SENT) count++;
    });
    mailOwner_(
        '前日のお知らせの送信数（' + prev + '）',
        [
            prev + ' に送った点検・整備予約の前日のお知らせは ' + count + ' 件です。',
            '12ヶ月点検のお知らせは ' + countInspectionSent_(prev) + ' 件です。',
            '',
            '車検のお知らせのレポートとは別です。LINEの無料送信数は両方を合わせて見てください。',
        ].join('\n')
    );
}

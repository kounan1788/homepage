/**
 * 点検・整備予約：前日のお知らせの対象選びと文面、店舗へのメール文面
 *
 * GASのAPIは使わない純粋な関数だけを置く（テストから node:vm で読み込むため）。
 * rules.gs の formatHm・dayOfWeekYmd・STATUS を使う（同じグローバルに読み込まれる前提）。
 */

/** LINE userId の形 */
const LINE_USER_ID_PATTERN = /^U[0-9a-f]{32}$/;

/** 曜日の表示（添字 0=日曜〜6=土曜） */
const JP_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 日付を '12月10日（木）' の形にする。曜日は日付の文字列そのものから求める（JST に左右されない）。
 * @param {string} ymd 'YYYY-MM-DD'
 * @return {string}
 */
function formatJpDate(ymd) {
    const p = ymd.split('-');
    return Number(p[1]) + '月' + Number(p[2]) + '日（' + JP_WEEKDAYS[dayOfWeekYmd(ymd)] + '）';
}

/**
 * 時刻（分）を先頭のゼロなしにする。例 540 → '9:00'
 * @param {number} minutes
 * @return {string}
 */
function formatHmShort(minutes) {
    return formatHm(minutes).replace(/^0/, '');
}

/**
 * 前日のお知らせを送る対象を選ぶ（入力の順番を保つ）。
 * 予約日が tomorrow・状態が予約済・userId が LINE の形・その予約日にまだ通知していない予約。
 * @param {Array<Object>} bookings Booking[]
 * @param {string} tomorrow 'YYYY-MM-DD'
 * @return {Array<Object>} Booking[]
 */
function selectNoticeTargets(bookings, tomorrow) {
    return bookings.filter(function (b) {
        return (
            b.date === tomorrow &&
            b.status === STATUS.booked &&
            LINE_USER_ID_PATTERN.test(b.userId) &&
            b.notifiedDate !== b.date
        );
    });
}

/**
 * 前日のお知らせの文面（初版。お店の確認で変わる前提）。
 * @param {Object} b Booking
 * @param {string} tel お店の電話番号
 * @return {string}
 */
function buildNoticeMessage(b, tel) {
    return [
        '【明日のご予約のお知らせ】',
        b.name + ' 様',
        '',
        '明日 ' + formatJpDate(b.date) + formatHmShort(b.start) + '〜 にご予約をいただいています。',
        '作業：' + b.works.join('、'),
        '',
        'ご変更・キャンセルは、このトークかお電話（' + tel + '）でご連絡ください。',
        'ご来店をお待ちしております。',
        '港南自動車サービス',
    ].join('\n');
}

/**
 * 店舗へ送る新規予約のメール（件名と本文）。
 * @param {{number: string, date: string, start: number, end: number, works: string[], name: string, phone: string, carModel: string, plateLast4: string, note: string}} b
 * @return {{subject: string, body: string}}
 */
function buildOwnerBookingMail(b) {
    const note = String(b.note === null || b.note === undefined ? '' : b.note).trim();
    const subject =
        '【点検・整備の予約】' + formatJpDate(b.date) + formatHmShort(b.start) + '〜 ' + b.name + ' 様（' + b.number + '）';
    const body = [
        '点検・整備の予約が入りました。',
        '',
        '受付番号：' + b.number,
        '日時：' + formatJpDate(b.date) + formatHmShort(b.start) + '〜' + formatHmShort(b.end),
        '作業：' + b.works.join('、'),
        'お名前：' + b.name,
        'お電話番号：' + b.phone,
        '車種：' + b.carModel,
        'ナンバー下4桁：' + b.plateLast4,
        'ご連絡事項：' + (note === '' ? 'なし' : note),
        '',
        '予約一覧に記録しました。',
    ].join('\n');
    return { subject: subject, body: body };
}

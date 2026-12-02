/**
 * 点検・整備予約：受付（doPost）とシートの読み書き
 *
 * サイトから届く POST（JSON）を合言葉で確かめ、type で振り分けて JSON を返す。
 *   menu         … ホームページで選べる作業（表示順）
 *   availability … 受付期間の全日の選べる開始時刻
 *   book         … 予約を1件受け付けて予約一覧へ書き、店舗へメールする
 *
 * 設定値はスクリプトのプロパティに置く（コードには書かない）。
 *   SHARED_SECRET（必須）／OWNER_EMAIL（空なら kounan.lease@gmail.com）／NEXT_BOOKING_NUMBER（自動）
 *
 * GASのAPIは関数の中でだけ呼ぶ（読み込んだ時点では何も実行しない）。
 */

/** 店舗の電話番号 */
const TEL = '076-268-1788';

/** OWNER_EMAIL が空のときの店舗のメールアドレス */
const DEFAULT_OWNER_EMAIL = 'kounan.lease@gmail.com';

/** 書き込みの順番待ちの上限（ミリ秒） */
const LOCK_WAIT_MS = 10000;

// ---------------------------------------------------------------------------
// シートの読み取り（warnings.gs・notify.gs からも使う）
// ---------------------------------------------------------------------------

/**
 * 名前でシートを取り出す。無ければ例外（doPost では bad_request になる）。
 * @param {string} name シート名（SHEET の値）
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getSheet_(name) {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
    if (sheet === null) throw new Error('シートがありません：' + name);
    return sheet;
}

/**
 * シートの firstRow 行目から最後の行までの値（numCols 列ぶん）。行が無ければ空の配列。
 * @param {string} name シート名
 * @param {number} firstRow 読み始める行（1始まり）
 * @param {number} numCols 列の数（A列から）
 * @return {any[][]}
 */
function readRows_(name, firstRow, numCols) {
    const sheet = getSheet_(name);
    const lastRow = sheet.getLastRow();
    if (lastRow < firstRow) return [];
    return sheet.getRange(firstRow, 1, lastRow - firstRow + 1, numCols).getValues();
}

/**
 * 作業メニューを読む（見出し行を除く）。
 * @return {Array<Object>} MenuItem[]
 */
function readMenu_() {
    return parseMenu(readRows_(SHEET.menu, 2, 7));
}

/**
 * 判定に使う値をシートからまとめて読む。
 * @return {{settings: Object, menu: Array<Object>, overrides: Object, bookings: Array<Object>}} Ctx
 */
function readCtx_() {
    const menu = readMenu_();
    return {
        settings: parseSettings(readRows_(SHEET.settings, 1, 3)),
        menu: menu,
        overrides: parseOverrides(readRows_(SHEET.overrides, 2, 5)),
        bookings: parseBookings(readRows_(SHEET.bookings, 2, HEADERS.length), menu, 2),
    };
}

/**
 * スクリプトのプロパティの値（無ければ空文字）。
 * @param {string} key
 * @return {string}
 */
function getProp_(key) {
    const value = PropertiesService.getScriptProperties().getProperty(key);
    return value === null ? '' : String(value).trim();
}

/**
 * 店舗のメールアドレス（OWNER_EMAIL、空なら既定）。
 * @return {string}
 */
function getOwnerEmail_() {
    return getProp_('OWNER_EMAIL') || DEFAULT_OWNER_EMAIL;
}

// ---------------------------------------------------------------------------
// 受付番号（ロックの中で呼ぶこと。warnings.gs からも使う）
// ---------------------------------------------------------------------------

/**
 * 番号を 'M-0001' の形にする（9999を超えたら桁を増やす）。
 * @param {number} n
 * @return {string}
 */
function formatBookingNumber_(n) {
    let digits = String(n);
    while (digits.length < 4) digits = '0' + digits;
    return 'M-' + digits;
}

/**
 * 予約一覧A列にある M-#### の最大の番号（無ければ 0）。
 * @return {number}
 */
function maxBookingNumber_() {
    const rows = readRows_(SHEET.bookings, 2, 1);
    let max = 0;
    for (let i = 0; i < rows.length; i++) {
        const m = /^M-(\d+)$/.exec(normalizeText(rows[i][0]));
        if (m && Number(m[1]) > max) max = Number(m[1]);
    }
    return max;
}

/**
 * 次の受付番号を取り出し、NEXT_BOOKING_NUMBER を1つ進める。
 * プロパティが無い（または予約一覧の最大番号以下の）ときは、予約一覧の最大番号＋1 を使う。
 * 手で番号を入れた行があっても同じ番号を二重に振らないため。
 * @return {string} 例 'M-0001'
 */
function nextBookingNumber_() {
    const props = PropertiesService.getScriptProperties();
    const stored = parseInt(props.getProperty('NEXT_BOOKING_NUMBER'), 10);
    const fromSheet = maxBookingNumber_() + 1;
    const n = stored > fromSheet ? stored : fromSheet;
    props.setProperty('NEXT_BOOKING_NUMBER', String(n + 1));
    return formatBookingNumber_(n);
}

// ---------------------------------------------------------------------------
// 書き込み用の値
// ---------------------------------------------------------------------------

/**
 * お客様の入力をシートへ書く値にする。= + - @ で始まる値だけ先頭に ' を付ける（数式として実行させないため）。
 * 電話番号・ナンバーの先頭の 0 は、書く前にそのセルの表示形式を '@'（書式なしテキスト）にして守る
 * （'@' のセルへ ' 付きで書くと ' が見えてしまう）。空はそのまま。
 * @param {string} value
 * @return {string}
 */
function toTextCell_(value) {
    return /^[=+\-@]/.test(value) ? "'" + value : value;
}

/**
 * 'YYYY-MM-DD' を JST 0時の Date にする（プロジェクトのタイムゾーンは Asia/Tokyo）。
 * @param {string} ymd
 * @return {Date}
 */
function ymdToSheetDate_(ymd) {
    const p = ymd.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

/**
 * 空でない文字列か。
 * @param {*} value
 * @return {boolean}
 */
function isFilledString_(value) {
    return typeof value === 'string' && value.trim() !== '';
}

// ---------------------------------------------------------------------------
// doPost と振り分け
// ---------------------------------------------------------------------------

/**
 * サイトからの POST を受ける。常に JSON を返す（想定外の例外は bad_request）。
 * @param {Object} e GASのイベント（e.postData.contents が本文）
 * @return {GoogleAppsScript.Content.TextOutput}
 */
function doPost(e) {
    let result;
    try {
        result = handleRequest_(e);
    } catch (err) {
        console.error(err);
        result = { ok: false, code: 'bad_request' };
    }
    return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 本文を読み、合言葉を確かめて type で振り分ける。理由は返さない。
 * @param {Object} e
 * @return {Object}
 */
function handleRequest_(e) {
    const badRequest = { ok: false, code: 'bad_request' };
    if (!e || !e.postData || typeof e.postData.contents !== 'string') return badRequest;
    let body;
    try {
        body = JSON.parse(e.postData.contents);
    } catch (err) {
        return badRequest;
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return badRequest;

    const secret = getProp_('SHARED_SECRET');
    if (secret === '' || body.secret !== secret) return badRequest;

    if (body.type === 'menu') return handleMenu_();
    if (body.type === 'availability') return handleAvailability_(body);
    if (body.type === 'book') return handleBook_(body);
    return badRequest;
}

/**
 * menu：ホームページで選べる作業（所要時間のあるもの）を表示順で返す。
 * @return {Object}
 */
function handleMenu_() {
    const items = readMenu_()
        .map(function (item, index) {
            return { item: item, index: index };
        })
        .filter(function (x) {
            return x.item.web && x.item.minutes !== null;
        });
    // 表示順が同じなら、シートの上の行を先にする
    items.sort(function (a, b) {
        return a.item.order - b.item.order || a.index - b.index;
    });
    return {
        ok: true,
        menu: items.map(function (x) {
            return { name: x.item.name, minutes: x.item.minutes };
        }),
    };
}

/**
 * availability：受付期間の全日の選べる開始時刻を返す。
 * @param {Object} body
 * @return {Object}
 */
function handleAvailability_(body) {
    if (!Array.isArray(body.works) || body.works.length === 0) return { ok: false, code: 'bad_request' };
    const ctx = readCtx_();
    const works = validateRequestedWorks(body.works, ctx.menu);
    if (works === null) return { ok: false, code: 'invalid_work' };
    return { ok: true, days: computeAvailability(works, ctx, new Date()) };
}

/**
 * book：ロックの中で判定し、受付番号を振って予約一覧へ1行書く。ロック解除後に店舗へメールする。
 * @param {Object} body
 * @return {Object}
 */
function handleBook_(body) {
    const required = [body.displayName, body.phone, body.carModel, body.plateLast4];
    if (typeof body.userId !== 'string' || !LINE_USER_ID_PATTERN.test(body.userId) || !required.every(isFilledString_)) {
        return { ok: false, code: 'bad_request' };
    }
    const input = {
        userId: body.userId,
        name: body.displayName.trim(),
        phone: body.phone.trim(),
        carModel: body.carModel.trim(),
        plateLast4: body.plateLast4.trim(),
        note: typeof body.note === 'string' ? body.note.trim() : '',
    };

    let mail = null;
    let result;
    const lock = LockService.getScriptLock();
    lock.waitLock(LOCK_WAIT_MS);
    try {
        const now = new Date();
        const ctx = readCtx_();
        const decision = decideBooking(body, ctx, now);
        if (!decision.ok) return { ok: false, code: decision.code };

        const works = validateRequestedWorks(body.works, ctx.menu);
        const ymd = toYmd(body.date);
        const number = nextBookingNumber_();
        writeBookingRow_({
            number: number,
            receivedAt: now,
            type: findMenuItem(works[0], ctx.menu).type,
            date: ymd,
            start: decision.start,
            end: decision.end,
            works: works,
            minutes: decision.minutes,
            input: input,
        });
        SpreadsheetApp.flush();

        mail = buildOwnerBookingMail({
            number: number,
            date: ymd,
            start: decision.start,
            end: decision.end,
            works: works,
            name: input.name,
            phone: input.phone,
            carModel: input.carModel,
            plateLast4: input.plateLast4,
            note: input.note,
        });
        result = { ok: true, bookingNumber: number, end: formatHm(decision.end) };
    } finally {
        lock.releaseLock();
    }

    // メールが送れなくても予約は成功として返す（ログだけ残す）
    try {
        MailApp.sendEmail(getOwnerEmail_(), mail.subject, mail.body);
    } catch (err) {
        console.error('店舗へのメールに失敗しました', err);
    }
    return result;
}

/**
 * 予約一覧の最後に1行書く。開始・終了は日の割合の数値で書き、'H:mm' で表示する。
 * @param {{number: string, receivedAt: Date, type: string, date: string, start: number, end: number, works: string[], minutes: number, input: Object}} b
 */
function writeBookingRow_(b) {
    const values = [];
    for (let i = 0; i < HEADERS.length; i++) values.push('');
    values[COL.number - 1] = b.number;
    values[COL.receivedAt - 1] = b.receivedAt;
    values[COL.route - 1] = ROUTE.line;
    values[COL.type - 1] = b.type;
    values[COL.date - 1] = ymdToSheetDate_(b.date);
    values[COL.start - 1] = b.start / 1440;
    values[COL.end - 1] = b.end / 1440;
    values[COL.works - 1] = b.works.join(', ');
    values[COL.minutes - 1] = b.minutes;
    values[COL.name - 1] = toTextCell_(b.input.name);
    values[COL.phone - 1] = toTextCell_(b.input.phone);
    values[COL.carModel - 1] = toTextCell_(b.input.carModel);
    values[COL.plateLast4 - 1] = toTextCell_(b.input.plateLast4);
    values[COL.note - 1] = toTextCell_(b.input.note);
    values[COL.status - 1] = STATUS.booked;
    values[COL.userId - 1] = b.input.userId;

    const sheet = getSheet_(SHEET.bookings);
    const row = sheet.getLastRow() + 1;
    // 電話番号・ナンバーは先頭の 0 を守るため、値を書く前に書式なしテキストにする（シートの準備を済ませていなくても守れる）
    sheet.getRange(row, COL.phone, 1, 1).setNumberFormat('@');
    sheet.getRange(row, COL.plateLast4, 1, 1).setNumberFormat('@');
    sheet.getRange(row, 1, 1, values.length).setValues([values]);
    sheet.getRange(row, COL.start, 1, 2).setNumberFormat('H:mm');
}

/**
 * 点検・整備予約：警告の書き直し（インストール型の編集トリガー）
 *
 * handleEdit(e) は installTriggers() で「編集時」に登録する（シンプルトリガーではなく
 * インストール型。メールやプロパティを使うため）。
 *   予約一覧   … 手入力の行に番号などを補い、その日の全予約の警告（T列）を書き直す
 *   日別の設定 … その日の予約の警告を書き直す
 *   設定・作業メニュー … 今日以降の全予約の警告を書き直す（refreshAllWarnings）
 *
 * 書くのは T列だけ（スタッフが書いた他の列を上書きしない）。
 * main.gs の readCtx_・getSheet_・nextBookingNumber_ などを使う（同じグローバルに読み込まれる前提）。
 */

// ---------------------------------------------------------------------------
// ロック
// ---------------------------------------------------------------------------

/**
 * スクリプトロックを取って fn を実行し、必ず解除する。
 * @param {function(): void} fn
 */
function withScriptLock_(fn) {
    const lock = LockService.getScriptLock();
    lock.waitLock(LOCK_WAIT_MS);
    try {
        fn();
    } finally {
        lock.releaseLock();
    }
}

// ---------------------------------------------------------------------------
// 警告の書き込み
// ---------------------------------------------------------------------------

/**
 * 指定した日付の予約の警告（T列）を書き直す。ロックは呼び出し側で取っておくこと。
 * 連続する行はまとめて1回の setValues で書く。
 * @param {Array<string>} dates 'YYYY-MM-DD' の配列
 */
function rewriteWarningsForDates_(dates) {
    if (dates.length === 0) return;
    const ctx = readCtx_();
    const targets = ctx.bookings.filter(function (b) {
        return dates.indexOf(b.date) >= 0;
    });
    writeWarnings_(targets, ctx);
}

/**
 * 今日（JST）以降の全予約の警告を書き直す。ロックは呼び出し側で取っておくこと。
 */
function rewriteAllWarnings_() {
    const ctx = readCtx_();
    const today = toYmd(new Date());
    const targets = ctx.bookings.filter(function (b) {
        return b.date >= today;
    });
    writeWarnings_(targets, ctx);
}

/**
 * 予約ごとの警告文を T列へ書く。
 * @param {Array<Object>} targets Booking[]
 * @param {Object} ctx readCtx_() の値
 */
function writeWarnings_(targets, ctx) {
    const sorted = targets.slice().sort(function (a, b) {
        return a.row - b.row;
    });
    const sheet = getSheet_(SHEET.bookings);
    let i = 0;
    while (i < sorted.length) {
        // 行が連続している範囲を1ブロックにする
        const values = [];
        let j = i;
        while (j < sorted.length && sorted[j].row === sorted[i].row + (j - i)) {
            values.push([checkWarnings(sorted[j], ctx).join('、')]);
            j++;
        }
        sheet.getRange(sorted[i].row, COL.warning, values.length, 1).setValues(values);
        i = j;
    }
}

/**
 * メニュー「警告を更新」・設定の編集から呼ぶ。今日以降の全予約の警告を書き直す。
 */
function refreshAllWarnings() {
    withScriptLock_(rewriteAllWarnings_);
}

// ---------------------------------------------------------------------------
// 予約一覧の手入力の補完
// ---------------------------------------------------------------------------

/**
 * 空でないセルか。
 * @param {*} value
 * @return {boolean}
 */
function hasValue_(value) {
    return value !== '' && value !== null && value !== undefined;
}

/**
 * 予約一覧の編集された行を補う（受付番号・受付日時・経路・種別・状態、終了時刻・所要時間）。
 * 書くのは変えるセルだけ。ロックの中で呼ぶこと（受付番号を振るため）。
 * @param {number} firstRow 編集された最初の行（2以上）
 * @param {number} lastRow 編集された最後の行
 * @param {Object} ctx readCtx_() の値（menu・settings を使う）
 * @return {Array<string>} 編集された行の予約日（'YYYY-MM-DD'。読めない行は含まない）
 */
function completeBookingRows_(firstRow, lastRow, ctx) {
    const sheet = getSheet_(SHEET.bookings);
    const now = new Date();
    const rows = sheet.getRange(firstRow, 1, lastRow - firstRow + 1, HEADERS.length).getValues();
    const dates = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const r = firstRow + i;
        // 予約日もお名前も空の行は何も書かない（列ごと消したときに、空の行へ大量に書き込まないため）
        if (!hasValue_(row[COL.date - 1]) && !hasValue_(row[COL.name - 1])) continue;
        const set =function (col, value) {
            sheet.getRange(r, col, 1, 1).setValues([[value]]);
        };

        // 新しい行（予約日とお名前があって、受付番号が空）に番号などを補う
        const ymd = toYmd(row[COL.date - 1]);
        if (ymd !== null && hasValue_(row[COL.name - 1]) && !hasValue_(row[COL.number - 1])) {
            set(COL.number, nextBookingNumber_());
            if (!hasValue_(row[COL.receivedAt - 1])) set(COL.receivedAt, now);
            if (!hasValue_(row[COL.route - 1])) set(COL.route, ROUTE.phone);
            if (!hasValue_(row[COL.type - 1])) {
                const first = findMenuItem(parseWorks(row[COL.works - 1])[0] || '', ctx.menu);
                set(COL.type, first !== null && first.type !== '' ? first.type : DEFAULT_TYPE);
            }
            if (!hasValue_(row[COL.status - 1])) set(COL.status, STATUS.booked);
        }
        if (ymd !== null) dates.push(ymd);

        // 終了時刻と所要時間（作業が読めなければ空にする）
        const start = parseHm(row[COL.start - 1]);
        const minutes = bookingMinutes(parseWorks(row[COL.works - 1]), ctx.menu);
        if (start !== null && minutes !== null) {
            const slot = ctx.settings.slotMinutes;
            set(COL.end, (start + Math.ceil(minutes / slot) * slot) / 1440);
            sheet.getRange(r, COL.end, 1, 1).setNumberFormat('H:mm');
            set(COL.minutes, minutes);
        } else {
            set(COL.end, '');
            set(COL.minutes, '');
        }
    }
    return dates;
}

// ---------------------------------------------------------------------------
// 編集トリガー
// ---------------------------------------------------------------------------

/**
 * 編集前の値が日付なら 'YYYY-MM-DD'、そうでなければ null。
 * @param {Object} e 編集イベント
 * @return {string|null}
 */
function oldDateOf_(e) {
    return e.oldValue === undefined ? null : toYmd(e.oldValue);
}

/**
 * 日付の配列へ、重複なく日付を足す（null は足さない）。
 * @param {Array<string>} dates
 * @param {string|null} ymd
 */
function pushDate_(dates, ymd) {
    if (ymd !== null && dates.indexOf(ymd) < 0) dates.push(ymd);
}

/**
 * インストール型の編集トリガー。予約一覧・日別の設定・設定・作業メニューの編集で警告を書き直す。
 * @param {Object} e 編集イベント（e.range・e.oldValue）
 */
function handleEdit(e) {
    if (!e || !e.range) return;
    const sheetName = e.range.getSheet().getName();
    // 読み込み順に左右されないよう、他ファイルの定数は関数の中で使う
    if ([SHEET.bookings, SHEET.overrides, SHEET.settings, SHEET.menu].indexOf(sheetName) < 0) return;
    // 1行目（見出し）だけの編集は無視する
    const lastRow = e.range.getRow() + e.range.getNumRows() - 1;
    if (lastRow < 2) return;
    const firstRow = Math.max(e.range.getRow(), 2);
    const singleCell = e.range.getNumRows() === 1 && e.range.getNumColumns() === 1;

    withScriptLock_(function () {
        if (sheetName === SHEET.settings || sheetName === SHEET.menu) {
            rewriteAllWarnings_();
            return;
        }
        const dates = [];
        if (sheetName === SHEET.bookings) {
            const ctx = readCtx_();
            completeBookingRows_(firstRow, lastRow, ctx).forEach(function (ymd) {
                pushDate_(dates, ymd);
            });
            if (singleCell && e.range.getColumn() === COL.date) pushDate_(dates, oldDateOf_(e));
        } else {
            // 日別の設定：編集された行の日付（A列）
            const rows = getSheet_(SHEET.overrides).getRange(firstRow, 1, lastRow - firstRow + 1, 1).getValues();
            rows.forEach(function (row) {
                pushDate_(dates, toYmd(row[0]));
            });
            if (singleCell && e.range.getColumn() === 1) pushDate_(dates, oldDateOf_(e));
        }
        rewriteWarningsForDates_(dates);
    });
}

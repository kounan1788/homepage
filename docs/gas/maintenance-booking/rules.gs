/**
 * 点検・整備予約：ルール（定数・読み取り値の正規化・空き枠の計算・判定）
 *
 * GASのAPIは使わない純粋な関数だけを置く（テストから node:vm で読み込むため）。
 * 日付・時刻は常に日本時間（JST、UTC+9固定）で扱う。
 *
 * 型の説明
 *   Range      = { start: number, end: number }  0時からの分
 *   Settings   = DEFAULT_SETTINGS と同じ形
 *   MenuItem   = { name, type, minutes, dailyLimit, web, order }
 *   Booking    = { row, number, date, start, end, works, status, userId, name, notifiedDate }
 */

// ---------------------------------------------------------------------------
// 定数
// ---------------------------------------------------------------------------

/** シート名 */
const SHEET = {
    bookings: '予約一覧',
    calendar: 'カレンダー',
    search: '検索',
    settings: '設定',
    menu: '作業メニュー',
    overrides: '日別の設定',
};

/** 予約一覧の列番号（1始まり） */
const COL = {
    number: 1,
    receivedAt: 2,
    route: 3,
    type: 4,
    date: 5,
    start: 6,
    end: 7,
    works: 8,
    minutes: 9,
    name: 10,
    phone: 11,
    carModel: 12,
    plateLast4: 13,
    note: 14,
    status: 15,
    userId: 16,
    notifiedAt: 17,
    notifiedDate: 18,
    result: 19,
    warning: 20,
    memo: 21,
};

/** 予約一覧の見出し（COL と同じ順） */
const HEADERS = [
    '受付番号',
    '受付日時',
    '受付経路',
    '予約種別',
    '予約日',
    '開始時刻',
    '終了時刻',
    '作業内容',
    '所要時間（分）',
    'お名前',
    'お電話番号',
    '車種',
    'ナンバー下4桁',
    'ご連絡事項',
    '状態',
    'LINE userId',
    '前日通知日時',
    '通知した予約日',
    '送信結果',
    '警告',
    '備考',
];

/** 状態の値 */
const STATUS = { booked: '予約済', visited: '来店済', cancelled: 'キャンセル' };

/** 受付経路の値 */
const ROUTE = { line: 'LINE', phone: '電話' };

/** 予約種別が空のときの値 */
const DEFAULT_TYPE = '点検・整備';

/** 前日のお知らせの選択肢（先頭が不正値のときの既定） */
const NOTICE_MODES = ['試運転', '送信する', '止める'];

/** 設定シートの初期値。hours の添字は 0=日曜〜6=土曜（null は受付なし） */
const DEFAULT_SETTINGS = {
    slotMinutes: 30,
    capacity: 1,
    windowDays: 60,
    cutoffMinutes: 1020,
    perUserLimit: 3,
    noticeMode: '試運転',
    dailyBlocked: [],
    hours: [
        null,
        { start: 540, end: 1080 },
        { start: 540, end: 1080 },
        { start: 540, end: 1080 },
        { start: 540, end: 1080 },
        { start: 540, end: 1080 },
        { start: 540, end: 1020 },
    ],
};

/** 設定シートA列の見出し（数値などの項目） */
const SETTING_LABELS = {
    slotMinutes: '枠の長さ（分）',
    capacity: '同じ時間に受けられる台数',
    windowDays: '予約できる期間（日）',
    cutoffMinutes: '締切（前日の時刻）',
    perUserLimit: '1人が持てる先の予約の数',
    noticeMode: '前日のお知らせ',
    dailyBlocked: '受け付けない時間帯（毎日）',
};

/** 設定シートA列の曜日の見出し（添字 0=日曜〜6=土曜） */
const WEEKDAY_LABELS = ['日曜', '月曜', '火曜', '水曜', '木曜', '金曜', '土曜'];

/** 「○」とみなす値 */
const WEB_TRUE_VALUES = ['○', '〇', '◯', 'o', 'O'];

// ---------------------------------------------------------------------------
// 時刻・日付
// ---------------------------------------------------------------------------

/**
 * 全角を半角にし、前後の空白を落とした文字列にする。
 * @param {*} value 任意の値
 * @return {string}
 */
function normalizeText(value) {
    if (value === null || value === undefined) return '';
    return String(value).normalize('NFKC').trim();
}

/**
 * Date かどうか（別のコンテキストで作られた Date も判定できるよう instanceof を使わない）。
 * @param {*} value
 * @return {boolean}
 */
function isDate(value) {
    return Object.prototype.toString.call(value) === '[object Date]';
}

/**
 * Date を JST にずらした Date にする（取り出しは getUTC* で行う）。
 * @param {Date} date
 * @return {Date}
 */
function shiftToJst(date) {
    return new Date(date.getTime() + 9 * 3600 * 1000);
}

/**
 * 時刻を「0時からの分」にする。
 * '9:00'・'09:30'・全角・Date（JSTの時分）を受ける。0〜1440以外・読めない値は null。
 * @param {*} value
 * @return {number|null}
 */
function parseHm(value) {
    if (isDate(value)) {
        if (isNaN(value.getTime())) return null;
        const jst = shiftToJst(value);
        return jst.getUTCHours() * 60 + jst.getUTCMinutes();
    }
    const m = /^(\d{1,2}):(\d{2})$/.exec(normalizeText(value));
    if (!m) return null;
    const hours = Number(m[1]);
    const mins = Number(m[2]);
    if (mins > 59) return null;
    const total = hours * 60 + mins;
    return total > 1440 ? null : total;
}

/**
 * 分を 'HH:MM' にする。
 * @param {number} minutes
 * @return {string}
 */
function formatHm(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

/**
 * 日付を 'YYYY-MM-DD' にする。Date（JSTの年月日）・'2026-12-10'・'2026/12/10' を受ける。
 * 読めない値・存在しない日付は null。
 * @param {*} value
 * @return {string|null}
 */
function toYmd(value) {
    let y;
    let mo;
    let d;
    if (isDate(value)) {
        if (isNaN(value.getTime())) return null;
        const jst = shiftToJst(value);
        y =jst.getUTCFullYear();
        mo = jst.getUTCMonth() + 1;
        d = jst.getUTCDate();
    } else {
        const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(normalizeText(value));
        if (!m) return null;
        y = Number(m[1]);
        mo = Number(m[2]);
        d = Number(m[3]);
        const check = new Date(Date.UTC(y, mo - 1, d));
        if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    }
    return String(y) + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}

/**
 * 'YYYY-MM-DD' の日付を UTC 0時の Date にする（日付計算用）。
 * @param {string} ymd
 * @return {Date}
 */
function ymdToUtcDate(ymd) {
    const p = ymd.split('-');
    return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
}

/**
 * 日付に日数を足す（負の数も可）。
 * @param {string} ymd 'YYYY-MM-DD'
 * @param {number} days
 * @return {string}
 */
function addDaysYmd(ymd, days) {
    const date = ymdToUtcDate(ymd);
    date.setUTCDate(date.getUTCDate() + days);
    const mo = date.getUTCMonth() + 1;
    const d = date.getUTCDate();
    return date.getUTCFullYear() + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}

/**
 * 曜日を返す（0=日曜〜6=土曜）。
 * @param {string} ymd 'YYYY-MM-DD'
 * @return {number}
 */
function dayOfWeekYmd(ymd) {
    return ymdToUtcDate(ymd).getUTCDay();
}

// ---------------------------------------------------------------------------
// 設定シートなどの読み取り
// ---------------------------------------------------------------------------

/**
 * 時間帯の文字列を読む。区切りは , 、 ; 改行、範囲は - ~ 〜 ～ –。
 * 読めない部分と start >= end は捨てる。
 * @param {*} text 例 '12:00-13:00, 15:00-15:30'
 * @return {Array<{start: number, end: number}>}
 */
function parseRanges(text) {
    const ranges = [];
    const parts = normalizeText(text).split(/[,、;\n\r]+/);
    for (let i = 0; i < parts.length; i++) {
        const pair = parts[i].split(/[-~〜～–]/);
        if (pair.length !== 2) continue;
        const start = parseHm(pair[0]);
        const end = parseHm(pair[1]);
        if (start === null || end === null || start >= end) continue;
        ranges.push({ start: start, end: end });
    }
    return ranges;
}

/**
 * 正の整数を読む。読めなければ fallback。
 * @param {*} value
 * @param {number|null} fallback
 * @return {number|null}
 */
function parsePositiveInt(value, fallback) {
    const text = normalizeText(value);
    if (text === '') return fallback;
    const n = Number(text);
    return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * 設定シート（A:C）の値を Settings にする。行の順番が変わっても A列の見出しで探す。
 * 行がない項目は既定値、曜日の行は開始・終了とも読めて開始＜終了のときだけ有効（それ以外は受付なし）。
 * @param {any[][]} rows
 * @return {Object} Settings
 */
function parseSettings(rows) {
    const settings = {
        slotMinutes: DEFAULT_SETTINGS.slotMinutes,
        capacity: DEFAULT_SETTINGS.capacity,
        windowDays: DEFAULT_SETTINGS.windowDays,
        cutoffMinutes: DEFAULT_SETTINGS.cutoffMinutes,
        perUserLimit: DEFAULT_SETTINGS.perUserLimit,
        noticeMode: DEFAULT_SETTINGS.noticeMode,
        dailyBlocked: DEFAULT_SETTINGS.dailyBlocked.slice(),
        hours: DEFAULT_SETTINGS.hours.map(function (h) {
            return h === null ? null : { start: h.start, end: h.end };
        }),
    };
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const label = normalizeText(row[0]);
        const b = row[1];
        const c = row[2];
        if (label === normalizeText(SETTING_LABELS.slotMinutes)) {
            settings.slotMinutes = parsePositiveInt(b, DEFAULT_SETTINGS.slotMinutes);
        } else if (label === normalizeText(SETTING_LABELS.capacity)) {
            settings.capacity = parsePositiveInt(b, DEFAULT_SETTINGS.capacity);
        } else if (label === normalizeText(SETTING_LABELS.windowDays)) {
            settings.windowDays = parsePositiveInt(b, DEFAULT_SETTINGS.windowDays);
        } else if (label === normalizeText(SETTING_LABELS.cutoffMinutes)) {
            const cutoff = parseHm(b);
            settings.cutoffMinutes = cutoff === null ? DEFAULT_SETTINGS.cutoffMinutes : cutoff;
        } else if (label === normalizeText(SETTING_LABELS.perUserLimit)) {
            settings.perUserLimit = parsePositiveInt(b, DEFAULT_SETTINGS.perUserLimit);
        } else if (label === normalizeText(SETTING_LABELS.noticeMode)) {
            const mode = normalizeText(b);
            settings.noticeMode = NOTICE_MODES.indexOf(mode) >= 0 ? mode : DEFAULT_SETTINGS.noticeMode;
        } else if (label === normalizeText(SETTING_LABELS.dailyBlocked)) {
            settings.dailyBlocked = parseRanges(b);
        } else {
            const dow = WEEKDAY_LABELS.indexOf(label);
            if (dow >= 0) {
                const start = parseHm(b);
                const end = parseHm(c);
                settings.hours[dow] =
                    start !== null && end !== null && start < end ? { start: start, end: end } : null;
            }
        }
    }
    return settings;
}

/**
 * 作業メニュー（見出し行を除いた値）を読む。作業名が空の行は捨てる。
 * @param {any[][]} rows A 作業名／B 予約種別／C 所要時間／D 1日の上限／E ホームページで選べる／F 表示順
 * @return {Array<Object>} MenuItem[]
 */
function parseMenu(rows) {
    const menu = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const name = normalizeText(row[0]);
        if (name === '') continue;
        const web = row[4] === true || WEB_TRUE_VALUES.indexOf(normalizeText(row[4])) >= 0;
        menu.push({
            name: name,
            type: normalizeText(row[1]) || DEFAULT_TYPE,
            minutes: parsePositiveInt(row[2], null),
            dailyLimit: parsePositiveInt(row[3], null),
            web: web,
            order: parsePositiveInt(row[5], i + 1),
        });
    }
    return menu;
}

/**
 * 日別の設定を日付ごとにまとめる。同じ日付が複数あれば、受付停止はどれかが真なら真、時間帯は合わせる。
 * @param {any[][]} rows A 日付／B 受付停止／C 停止する時間帯
 * @return {Object<string, {stopped: boolean, blocked: Array<{start: number, end: number}>}>}
 */
function parseOverrides(rows) {
    const result = {};
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const ymd = toYmd(row[0]);
        if (ymd === null) continue;
        if (!result[ymd]) result[ymd] = { stopped: false, blocked: [] };
        const stopped = row[1] === true || normalizeText(row[1]).toUpperCase() === 'TRUE';
        result[ymd].stopped = result[ymd].stopped || stopped;
        result[ymd].blocked = result[ymd].blocked.concat(parseRanges(row[2]));
    }
    return result;
}

// ---------------------------------------------------------------------------
// 予約一覧の読み取り
// ---------------------------------------------------------------------------

/**
 * 作業内容の文字列を配列にする。, 、 で区切り、前後の空白を落とし、空と重複を捨てる。
 * @param {*} value 例 'オイル交換, タイヤ交換'
 * @return {string[]}
 */
function parseWorks(value) {
    const works = [];
    const parts = normalizeText(value).split(/[,、]/);
    for (let i = 0; i < parts.length; i++) {
        const name = parts[i].trim();
        if (name !== '' && works.indexOf(name) < 0) works.push(name);
    }
    return works;
}

/**
 * 作業の所要時間の合計（分）。作業が空、メニューにない作業、所要時間のない作業があれば null。
 * @param {string[]} works
 * @param {Array<Object>} menu MenuItem[]
 * @return {number|null}
 */
function bookingMinutes(works, menu) {
    if (works.length === 0) return null;
    let total = 0;
    for (let i = 0; i < works.length; i++) {
        let item = null;
        for (let j = 0; j < menu.length; j++) {
            if (menu[j].name === normalizeText(works[i])) {
                item = menu[j];
                break;
            }
        }
        if (item === null || item.minutes === null) return null;
        total += item.minutes;
    }
    return total;
}

/**
 * 予約一覧の値を Booking の配列にする。
 * 予約日か開始時刻が読めない行は捨てる。終了時刻が読めなければ 開始＋作業の合計 で補い、
 * それも求められなければ end: null のまま残す。状態が空なら「予約済」とみなす。
 * @param {any[][]} rows 見出し行を除いた値
 * @param {Array<Object>} menu MenuItem[]
 * @param {number} firstRow rows[0] のシート上の行番号
 * @return {Array<Object>} Booking[]
 */
function parseBookings(rows, menu, firstRow) {
    const bookings = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const date = toYmd(row[COL.date - 1]);
        const start = parseHm(row[COL.start - 1]);
        if (date === null || start === null) continue;
        const works = parseWorks(row[COL.works - 1]);
        let end = parseHm(row[COL.end - 1]);
        if (end === null) {
            const minutes = bookingMinutes(works, menu);
            end = minutes === null ? null : start + minutes;
        }
        bookings.push({
            row: firstRow + i,
            number: normalizeText(row[COL.number - 1]),
            date: date,
            start: start,
            end: end,
            works: works,
            status: normalizeText(row[COL.status - 1]) || STATUS.booked,
            userId: normalizeText(row[COL.userId - 1]),
            name: normalizeText(row[COL.name - 1]),
            notifiedDate: toYmd(row[COL.notifiedDate - 1]),
        });
    }
    return bookings;
}

// ---------------------------------------------------------------------------
// 空き枠の計算
// ---------------------------------------------------------------------------

/**
 * 2つの範囲が重なるか（接するだけは重ならない）。
 * @param {number} aStart
 * @param {number} aEnd
 * @param {number} bStart
 * @param {number} bEnd
 * @return {boolean}
 */
function rangesOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
}

/**
 * 名前でメニューの項目を探す（全角半角は正規化して比べる）。
 * @param {string} name
 * @param {Array<Object>} menu MenuItem[]
 * @return {Object|null}
 */
function findMenuItem(name, menu) {
    const target = normalizeText(name);
    for (let i = 0; i < menu.length; i++) {
        if (menu[i].name === target) return menu[i];
    }
    return null;
}

/**
 * 予約が占める範囲。終了が null か 終了 <= 開始 のときは [開始, 開始+枠の長さ)。
 * @param {Object} booking Booking
 * @param {number} slotMinutes
 * @return {{start: number, end: number}}
 */
function occupiedRange(booking, slotMinutes) {
    const end = booking.end === null || booking.end <= booking.start ? booking.start + slotMinutes : booking.end;
    return { start: booking.start, end: end };
}

/**
 * その日の有効な予約（キャンセル以外）。
 * @param {Array<Object>} bookings Booking[]
 * @param {string} ymd
 * @return {Array<Object>}
 */
function activeBookingsOn(bookings, ymd) {
    return bookings.filter(function (b) {
        return b.date === ymd && b.status !== STATUS.cancelled;
    });
}

/**
 * [start, end) を枠ごとに区切り、有効な予約が capacity 件以上ある枠が1つでもあれば true。
 * @param {Array<Object>} dayBookings その日の有効な予約
 * @param {number} start
 * @param {number} end
 * @param {Object} settings Settings
 * @return {boolean}
 */
function isOverCapacity(dayBookings, start, end, settings) {
    const slot = settings.slotMinutes;
    for (let t = start; t < end; t += slot) {
        let count = 0;
        for (let i = 0; i < dayBookings.length; i++) {
            const r = occupiedRange(dayBookings[i], slot);
            if (rangesOverlap(t, t + slot, r.start, r.end)) count++;
        }
        if (count >= settings.capacity) return true;
    }
    return false;
}

/**
 * 予約を受け付ける期間（JSTの日付）。
 * 今日を JST で求め、締切時刻を過ぎていれば first は明後日、そうでなければ明日。
 * @param {Date} now
 * @param {Object} settings Settings
 * @return {{first: string, last: string}}
 */
function bookableWindow(now, settings) {
    const today = toYmd(now);
    const nowMinutes = parseHm(now);
    const first = addDaysYmd(today, nowMinutes >= settings.cutoffMinutes ? 2 : 1);
    return { first: first, last: addDaysYmd(today, settings.windowDays) };
}

/**
 * その日に選べる開始時刻（0時からの分、昇順）。
 * @param {string} ymd 'YYYY-MM-DD'
 * @param {string[]} works 選んだ作業名
 * @param {{settings: Object, menu: Array<Object>, overrides: Object, bookings: Array<Object>}} ctx
 * @return {number[]}
 */
function computeDayStarts(ymd, works, ctx) {
    const settings = ctx.settings;
    const total = bookingMinutes(works, ctx.menu);
    if (total === null) return [];
    const items = works.map(function (w) {
        return findMenuItem(w, ctx.menu);
    });
    if (items.some(function (item) { return !item.web; })) return [];

    const slot = settings.slotMinutes;
    const need = Math.ceil(total / slot) * slot;

    const hours = settings.hours[dayOfWeekYmd(ymd)];
    const override = ctx.overrides[ymd] || { stopped: false, blocked: [] };
    if (hours === null || override.stopped) return [];

    const dayBookings = activeBookingsOn(ctx.bookings, ymd);
    for (let i = 0; i < items.length; i++) {
        if (items[i].dailyLimit === null) continue;
        const used = dayBookings.filter(function (b) {
            return b.works.some(function (w) { return normalizeText(w) === items[i].name; });
        }).length;
        if (used >= items[i].dailyLimit) return [];
    }

    const blocked = settings.dailyBlocked.concat(override.blocked);
    const starts = [];
    for (let t = hours.start; t + need <= hours.end; t += slot) {
        const hitBlocked = blocked.some(function (r) {
            return rangesOverlap(t, t + need, r.start, r.end);
        });
        if (hitBlocked) continue;
        if (isOverCapacity(dayBookings, t, t + need, settings)) continue;
        starts.push(t);
    }
    return starts;
}

/**
 * 受付期間の全日について、選べる開始時刻を返す（空きなしの日は starts: []）。
 * @param {string[]} works
 * @param {Object} ctx
 * @param {Date} now
 * @return {Array<{date: string, starts: string[]}>}
 */
function computeAvailability(works, ctx, now) {
    const win = bookableWindow(now, ctx.settings);
    const days = [];
    for (let ymd = win.first; ymd <= win.last; ymd = addDaysYmd(ymd, 1)) {
        days.push({ date: ymd, starts: computeDayStarts(ymd, works, ctx).map(formatHm) });
    }
    return days;
}

// ---------------------------------------------------------------------------
// 申込の判定と警告
// ---------------------------------------------------------------------------

/**
 * 申込の作業名を検証する。配列でない・文字列でない・空・重複（正規化後）・メニューにない・
 * ホームページで選べない・所要時間がない場合は null。
 * @param {*} works
 * @param {Array<Object>} menu MenuItem[]
 * @return {string[]|null} 正規化した作業名
 */
function validateRequestedWorks(works, menu) {
    if (!Array.isArray(works) || works.length === 0) return null;
    const names = [];
    for (let i = 0; i < works.length; i++) {
        if (typeof works[i] !== 'string') return null;
        const name = normalizeText(works[i]);
        if (name === '' || names.indexOf(name) >= 0) return null;
        const item = findMenuItem(name, menu);
        if (item === null || !item.web || item.minutes === null) return null;
        names.push(name);
    }
    return names;
}

/**
 * 申込を判定する。どんな入力でも例外を出さない。
 * 判定の順：作業 → 予約日（期間） → 1人の上限 → 開始時刻（空き）。
 * @param {{userId: *, works: *, date: *, start: *}} req サイトから届いた値（信用しない）
 * @param {{settings: Object, menu: Array<Object>, overrides: Object, bookings: Array<Object>}} ctx
 * @param {Date} now
 * @return {{ok: true, start: number, end: number, minutes: number}|{ok: false, code: string}}
 */
function decideBooking(req, ctx, now) {
    const fail = function (code) {
        return { ok: false, code: code };
    };
    if (req === null || typeof req !== 'object') return fail('invalid_work');

    const works = validateRequestedWorks(req.works, ctx.menu);
    if (works === null) return fail('invalid_work');

    const ymd = typeof req.date === 'string' ? toYmd(req.date) : null;
    const win = bookableWindow(now, ctx.settings);
    if (ymd === null || ymd < win.first || ymd > win.last) return fail('outside_window');

    if (typeof req.userId === 'string' && normalizeText(req.userId) !== '') {
        const userId = normalizeText(req.userId);
        const today = toYmd(now);
        const count = ctx.bookings.filter(function (b) {
            return (
                b.userId === userId &&
                b.status !== STATUS.cancelled &&
                b.status !== STATUS.visited &&
                b.date >= today
            );
        }).length;
        if (count >= ctx.settings.perUserLimit) return fail('user_limit');
    }

    const start = typeof req.start === 'string' ? parseHm(req.start) : null;
    if (start === null || computeDayStarts(ymd, works, ctx).indexOf(start) < 0) return fail('slot_unavailable');

    const minutes = bookingMinutes(works, ctx.menu);
    const slot = ctx.settings.slotMinutes;
    return { ok: true, start: start, end: start + Math.ceil(minutes / slot) * slot, minutes: minutes };
}

/**
 * 予約1件の警告文を返す（キャンセルは空）。ctx.bookings に target 自身が含まれていてよい（row で見分ける）。
 * 順：メニューにない作業／受付時間外／受付停止／停止時間帯／時間の重なり／1日の上限。
 * @param {Object} target Booking
 * @param {{settings: Object, menu: Array<Object>, overrides: Object, bookings: Array<Object>}} ctx
 * @return {string[]}
 */
function checkWarnings(target, ctx) {
    const warnings = [];
    if (target.status === STATUS.cancelled) return warnings;
    const settings = ctx.settings;
    const range = occupiedRange(target, settings.slotMinutes);

    // メニューにない作業（同じ名前は1回だけ）
    const unknown = [];
    for (let i = 0; i < target.works.length; i++) {
        const name = normalizeText(target.works[i]);
        if (findMenuItem(name, ctx.menu) === null && unknown.indexOf(name) < 0) unknown.push(name);
    }
    if (unknown.length > 0) warnings.push('作業メニューにない作業です（' + unknown.join('、') + '）');

    // 受付時間外（終了が分からないときは開始だけを調べる）
    const hours = settings.hours[dayOfWeekYmd(target.date)];
    if (hours === null) {
        warnings.push('受付時間外です');
    } else {
        const outside =
            target.start < hours.start ||
            (target.end === null ? target.start >= hours.end : range.end > hours.end);
        if (outside) warnings.push('受付時間外です');
    }

    const override = ctx.overrides[target.date] || { stopped: false, blocked: [] };
    if (override.stopped) warnings.push('受付停止の日です');

    const blocked = settings.dailyBlocked.concat(override.blocked);
    if (blocked.some(function (r) { return rangesOverlap(range.start, range.end, r.start, r.end); })) {
        warnings.push('受付を止めている時間帯です');
    }

    // 時間の重なり：枠ごとに、自分を含めた件数が台数を超える枠で重なる他の予約を集める
    const others = activeBookingsOn(ctx.bookings, target.date)
        .filter(function (b) { return b.row !== target.row; })
        .sort(function (a, b) { return a.row - b.row; });
    const overlapping = [];
    const slot = settings.slotMinutes;
    for (let t = range.start; t < range.end; t += slot) {
        const hits = others.filter(function (b) {
            const r = occupiedRange(b, slot);
            return rangesOverlap(t, t + slot, r.start, r.end);
        });
        if (hits.length + 1 > settings.capacity) {
            hits.forEach(function (b) {
                if (overlapping.indexOf(b) < 0) overlapping.push(b);
            });
        }
    }
    if (overlapping.length > 0) {
        overlapping.sort(function (a, b) { return a.row - b.row; });
        const labels = overlapping.map(function (b) { return b.number !== '' ? b.number : '行' + b.row; });
        warnings.push('時間が重なっています（' + labels.join('、') + '）');
    }

    // 1日の上限（自分を含めて数える）
    const seen = [];
    for (let i = 0; i < target.works.length; i++) {
        const item = findMenuItem(target.works[i], ctx.menu);
        if (item === null || item.dailyLimit === null || seen.indexOf(item.name) >= 0) continue;
        seen.push(item.name);
        const used = others.filter(function (b) {
            return b.works.some(function (w) { return normalizeText(w) === item.name; });
        }).length + 1;
        if (used > item.dailyLimit) {
            warnings.push('「' + item.name + '」は1日の上限（' + item.dailyLimit + '件）を超えています');
        }
    }
    return warnings;
}

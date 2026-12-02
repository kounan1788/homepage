import { describe, expect, it } from 'vitest';
import { loadGas } from './loadGas';

const gas = loadGas(['rules.gs']);

describe('rules.gs 読み取り値の正規化', () => {
    it('parseHm は半角・全角・Date を分に直す', () => {
        expect(gas.parseHm('9:00')).toBe(540);
        expect(gas.parseHm('０９：３０')).toBe(570);
        expect(gas.parseHm(new Date('1899-12-30T00:30:00Z'))).toBe(570); // JST 9:30
        expect(gas.parseHm('25:00')).toBeNull();
        expect(gas.parseHm('')).toBeNull();
    });
    it('formatHm は HH:MM にする', () => {
        expect(gas.formatHm(540)).toBe('09:00');
        expect(gas.formatHm(1025)).toBe('17:05');
    });
    it('toYmd は Date を JST の日付にする', () => {
        expect(gas.toYmd(new Date('2026-12-09T15:00:00Z'))).toBe('2026-12-10');
        expect(gas.toYmd('2026/12/10')).toBe('2026-12-10');
        expect(gas.toYmd('2026-12-10')).toBe('2026-12-10');
        expect(gas.toYmd('abc')).toBeNull();
        expect(gas.toYmd('')).toBeNull();
    });
    it('addDaysYmd と dayOfWeekYmd は月またぎ・曜日を正しく扱う', () => {
        expect(gas.addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
        expect(gas.addDaysYmd('2026-12-10', -10)).toBe('2026-11-30');
        expect(gas.dayOfWeekYmd('2026-12-10')).toBe(4); // 木曜
        expect(gas.dayOfWeekYmd('2026-12-13')).toBe(0); // 日曜
    });
    it('parseRanges は区切りの違いを吸収し、壊れた部分を捨てる', () => {
        expect(gas.parseRanges('12:00-13:00、15:00〜15:30, 16:00-15:00, abc')).toEqual([
            { start: 720, end: 780 },
            { start: 900, end: 930 },
        ]);
        expect(gas.parseRanges('')).toEqual([]);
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
        expect(s.hours[2]).toEqual({ start: 540, end: 1080 }); // 行がない曜日は既定値
    });
    it('parseSettings は各項目を読む', () => {
        const s = gas.parseSettings([
            ['枠の長さ（分）', 60],
            ['同じ時間に受けられる台数', 2],
            ['予約できる期間（日）', 30],
            ['締切（前日の時刻）', '16:30'],
            ['1人が持てる先の予約の数', 5],
            ['前日のお知らせ', '送信する'],
            ['受け付けない時間帯（毎日）', '12:00-13:00'],
            ['土曜', '10:00', '15:00'],
        ]);
        expect(s).toMatchObject({
            slotMinutes: 60,
            capacity: 2,
            windowDays: 30,
            cutoffMinutes: 990,
            perUserLimit: 5,
            noticeMode: '送信する',
            dailyBlocked: [{ start: 720, end: 780 }],
        });
        expect(s.hours[6]).toEqual({ start: 600, end: 900 });
        expect(gas.parseSettings([['前日のお知らせ', 'へん']]).noticeMode).toBe('試運転');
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
    it('parseMenu は表示順が空なら行の順にする', () => {
        const menu = gas.parseMenu([['A', '', 30, '', true, '', ''], ['B', '', 30, '', 'o', '', '']]);
        expect(menu.map((m: any) => m.order)).toEqual([1, 2]);
        expect(menu.every((m: any) => m.web)).toBe(true);
    });
    it('parseOverrides は同じ日付を合算する', () => {
        const o = gas.parseOverrides([
            ['2026-12-10', false, '12:00-13:00', '', ''],
            ['2026/12/10', true, '15:00-16:00', '', ''],
            ['', true, '', '', ''],
        ]);
        expect(Object.keys(o)).toEqual(['2026-12-10']);
        expect(o['2026-12-10'].stopped).toBe(true);
        expect(o['2026-12-10'].blocked).toEqual([
            { start: 720, end: 780 },
            { start: 900, end: 960 },
        ]);
    });
    it('parseWorks は区切って空と重複を捨てる', () => {
        expect(gas.parseWorks('オイル交換, タイヤ交換、 オイル交換,,')).toEqual(['オイル交換', 'タイヤ交換']);
        expect(gas.parseWorks('')).toEqual([]);
    });
    it('bookingMinutes は合計し、不明な作業があれば null', () => {
        const menu = gas.parseMenu([['オイル交換', '', 30, '', '○', 1, ''], ['車検', '車検', '', 2, '×', 9, '']]);
        expect(gas.bookingMinutes(['オイル交換', 'オイル交換'], menu)).toBe(60);
        expect(gas.bookingMinutes(['車検'], menu)).toBeNull();
        expect(gas.bookingMinutes(['ない作業'], menu)).toBeNull();
    });
    it('parseBookings は終了時刻が空なら作業の合計で補う', () => {
        const menu = gas.parseMenu([['オイル交換', '', 30, '', '○', 1, ''], ['タイヤ交換', '', 30, '', '○', 2, '']]);
        const row = Array(21).fill('');
        row[4] = '2026-12-10'; row[5] = '10:00'; row[7] = 'オイル交換, タイヤ交換';
        const [b] = gas.parseBookings([row], menu, 2);
        expect(b).toMatchObject({ row: 2, date: '2026-12-10', start: 600, end: 660, works: ['オイル交換', 'タイヤ交換'], status: '予約済' });
    });
    it('全角を含む作業名もメニューと予約行で同じ作業として扱う', () => {
        const menu = gas.parseMenu([['車検（継続）', '', 60, '', '○', 1, ''], ['オイル交換', '', 30, '', '○', 2, '']]);
        expect(gas.bookingMinutes(['車検（継続）'], menu)).toBe(60);
        expect(gas.bookingMinutes(['車検(継続)'], menu)).toBe(60);
        const row = Array(21).fill('');
        row[4] = '2026-12-10'; row[5] = '10:00'; row[7] = '車検（継続），オイル交換';
        const [b] = gas.parseBookings([row], menu, 2);
        expect(b.end).toBe(690);
        expect(b.works).toHaveLength(2);
    });
    it('parseMenu は全角の o も選べる扱いにする', () => {
        const menu = gas.parseMenu([['A', '', 30, '', 'ｏ', 1, '']]);
        expect(menu[0].web).toBe(true);
    });
    it('parseSettings の返す hours を書き換えても既定値は変わらない', () => {
        const s = gas.parseSettings([]);
        s.hours[1].start = 0;
        expect(gas.parseSettings([]).hours[1]).toEqual({ start: 540, end: 1080 });
    });
    it('parseBookings は読めない行を捨て、補えない終了は null で残す', () => {
        const menu = gas.parseMenu([['オイル交換', '', 30, '', '○', 1, '']]);
        const make = (date: string, start: string, works: string, end = '') => {
            const r = Array(21).fill('');
            r[4] = date; r[5] = start; r[6] = end; r[7] = works;
            return r;
        };
        const out = gas.parseBookings([
            make('', '10:00', 'オイル交換'),
            make('2026-12-10', 'x', 'オイル交換'),
            make('2026-12-10', '10:00', '車検'),
            make('2026-12-10', '11:00', 'オイル交換', '12:30'),
        ], menu, 5);
        expect(out).toHaveLength(2);
        expect(out[0]).toMatchObject({ row: 7, start: 600, end: null });
        expect(out[1]).toMatchObject({ row: 8, start: 660, end: 750 });
    });
});

// ---------------------------------------------------------------------------
// 空き枠の計算
// ---------------------------------------------------------------------------

/** テスト用の基準 ctx を組み立てる */
function ctx(opts: any = {}) {
    const settings = gas.parseSettings([]);
    if (opts.capacity) settings.capacity = opts.capacity;
    if (opts.dailyBlocked) settings.dailyBlocked = opts.dailyBlocked;
    const rows: any[][] = [
        ['タイヤ交換', '', 30, '', '○', 1, ''],
        ['オイル交換', '', 30, '', '○', 2, ''],
        ['12ヶ月点検', '', 90, '', '○', 3, ''],
        ['車検', '車検', '', 2, '×', 9, ''],
        ...(opts.extraMenu || []),
    ];
    const menu = gas.parseMenu(rows);
    for (const name of Object.keys(opts.limits || {})) {
        menu.find((m: any) => m.name === name).dailyLimit = opts.limits[name];
    }
    return { settings, menu, overrides: opts.overrides || {}, bookings: opts.bookings || [] };
}

/** テスト用の予約を作る */
function booking(start: string, end: string, extra: any = {}) {
    return {
        row: 2,
        number: 'M-0001',
        date: '2026-12-10',
        start: gas.parseHm(start),
        end: gas.parseHm(end),
        works: ['オイル交換'],
        status: '予約済',
        userId: '',
        name: '',
        notifiedDate: null,
        ...extra,
    };
}

describe('rules.gs 空き枠の計算', () => {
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
    it('終了が null の予約と 終了<=開始 の予約は 1枠分をふさぐ', () => {
        const nullEnd = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ bookings: [booking('10:00', '10:30', { end: null })] }));
        expect(nullEnd).not.toContain(600);
        expect(nullEnd).toContain(630);
        const badEnd = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ bookings: [booking('10:00', '9:00')] }));
        expect(badEnd).not.toContain(600);
        expect(badEnd).toContain(630);
    });
    it('別の日の予約は数えず、全角の作業名も一致する', () => {
        const other = gas.computeDayStarts('2026-12-10', ['オイル交換'], ctx({ bookings: [booking('10:00', '10:30', { date: '2026-12-11' })] }));
        expect(other).toContain(600);
        const c = ctx({ extraMenu: [['車検（継続）', '', 60, '', '○', 9, '']] });
        expect(gas.computeDayStarts('2026-12-10', ['車検(継続)'], c).at(-1)).toBe(1020);
    });
});

// ---------------------------------------------------------------------------
// 申込の判定と警告
// ---------------------------------------------------------------------------

const USER = 'U1234567890';
const now = new Date('2026-11-30T03:00:00Z'); // JST 12:00

describe('rules.gs 申込の判定 decideBooking', () => {
    it('空いていれば終了時刻つきで受け付ける', () => {
        expect(gas.decideBooking({ userId: USER, works: ['オイル交換'], date: '2026-12-10', start: '09:00' }, ctx(), now))
            .toEqual({ ok: true, start: 540, end: 570, minutes: 30 });
    });
    it('枠の長さへ切り上げた終了時刻を返し、minutes は切り上げ前', () => {
        const c = ctx({ extraMenu: [['点検A', '', 20, '', '○', 9, '']] });
        expect(gas.decideBooking({ userId: USER, works: ['点検A'], date: '2026-12-10', start: '09:00' }, c, now))
            .toEqual({ ok: true, start: 540, end: 570, minutes: 20 });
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
    it('userId が空なら user_limit を調べない', () => {
        const mine = (date: string) => booking('9:00', '9:30', { date, userId: '' });
        const c = ctx({ bookings: [mine('2026-12-01'), mine('2026-12-02'), mine('2026-12-03')] });
        expect(gas.decideBooking({ userId: '', works: ['オイル交換'], date: '2026-12-10', start: '10:00' }, c, now).ok).toBe(true);
    });
    it('作業が配列でない・文字列でない・重複は invalid_work（例外を出さない）', () => {
        const req = (works: any) => gas.decideBooking({ userId: USER, works, date: '2026-12-10', start: '09:00' }, ctx(), now).code;
        expect(req('オイル交換')).toBe('invalid_work');
        expect(req(null)).toBe('invalid_work');
        expect(req([1])).toBe('invalid_work');
        expect(req([null])).toBe('invalid_work');
        expect(req(['オイル交換', 'オイル交換'])).toBe('invalid_work');
        expect(req(['存在しない'])).toBe('invalid_work');
    });
    it('日付・開始時刻の形が不正でも例外を出さない', () => {
        const d = (date: any, start: any) => gas.decideBooking({ userId: USER, works: ['オイル交換'], date, start }, ctx(), now).code;
        expect(d(undefined, '09:00')).toBe('outside_window');
        expect(d(20261210, '09:00')).toBe('outside_window');
        expect(d('abc', '09:00')).toBe('outside_window');
        expect(d('2026-12-10', undefined)).toBe('slot_unavailable');
        expect(d('2026-12-10', 540)).toBe('slot_unavailable');
        expect(d('2026-12-10', 'abc')).toBe('slot_unavailable');
        expect(d('2026-12-10', '09:10')).toBe('slot_unavailable');
        expect(gas.decideBooking(null, ctx(), now)).toEqual({ ok: false, code: 'invalid_work' });
    });
});

describe('rules.gs 警告 checkWarnings', () => {
    it('重なる手入力には相手の受付番号つきの警告', () => {
        const a = booking('10:00', '10:30', { row: 2, number: 'M-0001' });
        const b = booking('10:15', '10:45', { row: 3, number: '' });
        expect(gas.checkWarnings(b, ctx({ bookings: [a, b] }))).toEqual(['時間が重なっています（M-0001）']);
        expect(gas.checkWarnings(a, ctx({ bookings: [a, b] }))).toEqual(['時間が重なっています（行3）']);
    });
    it('相手が複数なら行の順に、番号なしは行N', () => {
        const a = booking('10:00', '11:00', { row: 4, number: 'M-0004' });
        const b = booking('10:00', '10:30', { row: 2, number: 'M-0002' });
        const c = booking('10:30', '11:00', { row: 3, number: '' });
        expect(gas.checkWarnings(a, ctx({ bookings: [a, b, c] }))).toEqual(['時間が重なっています（M-0002、行3）']);
    });
    it('終わりと始まりが同じなら警告しない', () => {
        const a = booking('10:00', '10:30', { row: 2 });
        const b = booking('10:30', '11:00', { row: 3 });
        expect(gas.checkWarnings(b, ctx({ bookings: [a, b] }))).toEqual([]);
    });
    it('キャンセル済みの相手・別の日の予約とは重ならない', () => {
        const a = booking('10:00', '10:30', { row: 2, status: 'キャンセル' });
        const o = booking('10:00', '10:30', { row: 4, date: '2026-12-11' });
        const b = booking('10:00', '10:30', { row: 3 });
        expect(gas.checkWarnings(b, ctx({ bookings: [a, o, b] }))).toEqual([]);
    });
    it('台数が2なら2件重なるまでは警告しない', () => {
        const a = booking('10:00', '10:30', { row: 2 });
        const b = booking('10:00', '10:30', { row: 3 });
        const c = booking('10:00', '10:30', { row: 4 });
        expect(gas.checkWarnings(b, ctx({ capacity: 2, bookings: [a, b] }))).toEqual([]);
        expect(gas.checkWarnings(b, ctx({ capacity: 2, bookings: [a, b, c] }))).toHaveLength(1);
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
    it('停止時間帯と重なると警告する（毎日・日別）', () => {
        const t = booking('12:00', '12:30', { row: 2 });
        expect(gas.checkWarnings(t, ctx({ dailyBlocked: [{ start: 720, end: 780 }], bookings: [t] }))).toEqual(['受付を止めている時間帯です']);
        const o = { '2026-12-10': { stopped: false, blocked: [{ start: 540, end: 570 }] } };
        const u = booking('9:00', '9:30', { row: 2 });
        expect(gas.checkWarnings(u, ctx({ overrides: o, bookings: [u] }))).toEqual(['受付を止めている時間帯です']);
    });
    it('日曜（受付なし）は受付時間外', () => {
        const t = booking('10:00', '10:30', { row: 2, date: '2026-12-13' });
        expect(gas.checkWarnings(t, ctx({ bookings: [t] }))).toEqual(['受付時間外です']);
    });
    it('終了が null の予約は開始だけで受付時間を調べる', () => {
        const ok = booking('10:00', '10:30', { row: 2, end: null, works: ['洗車'] });
        expect(gas.checkWarnings(ok, ctx({ bookings: [ok] }))).toEqual(['作業メニューにない作業です（洗車）']);
        const late = booking('18:00', '18:30', { row: 2, end: null, works: ['洗車'] });
        expect(gas.checkWarnings(late, ctx({ bookings: [late] }))).toEqual(['作業メニューにない作業です（洗車）', '受付時間外です']);
    });
    it('メニューにない作業名は1回ずつ「、」でつなぐ', () => {
        const x = booking('9:00', '9:30', { row: 2, works: ['洗車', 'オイル交換', '磨き', '洗車'] });
        expect(gas.checkWarnings(x, ctx({ bookings: [x] }))).toEqual(['作業メニューにない作業です（洗車、磨き）']);
    });
    it('複数の警告は決められた順に並ぶ', () => {
        const a = booking('9:00', '9:30', { row: 2, number: 'M-0001' });
        const t = booking('9:00', '9:30', { row: 3, works: ['洗車'] });
        const c = ctx({
            overrides: { '2026-12-10': { stopped: true, blocked: [{ start: 540, end: 570 }] } },
            bookings: [a, t],
        });
        expect(gas.checkWarnings(t, c)).toEqual([
            '作業メニューにない作業です（洗車）',
            '受付停止の日です',
            '受付を止めている時間帯です',
            '時間が重なっています（M-0001）',
        ]);
    });
    it('キャンセルの行には警告を出さない', () => {
        const c = booking('9:00', '9:30', { row: 2, status: 'キャンセル' });
        expect(gas.checkWarnings(c, ctx({ overrides: { '2026-12-10': { stopped: true, blocked: [] } }, bookings: [c] }))).toEqual([]);
    });
});

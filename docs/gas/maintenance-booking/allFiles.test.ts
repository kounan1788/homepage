import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGas } from './loadGas';

/** GASプロジェクトを構成する .gs（読み込む順） */
const FILES = ['rules.gs', 'messages.gs', 'main.gs', 'setup.gs', 'warnings.gs', 'notify.gs', 'inspection.gs'];

const SECRET = 'test-secret';
const USER_ID = 'U0123456789abcdef0123456789abcdef';

/** スプレッドシートの時刻（1899-12-30 JST 0時からの日数）を、シートが返すのと同じ Date にする */
function fractionToDate(value: unknown): unknown {
    if (typeof value !== 'number') return value;
    return new Date(Date.UTC(1899, 11, 30) - 9 * 3600 * 1000 + Math.round(value * 1440) * 60 * 1000);
}

/** getRange・getValues・setValues・setNumberFormat・getLastRow だけを持つメモリ上のシート */
function makeSheet(rows: unknown[][]) {
    const data: unknown[][] = rows.map((r) => r.slice());
    const formats: Record<string, string> = {};
    return {
        data,
        formats,
        getLastRow: () => data.length,
        getRange(row: number, col: number, nr = 1, nc = 1) {
            const each = (fn: (r: number, c: number, i: number, j: number) => void) => {
                for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fn(row + i, col + j, i, j);
            };
            return {
                getValues() {
                    const out: unknown[][] = Array.from({ length: nr }, () => []);
                    each((r, c, i, j) => {
                        const v = data[r - 1]?.[c - 1] ?? '';
                        // 時刻の表示形式のセルは、本物のシートと同じく Date で返す
                        out[i][j] = formats[r + ',' + c] === 'H:mm' ? fractionToDate(v) : v;
                    });
                    return out;
                },
                setValues(values: unknown[][]) {
                    each((r, c, i, j) => {
                        while (data.length < r) data.push([]);
                        data[r - 1][c - 1] = values[i][j];
                    });
                    return this;
                },
                setNumberFormat(format: string) {
                    each((r, c) => {
                        formats[r + ',' + c] = format;
                    });
                    return this;
                },
                // 入力規則は中身を確かめないので、呼べるだけにする
                setDataValidation() {
                    return this;
                },
            };
        },
        setFrozenRows: () => {},
    };
}

/** GASのAPIの代用一式を作る */
function makeFakes() {
    const sheets: Record<string, ReturnType<typeof makeSheet>> = {
        予約一覧: makeSheet([['受付番号']]),
        作業メニュー: makeSheet([
            ['作業名', '予約種別', '所要時間（分）', '1日の上限', 'ホームページで選べる', '表示順', '備考'],
            ['タイヤ交換', '点検・整備', 30, '', '○', 2, ''],
            ['オイル交換', '点検・整備', 30, '', '○', 1, ''],
            ['12ヶ月点検', '点検・整備', 90, '', '○', 3, ''],
            ['車検', '車検', '', 2, '×', 4, ''],
        ]),
        日別の設定: makeSheet([['日付', '受付停止', '停止する時間帯', '車検の上限', 'メモ']]),
        設定: makeSheet([['項目', '値', '']]),
    };
    const props: Record<string, string> = { SHARED_SECRET: SECRET };
    const sendEmail = vi.fn();
    const lockCalls: string[] = [];
    // LINE の push API の代用（既定は成功）
    const fetch = vi.fn((..._args: unknown[]) => ({ getResponseCode: (): number => 200 }));
    const ss = { getSheetByName: (name: string) => sheets[name] ?? null };
    const globals = {
        console: { log: () => {}, error: () => {} },
        Date,
        SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush: () => {} },
        LockService: {
            getScriptLock: () => ({
                waitLock: () => lockCalls.push('wait'),
                releaseLock: () => lockCalls.push('release'),
            }),
        },
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: (key: string) => (key in props ? props[key] : null),
                setProperty: (key: string, value: string) => {
                    props[key] = value;
                },
            }),
        },
        ContentService: {
            MimeType: { JSON: 'JSON' },
            createTextOutput: (content: string) => ({ content, setMimeType() { return this; } }),
        },
        MailApp: { sendEmail },
        UrlFetchApp: { fetch },
    };
    return { sheets, props, sendEmail, fetch, lockCalls, globals };
}

describe('GASプロジェクト全体', () => {
    it('全ファイルを1つのコンテキストに読み込める（構文エラー・同名の宣言がない）', () => {
        const gas = loadGas(FILES);
        for (const name of ['doPost', 'setupSheets', 'onOpen', 'handleEdit', 'refreshAllWarnings', 'dailyNotice', 'monthlyReport', 'installTriggers', 'inspectionNotice', 'setupInspectionNotice']) {
            expect(typeof gas[name]).toBe('function');
        }
    });
    it('ファイル間でトップレベルの名前が重複していない（vm は後の function で黙って上書きするため）', () => {
        const seen = new Map<string, string>();
        const duplicates: string[] = [];
        for (const file of FILES) {
            const text = readFileSync(new URL('./' + file, import.meta.url), 'utf8');
            for (const line of text.split('\n')) {
                const m = /^(?:function\s+(\w+)|(?:const|let|var)\s+(\w+))/.exec(line);
                const name = m ? m[1] ?? m[2] : null;
                if (name === null) continue;
                if (seen.has(name)) duplicates.push(name + '（' + seen.get(name) + ' と ' + file + '）');
                else seen.set(name, file);
            }
        }
        expect(duplicates).toEqual([]);
    });
    it('appsscript.json は日本時間・V8', () => {
        const manifest = JSON.parse(readFileSync(new URL('./appsscript.json', import.meta.url), 'utf8'));
        expect(manifest).toMatchObject({ timeZone: 'Asia/Tokyo', runtimeVersion: 'V8' });
    });
});

describe('setup.gs setupSheets', () => {
    /** どのメソッドも呼び出しを記録して自分を返す記録用の代用品 */
    function makeRecorder(log: { path: string; args: unknown[] }[], path: string, extra: Record<string, unknown> = {}): any {
        const fixed: Record<string, unknown> = {
            getLastRow: 1,
            getMaxRows: 1000,
            getFilter: null,
            getFormula: '',
            getValue: '',
            getDataValidation: null,
            ...extra,
        };
        return new Proxy(function () {}, {
            get: (_t, prop: string) => (...args: unknown[]) => {
                log.push({ path: path + '.' + prop, args });
                return prop in fixed ? fixed[prop] : makeRecorder(log, path + '.' + prop, extra);
            },
        });
    }

    /** setupSheets を代用品で実行し、呼び出しの記録を返す */
    function runSetup(extra: Record<string, unknown> = {}) {
        const log: { path: string; args: unknown[] }[] = [];
        const created: Record<string, unknown> = {};
        const ss = {
            setSpreadsheetTimeZone: () => {},
            getSheetByName: (name: string) => created[name] ?? null,
            insertSheet: (name: string) => (created[name] = makeRecorder(log, name, extra)),
        };
        const builder = () => makeRecorder(log, 'builder');
        const gas = loadGas(FILES, {
            SpreadsheetApp: { getActiveSpreadsheet: () => ss, newDataValidation: builder, newConditionalFormatRule: builder },
        });
        gas.setupSheets();
        return log;
    }

    it('6枚のシートを作り、タイムゾーンと作業メニューの初期値を入れる', () => {
        const log: { path: string; args: unknown[] }[] = [];
        const created: Record<string, unknown> = {};
        const ss = {
            setSpreadsheetTimeZone: (tz: string) => log.push({ path: 'tz', args: [tz] }),
            getSheetByName: (name: string) => created[name] ?? null,
            insertSheet: (name: string) => (created[name] = makeRecorder(log, name)),
        };
        const builder = () => makeRecorder(log, 'builder');
        const gas = loadGas(FILES, {
            SpreadsheetApp: { getActiveSpreadsheet: () => ss, newDataValidation: builder, newConditionalFormatRule: builder },
        });
        gas.setupSheets();
        expect(log.find((l) => l.path === 'tz')?.args).toEqual(['Asia/Tokyo']);
        expect(Object.keys(created).sort()).toEqual(['予約一覧', 'カレンダー', '検索', '設定', '作業メニュー', '日別の設定'].sort());
        const menuRows = log.find((l) => l.path === '作業メニュー.getRange.setValues' && (l.args[0] as unknown[][]).length === 4);
        expect((menuRows?.args[0] as unknown[][]).map((r) => r[0])).toEqual(['タイヤ交換', 'オイル交換', '12ヶ月点検', '車検']);
        // 予約種別は、ホームページで選べる3つがすべて「点検・整備」、車検だけ「車検」
        expect((menuRows?.args[0] as unknown[][]).map((r) => r[1])).toEqual(['点検・整備', '点検・整備', '点検・整備', '車検']);
    });

    it('insertCheckboxes を呼ばない（呼ぶと再実行のたびに受付停止のチェックが全部外れる）', () => {
        const log = runSetup();
        expect(log.filter((l) => l.path.endsWith('.insertCheckboxes'))).toEqual([]);
        expect(log.filter((l) => l.path === 'builder.requireCheckbox').length).toBe(2);
    });

    it('予約一覧の基本フィルタは、無いときだけ、シートの最終行までを範囲にして作る', () => {
        const log = runSetup();
        const created = log.find((l) => l.path === '予約一覧.getRange.createFilter');
        expect(created).toBeDefined();
        // createFilter の直前の getRange が、見出しから最終行までの範囲
        const range = log[log.indexOf(created!) - 1];
        expect(range.path).toBe('予約一覧.getRange');
        expect(range.args).toEqual([1, 1, 1000, 21]);
        const withFilter = runSetup({ getFilter: {} });
        expect(withFilter.some((l) => l.path.endsWith('.createFilter'))).toBe(false);
    });

    it('作業内容の入力規則は、まだ無いときだけ付ける（手で足した「複数選択を許可」を消さない）', () => {
        const hasWorksRule = (log: { path: string; args: unknown[] }[]) =>
            log.some((l) => l.path === 'builder.requireValueInRange');
        expect(hasWorksRule(runSetup())).toBe(true);
        expect(hasWorksRule(runSetup({ getDataValidation: {} }))).toBe(false);
    });

    it('カレンダーの中身は、受付停止 → 件数 → 一覧の順で、件数は0件のとき出さずキャンセルを数えない', () => {
        const log = runSetup();
        const call = log.find((l) => l.path === 'カレンダー.getRange.setFormulas');
        const formulas = (call?.args[0] as string[][]).flat();
        const body = formulas.find((f) => f.includes('件'));
        expect(body).toBeDefined();
        const stop = body!.indexOf('【受付停止】');
        const count = body!.indexOf('&"件"');
        const list = body!.indexOf('TEXTJOIN');
        expect(stop).toBeGreaterThanOrEqual(0);
        expect(stop).toBeLessThan(count);
        expect(count).toBeLessThan(list);
        expect(body).toContain("COUNTIFS('予約一覧'!$E$2:$E,");
        expect(body).toContain('"<>キャンセル"');
        expect(body).toMatch(/&IF\(COUNTIFS\('予約一覧'[^)]*\)>0,/);
    });
});

describe('main.gs doPost', () => {
    let fakes: ReturnType<typeof makeFakes>;
    let gas: Record<string, any>;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-01T01:00:00Z')); // JST 12/1（火）10:00
        fakes = makeFakes();
        gas = loadGas(FILES, fakes.globals);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** 本文を送って、返ったJSONを読む */
    const post = (body: unknown) => {
        const out = gas.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } });
        return JSON.parse(out.content);
    };
    const bookBody = (overrides: Record<string, unknown> = {}) => ({
        secret: SECRET,
        type: 'book',
        userId: USER_ID,
        works: ['オイル交換'],
        date: '2026-12-02',
        start: '10:00',
        displayName: '山田 太郎',
        phone: '090-1234-5678',
        carModel: 'プリウス',
        plateLast4: '0123',
        note: '',
        ...overrides,
    });

    it('合言葉が違う・JSONでない本文は bad_request', () => {
        expect(post({ secret: 'wrong', type: 'menu' })).toEqual({ ok: false, code: 'bad_request' });
        expect(post('not json')).toEqual({ ok: false, code: 'bad_request' });
        expect(post([1, 2])).toEqual({ ok: false, code: 'bad_request' });
    });

    it('menu はホームページで選べる作業だけを表示順で返す', () => {
        expect(post({ secret: SECRET, type: 'menu' })).toEqual({
            ok: true,
            menu: [
                { name: 'オイル交換', minutes: 30 },
                { name: 'タイヤ交換', minutes: 30 },
                { name: '12ヶ月点検', minutes: 90 },
            ],
        });
    });

    it('availability は作業が空なら bad_request、選べない作業なら invalid_work', () => {
        expect(post({ secret: SECRET, type: 'availability', works: [] })).toEqual({ ok: false, code: 'bad_request' });
        expect(post({ secret: SECRET, type: 'availability', works: ['車検'] })).toEqual({ ok: false, code: 'invalid_work' });
        const res = post({ secret: SECRET, type: 'availability', works: ['オイル交換'] });
        expect(res.ok).toBe(true);
        expect(res.days[0]).toEqual(expect.objectContaining({ date: '2026-12-02' }));
        expect(res.days[0].starts[0]).toBe('09:00');
    });

    it('book は空いている枠なら受付番号を振って1行書き、店舗へメールする', () => {
        expect(post(bookBody())).toEqual({ ok: true, bookingNumber: 'M-0001', end: '10:30' });
        const row = fakes.sheets['予約一覧'].data[1];
        expect(row[0]).toBe('M-0001');
        expect(row[2]).toBe('LINE');
        expect(row[3]).toBe('点検・整備');
        expect(row[5]).toBeCloseTo(600 / 1440);
        expect(row[7]).toBe('オイル交換');
        expect(row[8]).toBe(30);
        expect(row[14]).toBe('予約済');
        expect(row[15]).toBe(USER_ID);
        expect(fakes.props.NEXT_BOOKING_NUMBER).toBe('2');
        expect(fakes.sendEmail).toHaveBeenCalledWith('kounan.lease@gmail.com', expect.any(String), expect.any(String));
    });

    it('book：電話・ナンバーは書式 @ のセルへそのまま書き、= + - @ で始まる入力だけ先頭にアポストロフィを付ける', () => {
        expect(post(bookBody({ displayName: '=SUM(A1)', note: '+81 連絡', carModel: 'プリウス' })).ok).toBe(true);
        const sheet = fakes.sheets['予約一覧'];
        const row = sheet.data[1];
        expect(row[10]).toBe('090-1234-5678');
        expect(row[12]).toBe('0123');
        expect(row[9]).toBe("'=SUM(A1)");
        expect(row[13]).toBe("'+81 連絡");
        expect(row[11]).toBe('プリウス');
        expect(sheet.formats['2,11']).toBe('@');
        expect(sheet.formats['2,13']).toBe('@');
    });

    it('同じ枠への2件目は slot_unavailable', () => {
        expect(post(bookBody()).ok).toBe(true);
        expect(post(bookBody())).toEqual({ ok: false, code: 'slot_unavailable' });
        expect(fakes.sheets['予約一覧'].data.length).toBe(2);
    });

    it('userId の形式が違う・必須の文字列が空なら bad_request', () => {
        expect(post(bookBody({ userId: 'Uevil' }))).toEqual({ ok: false, code: 'bad_request' });
        expect(post(bookBody({ displayName: '' }))).toEqual({ ok: false, code: 'bad_request' });
        expect(fakes.sheets['予約一覧'].data.length).toBe(1);
    });
});

/** 予約一覧の1行（A〜U）を作る */
function bookingRow(values: Record<number, unknown>): unknown[] {
    const row: unknown[] = Array.from({ length: 21 }, () => '');
    for (const [col, v] of Object.entries(values)) row[Number(col) - 1] = v;
    return row;
}

/** JST 2026-12-02 0時（シートの日付セルの値） */
const DEC_2 = new Date(Date.UTC(2026, 11, 1, 15, 0, 0));

describe('notify.gs dailyNotice', () => {
    let fakes: ReturnType<typeof makeFakes>;
    let gas: Record<string, any>;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-01T08:00:00Z')); // JST 12/1 17:00
        fakes = makeFakes();
        fakes.props.LINE_CHANNEL_ACCESS_TOKEN = 'tok';
        fakes.sheets['予約一覧'].data.push(
            bookingRow({ 1: 'M-0001', 5: DEC_2, 6: '10:00', 7: '10:30', 8: 'オイル交換', 10: '山田', 15: '予約済', 16: USER_ID }),
        );
        gas = loadGas(FILES, fakes.globals);
    });
    afterEach(() => {
        vi.useRealTimers();
    });
    const setMode = (mode: string) => fakes.sheets['設定'].data.push(['前日のお知らせ', mode, '']);

    it('予約の読み取りはスクリプトロックの中で行い、LINEへ送る前に離す', () => {
        setMode('送信する');
        fakes.fetch.mockImplementation(() => {
            expect(fakes.lockCalls).toEqual(['wait', 'release']);
            return { getResponseCode: () => 200 };
        });
        gas.dailyNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
        expect(fakes.lockCalls).toEqual(['wait', 'release']);
    });

    it('送信する：前日の予約済に1回だけ push し、S に 送信済 を書く（2回目は送らない）', () => {
        setMode('送信する');
        gas.dailyNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
        const [url, opts] = fakes.fetch.mock.calls[0] as [string, any];
        expect(url).toBe('https://api.line.me/v2/bot/message/push');
        expect(opts.headers.Authorization).toBe('Bearer tok');
        expect(JSON.parse(opts.payload).to).toBe(USER_ID);
        const row = fakes.sheets['予約一覧'].data[1];
        expect(row[18]).toBe('送信済');
        expect(row[16]).toBeInstanceOf(Date);
        gas.dailyNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
    });

    it('送信失敗：S に HTTP コードを書き、店舗へ失敗のメールを1通送る', () => {
        setMode('送信する');
        fakes.fetch.mockReturnValue({ getResponseCode: () => 400 });
        gas.dailyNotice();
        expect(fakes.sheets['予約一覧'].data[1][18]).toBe('失敗：HTTP 400');
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('試運転：店舗へ一覧を1通メールし、LINE にもシートにも書かない', () => {
        setMode('試運転');
        gas.dailyNotice();
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
        expect(fakes.sendEmail.mock.calls[0][2]).toContain('M-0001');
        expect(fakes.sheets['予約一覧'].data[1][18]).toBe('');
    });

    it('止める：何もしない', () => {
        setMode('止める');
        gas.dailyNotice();
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(fakes.sendEmail).not.toHaveBeenCalled();
    });
});

describe('warnings.gs handleEdit', () => {
    it('編集範囲の中の、予約日もお名前も空の行には何も書かない', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-01T01:00:00Z'));
        try {
            const fakes = makeFakes();
            const sheet = fakes.sheets['予約一覧'];
            sheet.data.push(bookingRow({ 1: 'M-0001', 5: DEC_2, 6: '10:00', 7: '10:30', 8: 'オイル交換', 10: '山田', 15: '予約済' }));
            const gas = loadGas(FILES, fakes.globals);
            // 2〜50行目をまとめて編集（列を消した想定）。2行目だけに予約がある
            const range = { getSheet: () => ({ getName: () => '予約一覧' }), getRow: () => 2, getNumRows: () => 49, getColumn: () => 10, getNumColumns: () => 1 };
            gas.handleEdit({ range });
            expect(sheet.data.length).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('手入力した予約一覧の行に受付番号を振り、重なる予約の警告を T に書く', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-01T01:00:00Z'));
        try {
            const fakes = makeFakes();
            const sheet = fakes.sheets['予約一覧'];
            sheet.data.push(
                bookingRow({ 1: 'M-0001', 5: DEC_2, 6: '10:00', 7: '10:30', 8: 'オイル交換', 10: '山田', 15: '予約済' }),
                bookingRow({ 5: DEC_2, 6: '10:00', 8: 'オイル交換', 10: '佐藤' }),
            );
            const gas = loadGas(FILES, fakes.globals);
            const range = { getSheet: () => ({ getName: () => '予約一覧' }), getRow: () => 3, getNumRows: () => 1, getColumn: () => 10, getNumColumns: () => 1 };
            gas.handleEdit({ range });
            const row = sheet.data[2];
            expect(row[0]).toBe('M-0002');
            expect(row[2]).toBe('電話');
            expect(row[3]).toBe('点検・整備');
            expect(row[14]).toBe('予約済');
            expect(row[8]).toBe(30);
            expect(row[6]).toBeCloseTo(630 / 1440);
            expect(row[19]).toContain('時間が重なっています');
            expect(sheet.data[1][19]).toContain('時間が重なっています');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('inspection.gs 12ヶ月点検のお知らせ', () => {
    const REMINDER_ID = 'reminder-spreadsheet-id';
    /** 車検リマインダーの registrations シートの見出し（reminder.gs の HEADERS と同じ並び） */
    const REMINDER_HEADERS = ['登録日時', '満了日', '氏名', 'LINE userId', '車種', 'ナンバー下4桁', '流入元', '通知予定日', '最終通知日時', '送信結果', '備考', '次回間隔（年）'];
    const LOG_HEADERS = ['送信日時', 'LINE userId', 'お名前', '点検の時期', '結果'];

    let fakes: ReturnType<typeof makeFakes>;
    let gas: Record<string, any>;
    let openById: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-05-10T01:00:00Z')); // JST 5/10 10:00
        fakes = makeFakes();
        fakes.props.LINE_CHANNEL_ACCESS_TOKEN = 'tok';
        fakes.props.REMINDER_SPREADSHEET_ID = REMINDER_ID;
        fakes.sheets['点検のお知らせ'] = makeSheet([LOG_HEADERS]);
        // 満了日 2027-06-01・2年ごと → 点検の時期 2026-06-01、5/2〜5/31 が送る期間
        const row = ['', '2027-06-01', '山田 太郎', USER_ID, 'プリウス', '0123', '', '2027-04-02', '', '', '', ''];
        // 車検リマインダーのシートは読むだけ。書き込みのメソッドを持たせないので、書こうとすればテストが落ちる
        const registrations = { getDataRange: () => ({ getValues: () => [REMINDER_HEADERS, row] }) };
        openById = vi.fn(() => ({ getSheetByName: (name: string) => (name === 'registrations' ? registrations : null) }));
        (fakes.globals.SpreadsheetApp as Record<string, unknown>).openById = openById;
        gas = loadGas(FILES, fakes.globals);
    });
    afterEach(() => {
        vi.useRealTimers();
    });
    const setMode = (mode: string) => fakes.sheets['設定'].data.push(['12ヶ月点検のお知らせ', mode, '']);
    const logRows = () => fakes.sheets['点検のお知らせ'].data.slice(1);

    it('設定に「12ヶ月点検のお知らせ」の行が無ければ、何もしない', () => {
        gas.inspectionNotice();
        expect(openById).not.toHaveBeenCalled();
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(fakes.sendEmail).not.toHaveBeenCalled();
    });

    it('試運転：店舗へ文面つきの一覧を1通メールし、記録に 試運転 と書く。同じ方は翌日以降のメールに載せない', () => {
        setMode('試運転');
        gas.inspectionNotice();
        expect(openById).toHaveBeenCalledWith(REMINDER_ID);
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
        expect(fakes.sendEmail.mock.calls[0][2]).toContain('山田 太郎様');
        expect(logRows()).toHaveLength(1);
        expect(logRows()[0][1]).toBe(USER_ID);
        expect(logRows()[0][4]).toBe('試運転');
        gas.inspectionNotice();
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('送信する：試運転で一覧に載せた方にも1回だけ送り、記録に 送信済 と書く（2回目は送らない）', () => {
        setMode('試運転');
        gas.inspectionNotice();
        fakes.sheets['設定'].data.pop();
        setMode('送信する');
        gas.inspectionNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
        const [url, opts] = fakes.fetch.mock.calls[0] as [string, { headers: { Authorization: string }; payload: string }];
        expect(url).toBe('https://api.line.me/v2/bot/message/push');
        expect(opts.headers.Authorization).toBe('Bearer tok');
        const payload = JSON.parse(opts.payload);
        expect(payload.to).toBe(USER_ID);
        expect(payload.messages[0].text).toContain('2026年6月ごろ');
        expect(logRows()[1][4]).toBe('送信済');
        expect(logRows()[1][0]).toBeInstanceOf(Date);
        gas.inspectionNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
    });

    it('送信失敗：記録に HTTP コードを書いて店舗へ1通メールし、翌日に送り直さない', () => {
        setMode('送信する');
        fakes.fetch.mockReturnValue({ getResponseCode: () => 400 });
        gas.inspectionNotice();
        expect(logRows()[0][4]).toBe('失敗：HTTP 400');
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
        gas.inspectionNotice();
        expect(fakes.fetch).toHaveBeenCalledTimes(1);
    });

    it('REMINDER_SPREADSHEET_ID が無ければ、送らずに店舗へ知らせる', () => {
        setMode('送信する');
        delete fakes.props.REMINDER_SPREADSHEET_ID;
        gas.inspectionNotice();
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
        expect(fakes.sendEmail.mock.calls[0][2]).toContain('REMINDER_SPREADSHEET_ID');
    });

    it('LINE_CHANNEL_ACCESS_TOKEN が無ければ、送らず記録も書かずに店舗へ知らせる', () => {
        setMode('送信する');
        delete fakes.props.LINE_CHANNEL_ACCESS_TOKEN;
        gas.inspectionNotice();
        expect(fakes.fetch).not.toHaveBeenCalled();
        expect(logRows()).toHaveLength(0);
        expect(fakes.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('setupInspectionNotice：記録のシートと設定の行（試運転）を作る。2回実行しても増えない', () => {
        delete (fakes.sheets as Record<string, unknown>)['点検のお知らせ'];
        const ss = fakes.globals.SpreadsheetApp.getActiveSpreadsheet() as Record<string, unknown>;
        ss.insertSheet = (name: string) => (fakes.sheets[name as keyof typeof fakes.sheets] = makeSheet([]));
        const builder: Record<string, unknown> = {};
        for (const m of ['requireValueInList', 'setAllowInvalid', 'build']) builder[m] = () => builder;
        // 代用品は参照で共有しているので、読み込み済みの gas からもこの差し替えが見える
        (fakes.globals.SpreadsheetApp as Record<string, unknown>).newDataValidation = () => builder;
        gas.setupInspectionNotice();
        gas.setupInspectionNotice();
        expect(fakes.sheets['点検のお知らせ'].data).toEqual([LOG_HEADERS]);
        expect(fakes.sheets['設定'].data.filter((r) => r[0] === '12ヶ月点検のお知らせ')).toEqual([['12ヶ月点検のお知らせ', '試運転', '']]);
    });

    it('monthlyReport：前月に送った12ヶ月点検のお知らせの件数も載せる（試運転・失敗は数えない）', () => {
        vi.setSystemTime(new Date('2026-06-01T00:00:00Z')); // JST 6/1 9:00
        fakes.sheets['点検のお知らせ'].data.push(
            [new Date(2026, 4, 10, 10), USER_ID, '山田 太郎', '2026-06-01', '送信済'],
            [new Date(2026, 4, 11, 10), USER_ID, '山田 太郎', '2026-06-02', '試運転'],
            [new Date(2026, 4, 12, 10), USER_ID, '山田 太郎', '2026-06-03', '失敗：HTTP 400'],
            [new Date(2026, 3, 30, 10), USER_ID, '山田 太郎', '2026-05-20', '送信済'],
        );
        gas.monthlyReport();
        expect(fakes.sendEmail.mock.calls[0][2]).toContain('12ヶ月点検のお知らせは 1 件');
    });
});

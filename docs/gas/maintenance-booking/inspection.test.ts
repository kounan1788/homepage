import { describe, expect, it } from 'vitest';
import { loadGas } from './loadGas';

const gas = loadGas(['rules.gs', 'messages.gs', 'inspection.gs']);

const USER_ID = 'U' + 'a'.repeat(32);

/** 車検リマインダーの registrations シートの見出し（reminder.gs の HEADERS と同じ並び） */
const REMINDER_HEADERS = [
    '登録日時',
    '満了日',
    '氏名',
    'LINE userId',
    '車種',
    'ナンバー下4桁',
    '流入元',
    '通知予定日',
    '最終通知日時',
    '送信結果',
    '備考',
    '次回間隔（年）',
];

/** registrations シートの1行を作る（見出しの名前で値を指定する） */
function regRow(values: Record<string, unknown>): unknown[] {
    return REMINDER_HEADERS.map((h) => (h in values ? values[h] : ''));
}

/** テスト用の登録（parseRegistrations の結果と同じ形） */
function reg(overrides: Record<string, unknown> = {}) {
    return {
        userId: USER_ID,
        name: '港南 太郎',
        carModel: 'N-BOX',
        plate: '1234',
        expiryDate: '2027-06-01',
        intervalYears: 2,
        stopped: false,
        ...overrides,
    };
}

describe('parseReminderInterval（reminder.gs の parseIntervalYears_ と同じ読み方）', () => {
    it('空欄・0・読めない値は2年', () => {
        expect(gas.parseReminderInterval('')).toBe(2);
        expect(gas.parseReminderInterval(0)).toBe(2);
        expect(gas.parseReminderInterval('abc')).toBe(2);
    });
    it('1〜3年はそのまま、3年を超える値は3年に丸める', () => {
        expect(gas.parseReminderInterval(1)).toBe(1);
        expect(gas.parseReminderInterval('3')).toBe(3);
        expect(gas.parseReminderInterval(5)).toBe(3);
    });
});

describe('inspectionDueDates', () => {
    it('2年ごとの車検は、満了日の1年前が12ヶ月点検の時期', () => {
        expect(gas.inspectionDueDates('2027-06-01', 2)).toEqual(['2026-06-01']);
    });
    it('3年（新車の初回）は、満了日の2年前と1年前の2回', () => {
        expect(gas.inspectionDueDates('2027-06-01', 3)).toEqual(['2025-06-01', '2026-06-01']);
    });
    it('1年ごとの車検は、点検が車検と重なるので無し', () => {
        expect(gas.inspectionDueDates('2027-06-01', 1)).toEqual([]);
    });
});

describe('parseRegistrations', () => {
    it('見出しの名前で列を探して読む（列の位置に頼らない）', () => {
        const shuffled = [...REMINDER_HEADERS].reverse();
        const row = shuffled.map((h) =>
            ({ 満了日: '2027-06-01', 氏名: '港南 太郎', 'LINE userId': USER_ID, 車種: 'N-BOX', ナンバー下4桁: '1234', 通知予定日: '2027-04-02', '次回間隔（年）': 3 } as Record<string, unknown>)[h] ?? ''
        );
        expect(gas.parseRegistrations([shuffled, row])).toEqual([reg({ intervalYears: 3 })]);
    });
    it('通知予定日が空で送信結果が入っている行（車検の通知を送れず止めた行）は stopped', () => {
        const rows = [REMINDER_HEADERS, regRow({ 満了日: '2027-06-01', 'LINE userId': USER_ID, 送信結果: 'HTTP 400' })];
        expect(gas.parseRegistrations(rows)[0].stopped).toBe(true);
    });
    it('満了日が読めない行は expiryDate が null', () => {
        const rows = [REMINDER_HEADERS, regRow({ 満了日: 'あした', 'LINE userId': USER_ID })];
        expect(gas.parseRegistrations(rows)[0].expiryDate).toBeNull();
    });
    it('必要な見出しが無ければ、無い見出しの名前を含むエラーにする', () => {
        const headers = REMINDER_HEADERS.filter((h) => h !== '満了日');
        expect(() => gas.parseRegistrations([headers])).toThrow('満了日');
    });
});

describe('selectInspectionTargets', () => {
    const none = new Set<string>();

    it('点検の時期の30日前から前日までが対象', () => {
        expect(gas.selectInspectionTargets([reg()], '2026-05-01', none)).toEqual([]);
        expect(gas.selectInspectionTargets([reg()], '2026-05-02', none)).toEqual([
            { userId: USER_ID, name: '港南 太郎', carModel: 'N-BOX', plate: '1234', dueDate: '2026-06-01' },
        ]);
        expect(gas.selectInspectionTargets([reg()], '2026-05-31', none)).toHaveLength(1);
        expect(gas.selectInspectionTargets([reg()], '2026-06-01', none)).toEqual([]);
    });
    it('同じ方・同じ点検の時期に記録があれば対象にしない', () => {
        expect(gas.selectInspectionTargets([reg()], '2026-05-10', new Set([USER_ID + '|2026-06-01']))).toEqual([]);
    });
    it('車検の通知を止めた行・userId の形が違う行・満了日が読めない行・1年ごとの行は対象にしない', () => {
        const regs = [
            reg({ stopped: true }),
            reg({ userId: 'U123' }),
            reg({ expiryDate: null }),
            reg({ intervalYears: 1 }),
        ];
        expect(gas.selectInspectionTargets(regs, '2026-05-10', none)).toEqual([]);
    });
});

describe('collectSentKeys', () => {
    const rows = [
        [new Date(), USER_ID, '港南 太郎', '2026-06-01', '試運転'],
        [new Date(), 'U' + 'b'.repeat(32), '金石 花子', '2026-07-01', '送信済'],
        [new Date(), 'U' + 'c'.repeat(32), '本町 次郎', '2026-08-01', '失敗：HTTP 400'],
    ];
    it('送信する のときは、試運転の記録を数えない（試運転で一覧に載せた方にも送る）', () => {
        const keys = gas.collectSentKeys(rows, '送信する');
        expect(keys.has(USER_ID + '|2026-06-01')).toBe(false);
        expect(keys.has('U' + 'b'.repeat(32) + '|2026-07-01')).toBe(true);
        // 送れなかった方は電話でフォローするので、翌日に送り直さない
        expect(keys.has('U' + 'c'.repeat(32) + '|2026-08-01')).toBe(true);
    });
    it('試運転 のときは、すべての記録を数える（同じ方を毎日メールに載せない）', () => {
        expect(gas.collectSentKeys(rows, '試運転').has(USER_ID + '|2026-06-01')).toBe(true);
    });
    it('点検の時期がシートの Date でも読める', () => {
        const keys = gas.collectSentKeys([[new Date(), USER_ID, '', new Date(2026, 5, 1), '送信済']], '送信する');
        expect(keys.has(USER_ID + '|2026-06-01')).toBe(true);
    });
});

describe('readInspectionMode', () => {
    it('設定に行が無ければ 止める', () => {
        expect(gas.readInspectionMode([['前日のお知らせ', '送信する', '']])).toBe('止める');
    });
    it('行があればその値、読めない値は 試運転', () => {
        expect(gas.readInspectionMode([['12ヶ月点検のお知らせ', '送信する', '']])).toBe('送信する');
        expect(gas.readInspectionMode([['１２ヶ月点検のお知らせ', '？', '']])).toBe('試運転');
    });
});

describe('buildInspectionMessage', () => {
    const target = { userId: USER_ID, name: '港南 太郎', carModel: 'N-BOX', plate: '1234', dueDate: '2026-06-01' };

    it('宛名・点検の時期（年月）・お車・割引・電話・停止の方法を含む', () => {
        const text = gas.buildInspectionMessage(target, '076-268-1788', '');
        expect(text).toContain('港南 太郎様');
        expect(text).toContain('2026年6月ごろ');
        expect(text).toContain('車種：N-BOX／ナンバー：1234');
        expect(text).toContain('点検実施割引 2,200円');
        expect(text).toContain('076-268-1788');
        expect(text).toContain('ブロック');
        expect(text).not.toContain('https://');
    });
    it('予約ページのURLがあれば、URLだけの行で入れる（LINEでリンクにするため）', () => {
        const text = gas.buildInspectionMessage(target, '076-268-1788', 'https://liff.line.me/abc');
        expect(text.split('\n')).toContain('https://liff.line.me/abc');
    });
    it('お名前もお車も無ければ「お客様」で、お車の行は出さない', () => {
        const text = gas.buildInspectionMessage({ ...target, name: '', carModel: '', plate: '' }, '076-268-1788', '');
        expect(text.startsWith('お客様\n')).toBe(true);
        expect(text).not.toContain('車種：');
    });
});

import { describe, expect, it } from 'vitest';
import { loadGas } from './loadGas';

const gas = loadGas(['rules.gs', 'messages.gs']);

/** テスト用の予約（Booking）を作る */
function b(overrides: Record<string, unknown> = {}) {
    return {
        row: 2,
        number: 'M-0001',
        date: '2026-12-10',
        start: 540,
        end: 570,
        works: ['オイル交換'],
        status: '予約済',
        userId: 'U' + 'a'.repeat(32),
        name: '港南 太郎',
        notifiedDate: null,
        ...overrides,
    };
}

/** テスト用の店舗メール入力を作る */
function mail(overrides: Record<string, unknown> = {}) {
    return {
        number: 'M-0001',
        date: '2026-12-10',
        start: 540,
        end: 570,
        works: ['オイル交換', 'タイヤ交換'],
        name: '港南 太郎',
        phone: '090-1234-5678',
        carModel: 'ワゴンR',
        plateLast4: '1234',
        note: '朝イチ希望',
        ...overrides,
    };
}

describe('messages.gs', () => {
    it('formatJpDate は曜日を日付そのものから求める', () => {
        expect(gas.formatJpDate('2026-12-10')).toBe('12月10日（木）');
        expect(gas.formatJpDate('2026-01-04')).toBe('1月4日（日）');
    });

    it('明日・予約済・userIdあり・未通知だけを選ぶ', () => {
        const ok = b({ row: 2 });
        const list = [ok, b({ row: 3, status: 'キャンセル' }), b({ row: 4, status: '来店済' }), b({ row: 5, userId: '' }),
            b({ row: 6, notifiedDate: '2026-12-10' }), b({ row: 7, date: '2026-12-11' }), b({ row: 8, notifiedDate: '2026-12-08' })];
        expect(gas.selectNoticeTargets(list, '2026-12-10').map((x: { row: number }) => x.row)).toEqual([2, 8]);
    });

    it('LINE userId の形でないものは対象外', () => {
        const list = [b({ row: 2, userId: 'abc' }), b({ row: 3, userId: 'U' + 'A'.repeat(32) }), b({ row: 4 })];
        expect(gas.selectNoticeTargets(list, '2026-12-10').map((x: { row: number }) => x.row)).toEqual([4]);
    });

    it('文面は初版のとおり', () => {
        const text = gas.buildNoticeMessage(b({ start: 540, works: ['オイル交換', 'タイヤ交換'] }), '076-268-1788');
        expect(text).toBe([
            '【明日のご予約のお知らせ】',
            '港南 太郎 様',
            '',
            '明日 12月10日（木）9:00〜 にご予約をいただいています。',
            '作業：オイル交換、タイヤ交換',
            '',
            'ご変更・キャンセルは、このトークかお電話（076-268-1788）でご連絡ください。',
            'ご来店をお待ちしております。',
            '港南自動車サービス',
        ].join('\n'));
    });

    it('文面に日時・作業・電話番号が入る', () => {
        const text = gas.buildNoticeMessage(b({ start: 540, works: ['オイル交換', 'タイヤ交換'], name: '港南 太郎' }), '076-268-1788');
        expect(text).toContain('港南 太郎 様');
        expect(text).toContain('明日 12月10日（木）9:00〜 にご予約');
        expect(text).toContain('作業：オイル交換、タイヤ交換');
        expect(text).toContain('076-268-1788');
    });

    it('店舗へのメール件名', () => {
        expect(gas.buildOwnerBookingMail(mail()).subject).toBe('【点検・整備の予約】12月10日（木）9:00〜 港南 太郎 様（M-0001）');
    });

    it('店舗へのメール本文に全項目と記録の一文が入る', () => {
        const body: string = gas.buildOwnerBookingMail(mail()).body;
        expect(body).toContain('受付番号：M-0001');
        expect(body).toContain('日時：12月10日（木）9:00〜9:30');
        expect(body).toContain('作業：オイル交換、タイヤ交換');
        expect(body).toContain('お名前：港南 太郎');
        expect(body).toContain('お電話番号：090-1234-5678');
        expect(body).toContain('車種：ワゴンR');
        expect(body).toContain('ナンバー下4桁：1234');
        expect(body).toContain('ご連絡事項：朝イチ希望');
        expect(body.trim().split('\n').pop()).toContain('予約一覧に記録しました');
    });

    it('ご連絡事項が空なら「なし」', () => {
        expect(gas.buildOwnerBookingMail(mail({ note: '  ' })).body).toContain('ご連絡事項：なし');
    });
});

import { describe, expect, it } from 'vitest';
import {
    buildOaMessageUrl,
    buildReceiptMessage,
    rejectMessage,
    removeClosedDays,
    validateMaintenanceInput,
} from './booking';

const menuNames = ['オイル交換', 'タイヤ交換', '12ヶ月点検'];
const input = {
    works: ['オイル交換'],
    date: '2026-12-10',
    start: '09:00',
    displayName: '港南 太郎',
    phone: '076-268-1788',
    carModel: 'N-BOX',
    plateLast4: '１２３４',
    note: '',
    consent: true,
};

describe('validateMaintenanceInput', () => {
    it('全角のナンバーを半角にして受け付ける', () => {
        const r = validateMaintenanceInput(input, menuNames);
        expect(r.ok && r.value.plateLast4).toBe('1234');
    });

    it('作業なし・メニューにない作業・同意なし・ナンバー3桁・電話番号の桁不足・名前に改行は弾く', () => {
        for (const bad of [
            { works: [] },
            { works: ['洗車'] },
            { consent: false },
            { plateLast4: '123' },
            { phone: '123' },
            { displayName: '港南\n太郎' },
        ]) {
            expect(validateMaintenanceInput({ ...input, ...bad }, menuNames).ok).toBe(false);
        }
    });

    it('重複した作業・11個以上の作業は弾く', () => {
        expect(validateMaintenanceInput({ ...input, works: ['オイル交換', 'オイル交換'] }, menuNames).ok).toBe(false);
        const many = Array.from({ length: 11 }, (_, i) => `作業${i}`);
        expect(validateMaintenanceInput({ ...input, works: many }, many).ok).toBe(false);
    });

    it('日付・時刻の形式が違うものは弾く', () => {
        expect(validateMaintenanceInput({ ...input, date: '2026/12/10' }, menuNames).ok).toBe(false);
        expect(validateMaintenanceInput({ ...input, start: '9:00' }, menuNames).ok).toBe(false);
    });

    it('前後の空白を除き、全角の電話番号を半角にする', () => {
        const r = validateMaintenanceInput(
            { ...input, displayName: '  港南 太郎 ', phone: '０７６－２６８－１７８８', works: [' オイル交換 '] },
            menuNames
        );
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.displayName).toBe('港南 太郎');
            expect(r.value.phone).toBe('076-268-1788');
            expect(r.value.works).toEqual(['オイル交換']);
        }
    });

    it('電話番号に数字とハイフン以外が含まれる・桁が多すぎるときは弾く', () => {
        expect(validateMaintenanceInput({ ...input, phone: '076(268)1788' }, menuNames).ok).toBe(false);
        expect(validateMaintenanceInput({ ...input, phone: '076268178812' }, menuNames).ok).toBe(false);
        expect(validateMaintenanceInput({ ...input, phone: '09012345678' }, menuNames).ok).toBe(true);
    });

    it('ご連絡事項は改行可・200文字まで', () => {
        expect(validateMaintenanceInput({ ...input, note: 'a\nb' }, menuNames).ok).toBe(true);
        expect(validateMaintenanceInput({ ...input, note: 'あ'.repeat(200) }, menuNames).ok).toBe(true);
        expect(validateMaintenanceInput({ ...input, note: 'あ'.repeat(201) }, menuNames).ok).toBe(false);
    });

    it('お名前・車種は必須で、車種に改行は不可', () => {
        expect(validateMaintenanceInput({ ...input, displayName: '  ' }, menuNames).ok).toBe(false);
        expect(validateMaintenanceInput({ ...input, carModel: '' }, menuNames).ok).toBe(false);
        expect(validateMaintenanceInput({ ...input, carModel: 'N-BOX\nカスタム' }, menuNames).ok).toBe(false);
    });
});

describe('removeClosedDays', () => {
    it('年間休日表の休業日を除く', () => {
        const days = [
            { date: '2026-12-10', starts: ['09:00'] },
            { date: '2026-12-13', starts: ['09:00'] },
        ];
        expect(removeClosedDays(days).map((d) => d.date)).toEqual(['2026-12-10']);
    });
});

describe('buildReceiptMessage', () => {
    it('控えの文面', () => {
        const r = validateMaintenanceInput({ ...input, works: ['オイル交換', 'タイヤ交換'] }, menuNames);
        if (!r.ok) throw new Error();
        expect(buildReceiptMessage({ ...r.value, start: '09:00', end: '10:00', bookingNumber: 'M-0001' })).toBe(
            '【点検・整備のご予約】受付番号 M-0001\n日時：12月10日（木）9:00〜10:00\n作業：オイル交換、タイヤ交換\nお名前：港南 太郎\n車種：N-BOX（ナンバー 1234）\n※このまま送信してください（ご予約内容の控えになります）'
        );
    });
});

describe('buildOaMessageUrl', () => {
    it('トーク画面のURLを作る', () => {
        expect(buildOaMessageUrl('@abc', 'a b\nc')).toBe(
            'https://line.me/R/oaMessage/%40abc/?a%20b%0Ac'
        );
    });
});

describe('rejectMessage', () => {
    it('拒否理由の文言（電話番号を差し込む）', () => {
        expect(rejectMessage('slot_unavailable', '076-1')).toBe(
            'その時間は先に埋まりました。お手数ですが、別の時間をお選びください。'
        );
        expect(rejectMessage('invalid_work', '076-1')).toBe(
            '作業メニューが変わりました。お手数ですが、作業を選び直してください。'
        );
        expect(rejectMessage('outside_window', '076-1')).toBe(
            '受付期間外の日付です。お手数ですが、日付を選び直してください。'
        );
        expect(rejectMessage('user_limit', '076-1')).toBe(
            'お一人さまがお持ちいただけるご予約の数の上限に達しています。お電話（076-1）かLINEのチャットでご相談ください。'
        );
        expect(rejectMessage('bad_request', '076-1')).toBe(
            '受付処理でエラーが発生しました。お手数ですが、お電話（076-1）でご予約ください。'
        );
    });
});

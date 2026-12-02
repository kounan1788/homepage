import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = 'U' + '1'.repeat(32);
const TEL = '076-268-1788';

/** テストごとに送信元IPを変える（連投制限がテスト間で効かないように） */
let clientIp = '';
vi.mock('next/headers', () => ({
    headers: () => new Headers({ 'x-forwarded-for': clientIp }),
}));

const verifyLineUserId = vi.fn();
vi.mock('@/lib/line/verifyLineUserId', () => ({
    verifyLineUserId: (...args: unknown[]) => verifyLineUserId(...args),
}));

const { getMaintenanceMenu, getMaintenanceAvailability, requestMaintenanceBooking } = await import(
    './maintenanceBooking'
);

/** GASの応答。type ごとに返し分ける（null なら通信失敗として扱う） */
const gasReplies: { menu: unknown; availability: unknown; book: unknown } = {
    menu: null,
    availability: null,
    book: null,
};

/** fetch に渡された本文（JSON）の記録 */
let fetchBodies: Array<Record<string, unknown>> = [];

/** type が 'book' の呼び出しだけを取り出す */
function bookCalls() {
    return fetchBodies.filter((b) => b.type === 'book');
}

const form = {
    idToken: 'token',
    works: ['オイル交換'],
    date: '2026-12-10',
    start: '09:00',
    displayName: '港南 太郎',
    phone: '090-1234-5678',
    carModel: 'N-BOX',
    plateLast4: '1234',
    note: '',
    consent: true,
};

let ipCounter = 0;

beforeEach(() => {
    ipCounter += 1;
    clientIp = `203.0.113.${ipCounter}`;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z')); // 日本時間 2026-11-30 12:00
    vi.stubEnv('MAINTENANCE_GAS_URL', 'https://script.example/exec');
    vi.stubEnv('MAINTENANCE_GAS_SECRET', 'secret');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    verifyLineUserId.mockResolvedValue({ ok: true, userId: USER_ID });
    gasReplies.menu = { ok: true, menu: [{ name: 'オイル交換', minutes: 30 }, { name: 'タイヤ交換', minutes: 30 }] };
    gasReplies.availability = { ok: true, days: [] };
    gasReplies.book = { ok: true, bookingNumber: 'M-0001', end: '09:30' };
    fetchBodies = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: { body: string }) => {
            const body = JSON.parse(init.body) as Record<string, unknown>;
            fetchBodies.push(body);
            const reply = gasReplies[body.type as keyof typeof gasReplies];
            return new Response(JSON.stringify(reply));
        })
    );
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('requestMaintenanceBooking', () => {
    it('ハニーポットなら成功を装い、予約を送らない', async () => {
        const result = await requestMaintenanceBooking({ ...form, website: 'http://spam.example' });
        expect(result).toEqual({ success: true, bookingNumber: '', end: '' });
        expect(fetchBodies).toHaveLength(0);
    });

    it('入力が不正なら GAS に予約を送らない', async () => {
        const result = await requestMaintenanceBooking({ ...form, plateLast4: '12' });
        expect(result).toEqual({ success: false, error: 'ナンバーは数字4桁で入力してください。' });
        expect(bookCalls()).toHaveLength(0);
    });

    it('メニューが取れなければ bad_request の文言で、予約を送らない', async () => {
        gasReplies.menu = { ok: false, code: 'bad_request' };
        const result = await requestMaintenanceBooking(form);
        expect(result).toEqual({
            success: false,
            error: `受付処理でエラーが発生しました。お手数ですが、お電話（${TEL}）でご予約ください。`,
        });
        expect(bookCalls()).toHaveLength(0);
    });

    it('休業日（2026-12-13）は GAS に予約を送らず outside_window', async () => {
        const result = await requestMaintenanceBooking({ ...form, date: '2026-12-13' });
        expect(result).toEqual({
            success: false,
            code: 'outside_window',
            error: '受付期間外の日付です。お手数ですが、日付を選び直してください。',
        });
        expect(bookCalls()).toHaveLength(0);
    });

    it('同じIPから60秒以内の2回目は弾く', async () => {
        const first = await requestMaintenanceBooking(form);
        expect(first.success).toBe(true);
        const second = await requestMaintenanceBooking(form);
        expect(second).toEqual({
            success: false,
            error: '送信間隔が短すぎます。1分ほどおいてからお試しください。',
        });
        expect(bookCalls()).toHaveLength(1);
    });

    it('slot_unavailable の直後は、60秒以内でも選び直した再送信が GAS に届く', async () => {
        gasReplies.book = { ok: false, code: 'slot_unavailable' };
        const first = await requestMaintenanceBooking(form);
        expect(first).toMatchObject({ success: false, code: 'slot_unavailable' });
        gasReplies.book = { ok: true, bookingNumber: 'M-0002', end: '10:00' };
        const second = await requestMaintenanceBooking({ ...form, start: '09:30' });
        expect(second).toEqual({ success: true, bookingNumber: 'M-0002', end: '10:00' });
        expect(bookCalls()).toHaveLength(2);
    });

    it('成功の直後は、60秒以内の再送信を弾く', async () => {
        const first = await requestMaintenanceBooking(form);
        expect(first.success).toBe(true);
        const second = await requestMaintenanceBooking(form);
        expect(second).toMatchObject({ success: false, error: '送信間隔が短すぎます。1分ほどおいてからお試しください。' });
        expect(bookCalls()).toHaveLength(1);
    });

    it('LINEの検証に失敗したら予約を送らない', async () => {
        verifyLineUserId.mockResolvedValue({ ok: false, error: 'LINEの認証を確認できませんでした。' });
        const result = await requestMaintenanceBooking(form);
        expect(result).toEqual({ success: false, error: 'LINEの認証を確認できませんでした。' });
        expect(bookCalls()).toHaveLength(0);
    });

    it('GASへは検証済みの userId と合言葉を送る（クライアントの値は使わない）', async () => {
        await requestMaintenanceBooking({ ...form, userId: 'Uevil' } as never);
        const calls = bookCalls();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
            secret: 'secret',
            type: 'book',
            userId: USER_ID,
            works: ['オイル交換'],
            date: '2026-12-10',
            start: '09:00',
        });
        expect(JSON.stringify(calls[0])).not.toContain('Uevil');
        expect(calls[0]).not.toHaveProperty('idToken');
    });

    it('先に埋まっていたら slot_unavailable の文言と code を返す', async () => {
        gasReplies.book = { ok: false, code: 'slot_unavailable' };
        expect(await requestMaintenanceBooking(form)).toEqual({
            success: false,
            code: 'slot_unavailable',
            error: 'その時間は先に埋まりました。お手数ですが、別の時間をお選びください。',
        });
    });

    it('知らない code は bad_request として扱う', async () => {
        gasReplies.book = { ok: false, code: 'weird' };
        const result = await requestMaintenanceBooking(form);
        expect(result).toMatchObject({ success: false, code: 'bad_request' });
    });

    it('成功なら受付番号と終了時刻を返す', async () => {
        gasReplies.book = { ok: true, bookingNumber: 'M-0001', end: '09:30' };
        expect(await requestMaintenanceBooking(form)).toEqual({
            success: true,
            bookingNumber: 'M-0001',
            end: '09:30',
        });
    });

    it('成功でも受付番号が空なら bad_request', async () => {
        gasReplies.book = { ok: true, bookingNumber: '', end: '09:30' };
        const result = await requestMaintenanceBooking(form);
        expect(result).toMatchObject({ success: false, code: 'bad_request' });
    });

    it('GASの応答が無いときだけ、LINEのチャットで予約を確かめる案内を足す（長めの待ち時間で呼ぶ）', async () => {
        const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
        gasReplies.book = null;
        const result = await requestMaintenanceBooking(form);
        expect(result).toMatchObject({ success: false, code: 'bad_request' });
        expect(result.success === false && result.error).toContain('念のため、LINEのチャットで予約が入っているかご確認ください。');
        expect(timeoutSpy).toHaveBeenCalledWith(25 * 1000);

        // 理由がはっきりしている断りには足さない
        clientIp = '198.51.100.1';
        gasReplies.book = { ok: false, code: 'slot_unavailable' };
        const rejected = await requestMaintenanceBooking(form);
        expect(rejected.success === false && rejected.error).not.toContain('LINEのチャット');
    });

    it('環境変数が未設定なら GAS を呼ばずにエラー', async () => {
        vi.stubEnv('MAINTENANCE_GAS_URL', '');
        const result = await requestMaintenanceBooking(form);
        expect(result.success).toBe(false);
        expect(fetchBodies).toHaveLength(0);
    });
});

describe('getMaintenanceMenu', () => {
    it('不正な項目を捨てて返す', async () => {
        gasReplies.menu = {
            ok: true,
            menu: [{ name: 'オイル交換', minutes: 30 }, { name: 1, minutes: 30 }, { name: 'x' }, null],
        };
        expect(await getMaintenanceMenu()).toEqual({ ok: true, menu: [{ name: 'オイル交換', minutes: 30 }] });
    });

    it('失敗・空なら bad_request の文言', async () => {
        const error = `受付処理でエラーが発生しました。お手数ですが、お電話（${TEL}）でご予約ください。`;
        gasReplies.menu = { ok: true, menu: [] };
        expect(await getMaintenanceMenu()).toEqual({ ok: false, error });
        gasReplies.menu = null;
        expect(await getMaintenanceMenu()).toEqual({ ok: false, error });
    });
});

describe('getMaintenanceAvailability', () => {
    it('空き枠は休業日を除いて返す', async () => {
        gasReplies.availability = {
            ok: true,
            days: [
                { date: '2026-12-10', starts: ['09:00'] },
                { date: '2026-12-13', starts: ['09:00'] },
            ],
        };
        expect(await getMaintenanceAvailability(['オイル交換'])).toEqual({
            ok: true,
            days: [{ date: '2026-12-10', starts: ['09:00'] }],
        });
    });

    it('空き枠の作業が不正（空・文字列以外・11個）なら GAS を呼ばない', async () => {
        const error = '作業を選び直してください。';
        expect(await getMaintenanceAvailability([])).toEqual({ ok: false, error });
        expect(await getMaintenanceAvailability([1] as never)).toEqual({ ok: false, error });
        expect(await getMaintenanceAvailability('x' as never)).toEqual({ ok: false, error });
        const eleven = Array.from({ length: 11 }, (_, i) => `作業${i}`);
        expect(await getMaintenanceAvailability(eleven)).toEqual({ ok: false, error });
        expect(fetchBodies).toHaveLength(0);
    });

    it('GASが既知の code で断ったら文言と code を返す', async () => {
        gasReplies.availability = { ok: false, code: 'invalid_work' };
        expect(await getMaintenanceAvailability(['オイル交換'])).toEqual({
            ok: false,
            code: 'invalid_work',
            error: '作業メニューが変わりました。お手数ですが、作業を選び直してください。',
        });
    });

    it('不正な日の項目は捨てる', async () => {
        gasReplies.availability = {
            ok: true,
            days: [{ date: '2026-12-10', starts: ['09:00'] }, { date: 5, starts: [] }, { date: '2026-12-11', starts: [1] }],
        };
        expect(await getMaintenanceAvailability(['オイル交換'])).toEqual({
            ok: true,
            days: [{ date: '2026-12-10', starts: ['09:00'] }],
        });
    });
});

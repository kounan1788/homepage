'use server';

import { headers } from 'next/headers';
import { isClosedDay } from '@/lib/businessDays';
import { TEL } from '@/lib/chatFlow';
import { verifyLineUserId } from '@/lib/line/verifyLineUserId';
import { removeClosedDays, rejectMessage, validateMaintenanceInput, type MaintenanceBookingInput } from '@/lib/maintenanceBooking/booking';
import { MAINTENANCE_LIMITS } from '@/lib/maintenanceBooking/config';
import { callMaintenanceGas } from '@/lib/maintenanceBooking/gasClient';
import type { AvailabilityDay, BookingRejectCode, MenuItem } from '@/lib/maintenanceBooking/types';

/**
 * 点検・整備予約のサーバー処理（メニュー取得・空き枠取得・予約の申込）。
 *
 * 記録・店舗へのメール・受付番号の採番はGAS側で行う。ここは入力を検証し、
 * LINEで本人を確かめ、合言葉を付けてGASへ渡すだけ。
 * GASのURLと合言葉はサーバー側（gasClient.ts）の外へは一切出さない。
 */

export type MaintenanceBookingFormData = MaintenanceBookingInput & {
    /**
     * liff.getIDToken() のIDトークン。
     * userId を直接受け取らないのは、誰でもこの処理を呼べるため
     */
    idToken: string;
    /**
     * ハニーポット。画面には出ない項目なので、人が入力することはない。
     * 値が入っていたらボットとみなす。
     */
    website?: string;
};

type MenuResult = { ok: true; menu: MenuItem[] } | { ok: false; error: string };
type AvailabilityResult = { ok: true; days: AvailabilityDay[] } | { ok: false; error: string; code?: BookingRejectCode };
type BookingResult =
    | { success: true; bookingNumber: string; end: string }
    | { success: false; error: string; code?: BookingRejectCode };

const REJECT_CODES: readonly string[] = ['invalid_work', 'outside_window', 'slot_unavailable', 'user_limit', 'bad_request'];

/** 予約の書き込み（book）だけ、GASの順番待ちを見込んで長めに待つ。Server Action の上限（page.tsx の maxDuration 30秒）より短くする */
const BOOK_TIMEOUT_MS = 25 * 1000;

/** 同一IPからの連続送信を抑える間隔 */
const RATE_LIMIT_INTERVAL_MS = 60 * 1000;

/**
 * IPごとの最終送信時刻。
 * サーバーレスではインスタンスごとに独立するため完全な制限にはならないが、
 * 単一インスタンスへの連投は確実に止められる。
 */
const lastSubmittedAt = new Map<string, number>();

/** 送信元IPを取り出す。プロキシ経由なので x-forwarded-for の先頭を使う */
function getClientIp(): string {
    const headerList = headers();
    const forwarded = headerList.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim();
    return headerList.get('x-real-ip') ?? 'unknown';
}

/** 前回送信から60秒経っていなければ true。あわせて古い記録を捨てる */
function isRateLimited(ip: string): boolean {
    const now = Date.now();

    for (const [key, time] of lastSubmittedAt) {
        if (now - time >= RATE_LIMIT_INTERVAL_MS) lastSubmittedAt.delete(key);
    }

    const previous = lastSubmittedAt.get(ip);
    if (previous !== undefined && now - previous < RATE_LIMIT_INTERVAL_MS) return true;

    lastSubmittedAt.set(ip, now);
    return false;
}

/** GASが返した理由コードを検証し、知らない値は 'bad_request' にする */
function toRejectCode(value: unknown): BookingRejectCode {
    return typeof value === 'string' && REJECT_CODES.includes(value) ? (value as BookingRejectCode) : 'bad_request';
}

/**
 * 作業メニューを取得する。ホームページで選べる作業だけがGASから返る。
 */
export async function getMaintenanceMenu(): Promise<MenuResult> {
    const body = await callMaintenanceGas({ type: 'menu' }, 'getMaintenanceMenu');
    const failure = { ok: false, error: rejectMessage('bad_request', TEL) } as const;
    if (!body || body.ok !== true || !Array.isArray(body.menu)) return failure;

    const menu: MenuItem[] = [];
    for (const item of body.menu as unknown[]) {
        if (item === null || typeof item !== 'object') continue;
        const { name, minutes } = item as Record<string, unknown>;
        if (typeof name === 'string' && typeof minutes === 'number') menu.push({ name, minutes });
    }
    return menu.length > 0 ? { ok: true, menu } : failure;
}

/**
 * 選んだ作業に必要な時間の空き枠を取得する。休業日は除く。
 *
 * @param works 選んだ作業名
 */
export async function getMaintenanceAvailability(works: string[]): Promise<AvailabilityResult> {
    if (
        !Array.isArray(works) ||
        works.length === 0 ||
        works.length > MAINTENANCE_LIMITS.works ||
        works.some((w) => typeof w !== 'string')
    ) {
        return { ok: false, error: '作業を選び直してください。' };
    }

    const body = await callMaintenanceGas({ type: 'availability', works }, 'getMaintenanceAvailability');
    if (!body) return { ok: false, error: rejectMessage('bad_request', TEL) };
    if (body.ok !== true) {
        const code = toRejectCode(body.code);
        return { ok: false, error: rejectMessage(code, TEL), code };
    }
    if (!Array.isArray(body.days)) return { ok: false, error: rejectMessage('bad_request', TEL) };

    const days: AvailabilityDay[] = [];
    for (const item of body.days as unknown[]) {
        if (item === null || typeof item !== 'object') continue;
        const { date, starts } = item as Record<string, unknown>;
        if (typeof date === 'string' && Array.isArray(starts) && starts.every((s) => typeof s === 'string')) {
            days.push({ date, starts: starts as string[] });
        }
    }
    return { ok: true, days: removeClosedDays(days) };
}

/**
 * 点検・整備の予約を申し込む。
 *
 * @param form フォームの入力とLINEのIDトークン
 */
export async function requestMaintenanceBooking(form: MaintenanceBookingFormData): Promise<BookingResult> {
    // 1. ハニーポット。成功を装ってGASへは送らない
    if (form.website) return { success: true, bookingNumber: '', end: '' };

    // 2. 最新のメニューで入力を検証する
    const menu = await getMaintenanceMenu();
    if (!menu.ok) return { success: false, error: menu.error };
    const validated = validateMaintenanceInput(form, menu.menu.map((m) => m.name));
    if (!validated.ok) return { success: false, error: validated.error };
    const value = validated.value;

    // 3. 休業日は受け付けない
    const [y, m, d] = value.date.split('-').map(Number);
    if (isClosedDay(y, m - 1, d)) {
        return { success: false, error: rejectMessage('outside_window', TEL), code: 'outside_window' };
    }

    // 4. 同一IPの連投を止める
    const clientIp = getClientIp();
    if (isRateLimited(clientIp)) {
        return { success: false, error: '送信間隔が短すぎます。1分ほどおいてからお試しください。' };
    }

    // 5. LINEで本人を確かめる
    const verified = await verifyLineUserId(form.idToken, 'requestMaintenanceBooking');
    if (!verified.ok) return { success: false, error: verified.error };

    // 6. GASへ予約を渡す（検証済みの値だけを送り、クライアントの値は混ぜない）
    const body = await callMaintenanceGas(
        {
            type: 'book',
            userId: verified.userId,
            works: value.works,
            date: value.date,
            start: value.start,
            displayName: value.displayName,
            phone: value.phone,
            carModel: value.carModel,
            plateLast4: value.plateLast4,
            note: value.note,
        },
        'requestMaintenanceBooking',
        BOOK_TIMEOUT_MS
    );
    const badRequest = {
        success: false,
        error: rejectMessage('bad_request', TEL),
        code: 'bad_request',
    } as const;
    // 応答が無い・読めないときは、GAS側で予約が保存された可能性がある。お客様に確かめてもらう
    const unconfirmed = {
        ...badRequest,
        error: `${badRequest.error}念のため、LINEのチャットで予約が入っているかご確認ください。`,
    } as const;
    if (!body) return unconfirmed;

    if (body.ok === true) {
        if (typeof body.bookingNumber === 'string' && body.bookingNumber !== '' && typeof body.end === 'string') {
            return { success: true, bookingNumber: body.bookingNumber, end: body.end };
        }
        return unconfirmed;
    }

    const code = toRejectCode(body.code);
    // 時間・日付・作業を選び直せば通る断り方は、直後の再送信を妨げないよう記録を消す
    if (code === 'slot_unavailable' || code === 'outside_window' || code === 'invalid_work') {
        lastSubmittedAt.delete(clientIp);
    }
    return { success: false, error: rejectMessage(code, TEL), code };
}

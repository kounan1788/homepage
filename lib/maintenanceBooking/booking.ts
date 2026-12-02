/**
 * 点検・整備予約の入力検証・休業日の除外・控えの文面・拒否理由の文言。
 */

import { isClosedDay } from '@/lib/businessDays';
import { MAINTENANCE_LIMITS } from './config';
import { formatJpDate, formatStart } from './dates';
import type { AvailabilityDay, BookingRejectCode } from './types';

/** フォームから受け取る入力（未検証） */
export type MaintenanceBookingInput = {
    works: string[];
    date: string;
    start: string;
    displayName: string;
    phone: string;
    carModel: string;
    plateLast4: string;
    note: string;
    consent: boolean;
};

/** 検証済みの入力。文字列は前後の空白を除き、電話番号とナンバーは半角にしてある */
export type ValidMaintenanceBooking = MaintenanceBookingInput;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const LINE_BREAK = /[\r\n]/;

/** 全角の数字・英字・ハイフンを半角にして、前後の空白を除く */
function toHalfWidth(value: string): string {
    return value.normalize('NFKC').trim();
}

/**
 * 入力を検証して、整えた値を返す。最初に見つかった問題だけをお客様向けの文で返す。
 *
 * @param input フォームの入力
 * @param menuNames 現在選べる作業名（ここにない作業は受け付けない）
 */
export function validateMaintenanceInput(
    input: MaintenanceBookingInput,
    menuNames: string[]
): { ok: true; value: ValidMaintenanceBooking } | { ok: false; error: string } {
    const works = Array.isArray(input.works) ? input.works.map((w) => String(w).trim()) : [];
    if (works.length === 0) {
        return { ok: false, error: '作業を1つ以上お選びください。' };
    }
    if (works.length > MAINTENANCE_LIMITS.works) {
        return { ok: false, error: `作業は${MAINTENANCE_LIMITS.works}個までお選びください。` };
    }
    if (new Set(works).size !== works.length) {
        return { ok: false, error: '同じ作業が重複しています。選び直してください。' };
    }
    const names = menuNames.map((n) => n.trim());
    if (works.some((w) => !names.includes(w))) {
        return { ok: false, error: '選べない作業が含まれています。作業を選び直してください。' };
    }

    const date = String(input.date ?? '').trim();
    if (!DATE_PATTERN.test(date)) {
        return { ok: false, error: '日付をお選びください。' };
    }
    const start = String(input.start ?? '').trim();
    if (!TIME_PATTERN.test(start)) {
        return { ok: false, error: '時間をお選びください。' };
    }

    const displayName = String(input.displayName ?? '').trim();
    if (!displayName) {
        return { ok: false, error: 'お名前を入力してください。' };
    }
    if (LINE_BREAK.test(displayName)) {
        return { ok: false, error: 'お名前に改行は入れないでください。' };
    }
    if (displayName.length > MAINTENANCE_LIMITS.displayName) {
        return { ok: false, error: `お名前は${MAINTENANCE_LIMITS.displayName}文字以内で入力してください。` };
    }

    const phone = toHalfWidth(String(input.phone ?? ''));
    const phoneDigits = phone.replace(/-/g, '');
    if (!/^[0-9-]+$/.test(phone) || !/^\d{10,11}$/.test(phoneDigits)) {
        return { ok: false, error: 'お電話番号は数字とハイフンで、10〜11桁で入力してください。' };
    }
    if (phone.length > MAINTENANCE_LIMITS.phone) {
        return { ok: false, error: 'お電話番号が長すぎます。確認してください。' };
    }

    const carModel = String(input.carModel ?? '').trim();
    if (!carModel) {
        return { ok: false, error: '車種を入力してください。' };
    }
    if (LINE_BREAK.test(carModel)) {
        return { ok: false, error: '車種に改行は入れないでください。' };
    }
    if (carModel.length > MAINTENANCE_LIMITS.carModel) {
        return { ok: false, error: `車種は${MAINTENANCE_LIMITS.carModel}文字以内で入力してください。` };
    }

    const plateLast4 = toHalfWidth(String(input.plateLast4 ?? ''));
    if (!/^\d{4}$/.test(plateLast4)) {
        return { ok: false, error: 'ナンバーは数字4桁で入力してください。' };
    }

    const note = String(input.note ?? '').trim();
    if (note.length > MAINTENANCE_LIMITS.note) {
        return { ok: false, error: `ご連絡事項は${MAINTENANCE_LIMITS.note}文字以内で入力してください。` };
    }

    if (input.consent !== true) {
        return { ok: false, error: 'ご予約内容の取り扱いへの同意にチェックを入れてください。' };
    }

    return { ok: true, value: { works, date, start, displayName, phone, carModel, plateLast4, note, consent: true } };
}

/**
 * 年間休日表で休業日の日を除く。入力の順番は保つ。
 */
export function removeClosedDays(days: AvailabilityDay[]): AvailabilityDay[] {
    return days.filter((d) => {
        const [y, m, day] = d.date.split('-').map(Number);
        return !isClosedDay(y, m - 1, day);
    });
}

/**
 * 予約確定後にお客様がトーク画面へ送る「控え」の文面。
 */
export function buildReceiptMessage(b: ValidMaintenanceBooking & { bookingNumber: string; end: string }): string {
    return [
        `【点検・整備のご予約】受付番号 ${b.bookingNumber}`,
        `日時：${formatJpDate(b.date)}${formatStart(b.start)}〜${formatStart(b.end)}`,
        `作業：${b.works.join('、')}`,
        `お名前：${b.displayName}`,
        `車種：${b.carModel}（ナンバー ${b.plateLast4}）`,
        '※このまま送信してください（ご予約内容の控えになります）',
    ].join('\n');
}

/**
 * 公式アカウントのトーク画面を、文面を入れた状態で開くURL。
 */
export function buildOaMessageUrl(basicId: string, text: string): string {
    return `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/?${encodeURIComponent(text)}`;
}

/**
 * GASが予約を断った理由を、お客様向けの文にする。
 *
 * @param code GASが返した理由コード
 * @param tel 案内する電話番号
 */
export function rejectMessage(code: BookingRejectCode, tel: string): string {
    switch (code) {
        case 'slot_unavailable':
            return 'その時間は先に埋まりました。お手数ですが、別の時間をお選びください。';
        case 'invalid_work':
            return '作業メニューが変わりました。お手数ですが、作業を選び直してください。';
        case 'outside_window':
            return '受付期間外の日付です。お手数ですが、日付を選び直してください。';
        case 'user_limit':
            return `お一人さまがお持ちいただけるご予約の数の上限に達しています。お電話（${tel}）かLINEのチャットでご相談ください。`;
        case 'bad_request':
        default:
            return `受付処理でエラーが発生しました。お手数ですが、お電話（${tel}）でご予約ください。`;
    }
}

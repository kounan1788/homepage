/**
 * 点検・整備予約の設定値。
 */

/** 予約ページを公開するか。環境変数で切り替える（公開前は false のまま） */
export const MAINTENANCE_BOOKING_PUBLISHED = process.env.NEXT_PUBLIC_MAINTENANCE_BOOKING_ENABLED === 'true';

/** 入力欄の文字数などの上限（サイト側の入力検証で使う。GAS側には文字数の上限チェックはない） */
export const MAINTENANCE_LIMITS = {
    displayName: 100,
    phone: 20,
    carModel: 50,
    note: 200,
    works: 10,
} as const;

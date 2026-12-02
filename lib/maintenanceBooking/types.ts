/**
 * サイトとGASのやりとりで使う型。
 */

/** 作業メニュー1件（所要時間は分） */
export type MenuItem = { name: string; minutes: number };

/** 1日分の空き状況。starts は空き枠の開始時刻（'HH:MM'）。空きなしの日は空配列 */
export type AvailabilityDay = { date: string; starts: string[] };

/** GASが予約を断るときの理由コード */
export type BookingRejectCode =
    | 'invalid_work'
    | 'outside_window'
    | 'slot_unavailable'
    | 'user_limit'
    | 'bad_request';

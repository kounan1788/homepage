/**
 * 日付・時刻の扱い。常に日本時間（JST、UTC+9固定）で考える。
 * サーバーやブラウザのタイムゾーンに左右されないよう、UTCの計算だけで済ませる。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 日本時間の今日を 'YYYY-MM-DD' で返す。
 *
 * @param now 基準の時刻（テスト用。省略すると現在時刻）
 */
export function todayInJst(now: Date = new Date()): string {
    return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 'YYYY-MM-DD' を '12月10日（木）' の形にする。
 */
export function formatJpDate(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${m}月${d}日（${weekday}）`;
}

/**
 * 'HH:MM' の先頭のゼロを除く。'09:00' → '9:00'、'10:30' → '10:30'
 */
export function formatStart(hm: string): string {
    const [h, min] = hm.split(':');
    return `${Number(h)}:${min}`;
}

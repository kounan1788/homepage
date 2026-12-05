'use client';

/**
 * 車検ページ（/shaken）に置く、車検予約ページ（/shaken/reserve）への入口。
 *
 * 今日から7日分の受け入れ状況（〇・△・×）を先に見せ、ここから予約できることを伝える。
 * カレンダーが非公開のとき、または空き状況を読み込めないときは、並びを出さずボタンだけにする。
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import ArrowRight from '@/components/ArrowRight';
import { SHAKEN_CALENDAR_PUBLISHED } from '@/lib/shakenCalendar/config';
import {
    STATUS_SYMBOL,
    type AvailabilityDay,
    type AvailabilityResponse,
    type AvailabilityStatus,
} from '@/lib/shakenCalendar/availability';
import { dayOfWeek, parseDateStr, todayInJapan } from '@/lib/shakenCalendar/dateUtils';

/** 並べる日数 */
const DAYS_TO_SHOW = 7;

/** 曜日名（Date の getDay() の並び：0=日曜） */
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** ステータスごとの記号の色と読み上げ用の言葉（カレンダー本体と同じ色・言葉） */
const STATUS_VIEW: Record<AvailabilityStatus, { label: string; symbolClass: string }> = {
    available: { label: '受付可能', symbolClass: 'text-green-700' },
    call: { label: '電話で確認', symbolClass: 'text-orange-700' },
    unavailable: { label: '受付不可', symbolClass: 'text-red-600' },
};

/** 読み込みの状態。days が null の間は読み込み中 */
type StripState = { days: AvailabilityDay[] | null; failed: boolean };

export default function ShakenReserveEntry() {
    const [strip, setStrip] = useState<StripState>({ days: null, failed: false });

    // マウント後に今日から7日分を読み込む（日本時間の今日はブラウザ側で決める）
    useEffect(() => {
        if (!SHAKEN_CALENDAR_PUBLISHED) return;
        const today = todayInJapan();
        const controller = new AbortController();
        fetch('/api/shaken-availability', { cache: 'no-store', signal: controller.signal })
            .then((res) => res.json())
            .then((json: AvailabilityResponse) => {
                // 取得失敗時の代替データ（休業日以外が△）は空き状況として見せない
                if (json?.source === 'error' || !Array.isArray(json?.days)) {
                    setStrip({ days: null, failed: true });
                    return;
                }
                const days = json.days.filter((d) => d.date >= today).slice(0, DAYS_TO_SHOW);
                setStrip(days.length > 0 ? { days, failed: false } : { days: null, failed: true });
            })
            .catch((error: unknown) => {
                if (error instanceof DOMException && error.name === 'AbortError') return;
                setStrip({ days: null, failed: true });
            });
        return () => controller.abort();
    }, []);

    const showStrip = SHAKEN_CALENDAR_PUBLISHED && !strip.failed;

    return (
        <section id="reserve" className="border-t border-gray-200 bg-white py-12 md:py-16">
            <div className="container">
                {/* カード全体を押せるように、リンクの当たり判定（after）をカードいっぱいに広げる */}
                <div className="relative grid gap-6 rounded-2xl border-2 border-teal-700 bg-mint-50 p-5 transition-colors duration-200 hover:bg-mint-100 md:grid-cols-[1fr_auto] md:items-end md:gap-x-10 md:p-8">
                    <div>
                        <h2 className="text-[24px] font-bold leading-tight text-gray-900 md:text-[30px]">
                            車検・12ヶ月点検のご予約
                        </h2>
                        <p className="mt-3 max-w-xl text-base leading-relaxed text-gray-700">
                            {showStrip
                                ? '今日から7日間の受け入れ状況です。〇の日は、そのままご予約いただけます。'
                                : '空き状況の確認とご予約は、予約ページから承ります。'}
                        </p>
                    </div>

                    {/* スマホでは並びの下、PCでは見出しの右に置く */}
                    <Link
                        href="/shaken/reserve"
                        className="group order-last flex min-h-16 items-center justify-between gap-6 rounded-xl bg-teal-700 px-6 py-4 text-lg font-bold text-white transition-[background-color,transform] duration-200 after:absolute after:inset-0 after:rounded-2xl after:content-[''] hover:bg-teal-600 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-teal-700/40 active:scale-[0.98] md:order-none md:min-w-[320px]"
                    >
                        {/* スマホで2行になるとき「こちらから」の途中で折り返さない */}
                        <span>
                            車検・点検の予約は<span className="whitespace-nowrap">こちらから</span>
                        </span>
                        <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                    </Link>

                    {showStrip && (
                        <div className="md:col-span-2">
                            <ol className="grid grid-cols-7 gap-1.5 md:gap-3" aria-busy={strip.days === null}>
                                {strip.days === null
                                    ? Array.from({ length: DAYS_TO_SHOW }, (_, i) => (
                                          <li
                                              key={i}
                                              className="h-[92px] rounded-xl border border-gray-200 bg-white/60 md:h-[104px]"
                                              aria-hidden="true"
                                          />
                                      ))
                                    : strip.days.map((day, i) => (
                                          <DayCell key={day.date} day={day} isToday={i === 0} />
                                      ))}
                            </ol>
                            <p className="mt-3 text-sm text-gray-700">
                                <span className="font-bold text-green-700">〇</span> 受付可能
                                <span className="ml-4 font-bold text-orange-700">△</span> 電話で確認
                                <span className="ml-4 font-bold text-red-600">×</span> 受付不可
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </section>
    );
}

/** 1日分のマス。日付・曜日・記号を縦に並べる */
function DayCell({ day, isToday }: { day: AvailabilityDay; isToday: boolean }) {
    const { month, day: date } = parseDateStr(day.date);
    const weekday = WEEKDAYS[dayOfWeek(day.date)];
    const isClosed = day.reason === 'closed';
    const view = STATUS_VIEW[day.status];
    const statusLabel = isClosed ? '定休日' : view.label;

    return (
        <li
            className={`flex h-[92px] flex-col items-center justify-center rounded-xl border md:h-[104px] ${
                isClosed ? 'border-gray-200 bg-gray-100' : 'border-gray-200 bg-white'
            } ${isToday ? 'ring-2 ring-teal-700 ring-offset-1 ring-offset-mint-50' : ''}`}
        >
            <span className="sr-only">
                {month}月{date}日（{weekday}）{isToday ? '今日' : ''} {statusLabel}
            </span>
            <span className="u-num text-[11px] text-gray-600 md:text-sm" aria-hidden="true">
                {isToday ? '今日' : `${month}/${date}`}
            </span>
            <span className="text-xs text-gray-600 md:text-sm" aria-hidden="true">
                {weekday}
            </span>
            <span
                className={`mt-1 font-bold leading-none ${
                    isClosed ? 'text-base text-gray-600 md:text-lg' : `text-2xl md:text-3xl ${view.symbolClass}`
                }`}
                aria-hidden="true"
            >
                {isClosed ? '休' : STATUS_SYMBOL[day.status]}
            </span>
        </li>
    );
}

'use client';

import { useEffect, useRef } from 'react';
import ArrowRight from '@/components/ArrowRight';
import { TEL } from '@/lib/chatFlow';
import {
    buildOaMessageUrl,
    buildReceiptMessage,
    type ValidMaintenanceBooking,
} from '@/lib/maintenanceBooking/booking';
import { formatJpDate, formatStart } from '@/lib/maintenanceBooking/dates';

/**
 * 予約確定後の画面。
 *
 * 予約はこの時点で確定している（GASが枠を押さえて受付番号を返した）。
 * 「控え」の送信は任意で、送らなくても予約は有効。
 * ハニーポットに掛かった場合は受付番号が空で返るため、受付番号と控えのボタンは出さない。
 */
export default function BookingDone({
    value,
    bookingNumber,
    end,
    basicId,
}: {
    /** 検証済みの予約内容 */
    value: ValidMaintenanceBooking;
    /** 受付番号（'M-0001' 形式）。空ならハニーポットに掛かった送信 */
    bookingNumber: string;
    /** 終了時刻（'HH:MM'） */
    end: string;
    /** 公式アカウントのベーシックID */
    basicId: string;
}) {
    const headingRef = useRef<HTMLHeadingElement>(null);

    /**
     * 送信ボタンはフォームの一番下にあるため、そのままだと完了画面の途中が表示される。
     * 表示されたら完了画面の先頭まで戻し、読み上げソフトでも続きから読めるよう見出しにフォーカスを移す。
     */
    useEffect(() => {
        const heading = headingRef.current;
        if (!heading) return;
        heading.scrollIntoView({ block: 'start' });
        heading.focus({ preventScroll: true });
    }, []);

    const timeText = end
        ? `${formatStart(value.start)}〜${formatStart(end)}`
        : formatStart(value.start);
    const receiptHref = bookingNumber
        ? buildOaMessageUrl(basicId, buildReceiptMessage({ ...value, bookingNumber, end }))
        : '';

    return (
        <div className="grid gap-6">
            {/* scroll-mt-24：固定ヘッダー（高さ64〜80px）の下に隠れないよう余白を取って止める */}
            <h3
                ref={headingRef}
                tabIndex={-1}
                className="scroll-mt-24 text-[26px] font-bold leading-snug text-teal-700 outline-none"
            >
                ご予約を承りました
            </h3>

            <dl className="grid gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-6 text-[15px] leading-relaxed text-gray-900 md:p-8">
                {bookingNumber && (
                    <div className="grid gap-1">
                        <dt className="text-xs font-bold text-gray-500">受付番号</dt>
                        <dd className="u-num font-bold">{bookingNumber}</dd>
                    </div>
                )}
                <div className="grid gap-1">
                    <dt className="text-xs font-bold text-gray-500">日時</dt>
                    <dd className="font-bold">
                        {formatJpDate(value.date)}
                        {timeText}
                    </dd>
                </div>
                <div className="grid gap-1">
                    <dt className="text-xs font-bold text-gray-500">作業</dt>
                    <dd className="font-bold">{value.works.join('、')}</dd>
                </div>
            </dl>

            <p className="text-sm leading-loose text-gray-700">
                ご変更・キャンセルはLINEのチャットかお電話（{TEL}
                ）でご連絡ください。前日の夕方に公式LINEから確認のメッセージをお送りします。
            </p>

            {receiptHref && (
                <a
                    href={receiptHref}
                    className="group flex h-14 items-center justify-between gap-6 rounded-xl bg-[#06C755] px-6 text-[15px] font-bold text-white transition-[background-color,transform] duration-200 hover:bg-[#05b04c] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-4 focus-visible:outline-teal-700 active:scale-[0.98]"
                >
                    LINEで予約内容を送る（控え）
                    <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                </a>
            )}
        </div>
    );
}

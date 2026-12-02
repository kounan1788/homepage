import type { Metadata } from 'next';
import ArrowRight from '@/components/ArrowRight';
import Breadcrumb from '@/components/Breadcrumb';
import SiteFooter from '@/components/SiteFooter';
import SiteHeader from '@/components/SiteHeader';
import { TEL } from '@/lib/chatFlow';
import { MAINTENANCE_BOOKING_PUBLISHED } from '@/lib/maintenanceBooking/config';
import BookingFormLoader from './BookingFormLoader';

/** 予約の申込（Server Action）がGASの順番待ちで長引いても途中で切られないよう、実行時間の上限を30秒にする */
export const maxDuration = 30;

export const metadata: Metadata = {
    // 共通テンプレートを付けない完全なtitle（社名の二重表示を防ぐ）
    title: { absolute: 'LINEで点検・整備を予約｜港南自動車サービス（金沢市）' },
    description: '点検・整備のご予約をLINEで承ります。金沢市の港南自動車サービス。',
    alternates: {
        canonical: '/maintenance-booking',
    },
    // LINEログイン付きの予約フォームなので検索結果には出さない
    robots: {
        index: false,
        follow: false,
    },
};

/** 予約の流れ。フォームまでのスクロールを短くするため、カードではなく1行で見せる */
const steps = ['作業と日時を選ぶ', 'お客様情報を入力', 'ご予約完了'];

const OPENING_HOURS_TEXT = '平日 9:00〜18:00 ／ 土曜 9:00〜17:00';

export default function Page() {
    return (
        <div className="min-h-dvh bg-white text-gray-900">
            <SiteHeader
                currentPath="/maintenance-booking"
                logoAlt="港南自動車サービス｜石川県金沢市の車検・自動車整備"
            />

            <main id="main" tabIndex={-1} className="pt-16 md:pt-20">
                <Breadcrumb
                    items={[
                        { name: 'ホーム', href: '/' },
                        { name: 'LINEで点検・整備を予約', href: '/maintenance-booking' },
                    ]}
                />

                {/* Hero：説明はサーバー側で描画する */}
                <section className="bg-white pb-8 pt-6 md:pb-10 md:pt-8">
                    <div className="container">
                        <div className="max-w-2xl">
                            <h1 className="text-[28px] font-bold leading-[1.35] tracking-ja text-gray-900 md:text-[40px]">
                                LINEで点検・整備を予約する
                            </h1>

                            <p className="mt-5 text-[15px] leading-loose text-gray-700 md:text-base">
                                作業と空いている時間を選んで、その場でご予約いただけます。
                            </p>

                            {/* 予約の3段階 */}
                            <ol className="mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-bold text-teal-700">
                                {steps.map((step, index) => (
                                    <li key={step} className="flex items-center gap-2">
                                        {index > 0 && (
                                            <span aria-hidden="true" className="text-gray-400">
                                                ›
                                            </span>
                                        )}
                                        <span>
                                            {index + 1}. {step}
                                        </span>
                                    </li>
                                ))}
                            </ol>
                        </div>
                    </div>
                </section>

                {/* 予約フォーム（LIFF）。公開前はLIFFを初期化させないため、フォームを読み込まずに準備中の案内を出す */}
                <section className="border-t border-gray-200 bg-white pb-16 pt-10 md:pb-20 md:pt-12">
                    <div className="container">
                        <div className="max-w-2xl">
                            <h2 className="text-[22px] font-bold leading-tight text-gray-900 md:text-[28px]">
                                予約する
                            </h2>

                            <div className="mt-8">
                                {MAINTENANCE_BOOKING_PUBLISHED ? (
                                    <BookingFormLoader />
                                ) : (
                                    <div className="grid gap-4">
                                        <div className="rounded-2xl border border-gray-200 bg-gray-50 p-6 md:p-8">
                                            <p className="text-[17px] font-bold text-gray-900">
                                                準備中です。お電話でご予約ください。
                                            </p>
                                        </div>
                                        <a
                                            href={`tel:${TEL}`}
                                            className="group flex h-14 items-center justify-between gap-6 rounded-xl border border-gray-300 bg-white px-6 font-bold text-gray-900 transition-[background-color,transform] duration-200 hover:bg-gray-50 active:scale-[0.98]"
                                        >
                                            <span className="flex flex-col leading-tight">
                                                <span className="u-num text-lg">{TEL}</span>
                                                <span className="mt-1 text-[11px] font-medium text-gray-500">
                                                    {OPENING_HOURS_TEXT}
                                                </span>
                                            </span>
                                            <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                                        </a>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </section>

                {/* 電話の締め（LINEが使えない方の受け皿） */}
                <section className="bg-teal-900 py-16 md:py-20">
                    <div className="container">
                        <div className="grid gap-8 md:grid-cols-12 md:items-end">
                            <div className="md:col-span-7">
                                <h2 className="text-[26px] font-bold leading-tight text-white md:text-[32px]">
                                    お電話でも承ります
                                </h2>
                                <p className="mt-4 max-w-lg text-[15px] leading-loose text-white/80">
                                    LINEをお使いでない方や、ご希望の日時が選べない場合はお電話でご予約ください。
                                </p>
                            </div>
                            <div className="md:col-span-5">
                                <a
                                    href={`tel:${TEL}`}
                                    className="group flex h-16 items-center justify-between gap-6 rounded-xl bg-white px-6 font-bold text-gray-900 transition-[background-color,transform] duration-200 hover:bg-gray-50 active:scale-[0.98]"
                                >
                                    <span className="flex flex-col leading-tight">
                                        <span className="u-num text-xl">{TEL}</span>
                                        <span className="mt-1 text-[11px] font-medium text-gray-500">
                                            {OPENING_HOURS_TEXT}
                                        </span>
                                    </span>
                                    <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                                </a>
                            </div>
                        </div>
                    </div>
                </section>
            </main>

            <SiteFooter />
        </div>
    );
}

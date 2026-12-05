import type { Metadata } from 'next';
import Breadcrumb from '@/components/Breadcrumb';
import MobileActionBar from '@/components/MobileActionBar';
import ShakenAvailabilityCalendar from '@/components/ShakenAvailabilityCalendar';
import SiteFooter from '@/components/SiteFooter';
import SiteHeader from '@/components/SiteHeader';
import { ogImage } from '@/lib/imageSize';

export const metadata: Metadata = {
    // 共通テンプレートを付けない完全なtitle（社名の二重表示を防ぐ）
    title: { absolute: '車検・12ヶ月点検のご予約｜受け入れ状況カレンダー｜港南自動車サービス（金沢市）' },
    description:
        '金沢市の港南自動車サービスの車検予約ページです。受け入れ状況カレンダーで〇の日を選び、LINEまたはお電話でご予約いただけます。完全予約制・1日限定3台。',
    // 親の app/shaken/layout.tsx の canonical（/shaken）を上書きする
    alternates: {
        canonical: '/shaken/reserve',
    },
    openGraph: {
        title: '車検・12ヶ月点検のご予約｜港南自動車サービス（金沢市）',
        description:
            '受け入れ状況カレンダーで〇の日を選び、LINEまたはお電話でご予約いただけます。完全予約制・1日限定3台。',
        url: 'https://www.kounan-auto.jp/shaken/reserve',
        type: 'website',
        locale: 'ja_JP',
        siteName: '株式会社港南自動車サービス',
        images: ogImage('/og-image.jpg', '車検・12ヶ月点検のご予約｜港南自動車サービス'),
    },
};

/** 予約の手順。この順番がそのまま案内の順番になる（詳しい説明はカレンダーの詳細欄が担う） */
const steps = ['日付を選ぶ', 'LINEか電話で予約', '確定のご連絡'];

export default function Page() {
    return (
        <div className="min-h-dvh bg-white text-gray-900">
            <SiteHeader
                currentPath="/shaken"
                logoAlt="港南自動車サービス｜石川県金沢市の車検・自動車整備"
            />

            <main id="main" tabIndex={-1} className="pt-16 md:pt-20">
                {/* パンくずリスト（BreadcrumbList 構造化データもここが出力する） */}
                <Breadcrumb
                    items={[
                        { name: 'ホーム', href: '/' },
                        { name: '車検', href: '/shaken' },
                        { name: '車検・12ヶ月点検のご予約', href: '/shaken/reserve' },
                    ]}
                />

                {/* Hero：見出しと手順だけにして、カレンダーをすぐ下に出す */}
                <section className="bg-white pb-8 pt-6 md:pb-10 md:pt-8">
                    <div className="container">
                        <hr className="u-road" aria-hidden="true" />

                        <div className="mt-8 grid gap-8 lg:grid-cols-12 lg:items-end lg:gap-12">
                            <div className="lg:col-span-6">
                                <h1 className="text-[30px] font-bold leading-[1.35] tracking-ja text-gray-900 md:text-[40px]">
                                    車検・12ヶ月点検のご予約
                                </h1>
                                <p className="mt-4 text-[15px] leading-loose text-gray-700 md:text-base">
                                    完全予約制で、1日3台までお受けしています。下のカレンダーでご希望の日付を選んでください。
                                </p>
                            </div>

                            {/* 手順。丸い番号を線でつなぎ、順番であることを見せる */}
                            <ol className="grid grid-cols-3 lg:col-span-6">
                                {steps.map((label, i) => (
                                    <li
                                        key={label}
                                        className={`relative flex flex-col items-center px-1 text-center ${
                                            i > 0
                                                ? 'before:absolute before:right-1/2 before:top-4 before:h-0.5 before:w-full before:bg-mint-300'
                                                : ''
                                        }`}
                                    >
                                        <span className="u-num relative z-10 flex size-8 items-center justify-center rounded-full bg-teal-700 text-sm font-medium text-white">
                                            {i + 1}
                                        </span>
                                        <span className="mt-2 text-sm font-bold leading-snug text-gray-900">
                                            {label}
                                        </span>
                                    </li>
                                ))}
                            </ol>
                        </div>
                    </div>
                </section>

                {/* 車検の受け入れ状況カレンダー（予約ページなので常に開き、欄の見出しは出さない） */}
                <ShakenAvailabilityCalendar alwaysOpen />
            </main>

            <SiteFooter />

            {/* スマホ用の電話・LINE固定バー */}
            <MobileActionBar />
        </div>
    );
}

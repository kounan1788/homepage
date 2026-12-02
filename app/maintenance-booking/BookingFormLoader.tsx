'use client';

import dynamic from 'next/dynamic';

/**
 * 点検・整備の予約フォームをブラウザ側だけで読み込むための入れ物。
 *
 * LIFFのSDKはサーバーでは動かないため ssr: false にしている。
 * ssr: false の dynamic import はサーバーコンポーネントから直接使えないので、
 * この薄いクライアントコンポーネントを挟む。
 */
const MaintenanceBookingForm = dynamic(() => import('./MaintenanceBookingForm'), {
    ssr: false,
    loading: () => (
        <p role="status" aria-live="polite" className="text-sm text-gray-500">
            予約フォームを読み込んでいます…
        </p>
    ),
});

export default function BookingFormLoader() {
    return <MaintenanceBookingForm />;
}

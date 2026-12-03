import { LINE_URL, TEL } from '@/lib/chatFlow';

/**
 * 車種ページ下部の固定バーに置く「電話」「LINE」ボタン。
 * 見積を見ながらすぐ聞きたい方向けに、フォームを経由しない連絡手段を並べる。
 * スマホでも価格表示と「相談する」と横並びに収まるよう、アイコン＋短い文字の正方形にしている。
 */
export default function CarCallButtons() {
    return (
        <>
            <a
                href={`tel:${TEL}`}
                aria-label={`電話で相談する（${TEL}）`}
                className="flex size-12 shrink-0 flex-col items-center justify-center rounded-xl border border-teal-700 text-teal-700 transition-colors duration-200 hover:bg-mint-50"
            >
                <svg aria-hidden="true" className="size-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M6.62,10.79C8.06,13.62 10.38,15.94 13.21,17.38L15.41,15.18C15.69,14.9 16.08,14.82 16.43,14.93C17.55,15.3 18.75,15.5 20,15.5A1,1 0 0,1 21,16.5V20A1,1 0 0,1 20,21A17,17 0 0,1 3,4A1,1 0 0,1 4,3H7.5A1,1 0 0,1 8.5,4C8.5,5.25 8.7,6.45 9.07,7.57C9.18,7.92 9.1,8.31 8.82,8.59L6.62,10.79Z" />
                </svg>
                <span aria-hidden="true" className="mt-0.5 text-[10px] font-bold leading-none">
                    電話
                </span>
            </a>
            <a
                href={LINE_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="LINEで相談する（新しいタブで開きます）"
                className="flex size-12 shrink-0 flex-col items-center justify-center rounded-xl bg-[#06C755] text-white transition-colors duration-200 hover:bg-[#05a648]"
            >
                <svg aria-hidden="true" className="size-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314" />
                </svg>
                <span aria-hidden="true" className="mt-0.5 text-[10px] font-bold leading-none">
                    LINE
                </span>
            </a>
        </>
    );
}

'use client';

import { useEffect } from 'react';
import { sendGAEvent } from '@next/third-parties/google';
import { LINE_URL, TEL } from '@/lib/chatFlow';

/**
 * 電話・LINEのリンクが押された回数をGoogleアナリティクスへ送る。
 *
 * リンクはサイト中に20か所以上あるため、1つずつ手を入れず、ページ全体のクリックを1か所で拾う。
 * 当社の番号とLINE公式アカウントのURLだけを数える（制作サンプルのページの架空の番号などは数えない）。
 *
 * 送るイベント
 * - click_tel  : 電話リンク
 * - click_line : LINEリンク
 * どちらも placement（押された場所）を付ける。ページのURLはGAが自動で付ける。
 */
export default function ContactClickTracker() {
    useEffect(() => {
        const onClick = (e: MouseEvent) => {
            const link = (e.target as Element | null)?.closest?.('a[href]');
            if (!(link instanceof HTMLAnchorElement)) return;

            const href = link.getAttribute('href') ?? '';
            const eventName =
                href === `tel:${TEL}` ? 'click_tel' : href === LINE_URL ? 'click_line' : null;
            if (!eventName) return;

            sendGAEvent('event', eventName, { placement: getPlacement(link) });
        };

        // capture にして、リンク側で伝播を止められても数えられるようにする
        document.addEventListener('click', onClick, true);
        return () => document.removeEventListener('click', onClick, true);
    }, []);

    return null;
}

/** リンクがページのどこにあるか。どの位置のボタンが使われているかを見分けるための目安 */
function getPlacement(link: Element): string {
    if (link.closest('#service-chat-panel')) return 'chat';
    if (link.closest('#mobile-menu')) return 'mobile_menu';
    if (link.closest('header')) return 'header';
    if (link.closest('footer')) return 'footer';

    // 画面下などに固定されたバー（スマホの電話・LINEバー、車種ページの見積バー）
    for (let el: Element | null = link; el && el !== document.body; el = el.parentElement) {
        if (getComputedStyle(el).position === 'fixed') return 'fixed_bar';
    }
    return 'content';
}

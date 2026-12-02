'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import liff from '@line/liff';
import ArrowRight from '@/components/ArrowRight';
import {
    getMaintenanceAvailability,
    getMaintenanceMenu,
    requestMaintenanceBooking,
} from '@/app/actions/maintenanceBooking';
import { LINE_URL, TEL } from '@/lib/chatFlow';
import {
    validateMaintenanceInput,
    type ValidMaintenanceBooking,
} from '@/lib/maintenanceBooking/booking';
import { MAINTENANCE_LIMITS } from '@/lib/maintenanceBooking/config';
import { formatJpDate, formatStart } from '@/lib/maintenanceBooking/dates';
import type { AvailabilityDay, MenuItem } from '@/lib/maintenanceBooking/types';
import { cn } from '@/lib/utils';
import BookingDone from './BookingDone';

/**
 * 点検・整備のLINE予約フォーム（LIFF）。
 *
 * LIFFの初期化はブラウザでしか動かないため、page.tsx から ssr: false の dynamic import で読み込む。
 * 作業を選ぶと空き枠を取得し、日付・時間を選んで申し込むと、その場で予約が確定する
 * （枠の確保と受付番号の採番はGAS側で行う）。
 */

/** 画面の状態 */
type Stage =
    /** LIFFの初期化・メニューの取得の待ち */
    | 'loading'
    /** パソコンで開かれた。スマートフォンのLINEで開くよう案内する */
    | 'pc'
    /** 未友だち。前日の確認のメッセージが届かないので予約させない */
    | 'needFriend'
    /** 選べる作業が無い（メニューの取得失敗を含む）。電話を案内する */
    | 'noMenu'
    /** フォームを表示する */
    | 'ready'
    /** 予約済み。完了画面を出す */
    | 'done'
    /** 設定不足・初期化失敗 */
    | 'error';

/** ナンバー欄の最大文字数（下4桁） */
const PLATE_MAX_LENGTH = 4;

/** 作業の選択が止まってから空き枠を取りに行くまでの待ち時間 */
const AVAILABILITY_DEBOUNCE_MS = 300;

const OPENING_HOURS_TEXT = '平日 9:00〜18:00 ／ 土曜 9:00〜17:00';

/** 入力欄の共通スタイル（サイトの問い合わせフォームと同じ） */
const inputClass =
    'w-full rounded-xl border border-gray-300 bg-white px-4 py-3.5 text-[15px] text-gray-900 transition-colors placeholder:text-gray-400 focus:border-teal-700 focus:outline-none focus:ring-1 focus:ring-teal-700 disabled:bg-gray-50 disabled:text-gray-500';

const labelClass = 'flex items-center gap-2 text-sm font-bold text-gray-900';

/** 日付・時間の選択ボタンの共通スタイル */
const choiceClass =
    'flex h-12 items-center justify-center rounded-xl border text-[15px] font-bold tabular-nums transition-colors';

function RequiredChip() {
    return <span className="u-chip bg-red-50 py-1 text-red-700">必須</span>;
}

function OptionalChip() {
    return <span className="u-chip bg-gray-100 py-1 text-gray-600">任意</span>;
}

/** 電話ボタン。フォームが使えない場面の受け皿 */
function TelButton() {
    return (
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
    );
}

/** フォームの代わりに出す案内（パソコン・未友だち・メニューなし・エラーで使い回す） */
function Guide({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="rounded-2xl border border-gray-200 bg-gray-50 p-6 md:p-8">
            <p className="text-[17px] font-bold text-gray-900">{title}</p>
            <div className="mt-3 text-sm leading-loose text-gray-600">{children}</div>
        </div>
    );
}

/** 'YYYY-MM-DD' を日付ボタン用の '12/10（木）' にする（formatJpDate の「月」「日」を詰める） */
function formatDateButton(ymd: string): string {
    return formatJpDate(ymd).replace(/^(\d+)月(\d+)日/, '$1/$2');
}

/** 分を「1時間30分」の形にする */
function formatMinutes(minutes: number): string {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return `${rest}分`;
    return rest === 0 ? `${hours}時間` : `${hours}時間${rest}分`;
}

export default function MaintenanceBookingForm() {
    const [stage, setStage] = useState<Stage>('loading');
    const [menu, setMenu] = useState<MenuItem[]>([]);
    const [works, setWorks] = useState<string[]>([]);
    const [days, setDays] = useState<AvailabilityDay[]>([]);
    const [isCheckingAvailability, setIsCheckingAvailability] = useState(false);
    const [availabilityError, setAvailabilityError] = useState('');
    /** 作業メニューが変わって選択を外したときの案内（①の下に出す） */
    const [workNotice, setWorkNotice] = useState('');
    /** 値を変えると、同じ作業のまま空き枠を取り直す */
    const [availabilityVersion, setAvailabilityVersion] = useState(0);
    const [date, setDate] = useState('');
    const [start, setStart] = useState('');
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [carModel, setCarModel] = useState('');
    const [plateLast4, setPlateLast4] = useState('');
    const [note, setNote] = useState('');
    const [consent, setConsent] = useState(false);
    const [website, setWebsite] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<{
        value: ValidMaintenanceBooking;
        bookingNumber: string;
        end: string;
    } | null>(null);
    /** 空き枠の問い合わせの通し番号。最後に出した問い合わせの結果だけを使う */
    const availabilityRequestRef = useRef(0);

    const liffId = process.env.NEXT_PUBLIC_MAINTENANCE_LIFF_ID;
    const basicId = process.env.NEXT_PUBLIC_LINE_BASIC_ID;

    /** 作業メニューを取得する。空・失敗なら電話の案内に切り替える */
    const loadMenu = useCallback(async () => {
        try {
            const response = await getMaintenanceMenu();
            if (!response.ok || response.menu.length === 0) {
                setStage('noMenu');
                return;
            }
            setMenu(response.menu);
            setStage('ready');
        } catch (menuError) {
            console.error('MaintenanceBookingForm: menu error', menuError);
            setStage('noMenu');
        }
    }, []);

    /**
     * LIFFの初期化 → パソコン判定 → ログイン → 友だち確認 → メニューの取得。
     * 友だちでない方に予約させると、前日の確認のメッセージが届かないため先に確かめる。
     */
    const setUp = useCallback(async () => {
        if (!liffId || !basicId) {
            console.error(
                'MaintenanceBookingForm: NEXT_PUBLIC_MAINTENANCE_LIFF_ID / NEXT_PUBLIC_LINE_BASIC_ID が未設定です',
            );
            setStage('error');
            return;
        }

        try {
            await liff.init({ liffId });

            // パソコンではLINEのトーク画面を開けないため、スマートフォンでの予約を案内する
            if (liff.getOS() === 'web') {
                setStage('pc');
                return;
            }

            // 未ログインならLINEの認可画面へ。戻り先は今のURL
            if (!liff.isLoggedIn()) {
                liff.login({ redirectUri: window.location.href });
                return;
            }

            const [profile, friendship] = await Promise.all([
                liff.getProfile(),
                liff.getFriendship(),
            ]);
            setName((current) => current || profile.displayName);
            if (!friendship.friendFlag) {
                setStage('needFriend');
                return;
            }

            await loadMenu();
        } catch (setUpError) {
            console.error('MaintenanceBookingForm: setup error', setUpError);
            setStage('error');
        }
    }, [liffId, basicId, loadMenu]);

    useEffect(() => {
        setUp();
    }, [setUp]);

    const isReady = stage === 'ready';

    /**
     * 作業が変わるたびに空き枠を取り直す。選択が続く間は待ち、止まってから問い合わせる。
     * 結果が返る前に選択が変わった場合、古い結果は通し番号で見分けて捨てる。
     */
    useEffect(() => {
        const requestId = ++availabilityRequestRef.current;
        if (!isReady || works.length === 0) {
            setDays([]);
            setIsCheckingAvailability(false);
            setAvailabilityError('');
            return;
        }

        setIsCheckingAvailability(true);
        setAvailabilityError('');
        const timer = setTimeout(async () => {
            try {
                const response = await getMaintenanceAvailability(works);
                if (requestId !== availabilityRequestRef.current) return;
                if (response.ok) {
                    setDays(response.days);
                } else {
                    setDays([]);
                    setAvailabilityError(response.error);
                    // 作業メニューが変わっていたら、メニューを取り直して作業を選び直してもらう
                    if (response.code === 'invalid_work') {
                        setWorkNotice(response.error);
                        setWorks([]);
                        setDate('');
                        setStart('');
                        loadMenu();
                    }
                }
            } catch (availabilityFetchError) {
                if (requestId !== availabilityRequestRef.current) return;
                console.error('MaintenanceBookingForm: availability error', availabilityFetchError);
                setDays([]);
                setAvailabilityError(
                    `空き状況を取得できませんでした。通信状況をご確認のうえ、作業を選び直してください。お急ぎの場合は ${TEL} へお電話ください。`,
                );
            } finally {
                if (requestId === availabilityRequestRef.current) setIsCheckingAvailability(false);
            }
        }, AVAILABILITY_DEBOUNCE_MS);

        return () => clearTimeout(timer);
    }, [works, availabilityVersion, isReady, loadMenu]);

    /**
     * 空き枠を取り直したあと、選んでいた日付・時間が選べなくなっていたら外す。
     * （「先に埋まりました」のあとに、まだ空きのある日なら日付を残すため）
     */
    useEffect(() => {
        if (isCheckingAvailability || !date) return;
        const day = days.find((d) => d.date === date);
        if (!day || day.starts.length === 0) {
            setDate('');
            setStart('');
            return;
        }
        if (start && !day.starts.includes(start)) setStart('');
    }, [days, isCheckingAvailability, date, start]);

    const handleWorkToggle = (workName: string, checked: boolean) => {
        // メニューの表示順を保つ
        const next = menu
            .map((m) => m.name)
            .filter((n) => (n === workName ? checked : works.includes(n)));
        setWorks(next);
        // 作業が変わると所要時間も空き枠も変わるので、日付と時間は選び直してもらう
        setDate('');
        setStart('');
        setError('');
        setWorkNotice('');
        // 問い合わせを始めるまでの一瞬に「空きがありません」が見えないよう、先に確認中にしておく
        setIsCheckingAvailability(next.length > 0);
    };

    const handleDateSelect = (value: string) => {
        setDate(value);
        setStart('');
    };

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        // 二重送信の防止（送信中と、予約が済んだあと）
        if (isSubmitting || result) return;

        const input = {
            works,
            date,
            start,
            displayName: name,
            phone,
            carModel,
            plateLast4,
            note,
            consent,
        };
        // サーバーと同じ判定を先にブラウザで行い、すぐに直せるようにする
        const validation = validateMaintenanceInput(
            input,
            menu.map((m) => m.name),
        );
        if (!validation.ok) {
            setError(validation.error);
            return;
        }

        setIsSubmitting(true);
        setError('');

        try {
            // 誰の予約かはサーバー側がLINEに確認する。ここでは発行済みのIDトークンを渡すだけ
            const idToken = liff.getIDToken();
            if (!idToken) {
                setError(
                    `LINEの情報を取得できませんでした。お手数ですが、このページを開き直してください。うまくいかない場合は ${TEL} へお電話ください。`,
                );
                return;
            }

            const response = await requestMaintenanceBooking({ ...input, idToken, website });
            if (response.success) {
                setResult({
                    value: validation.value,
                    bookingNumber: response.bookingNumber,
                    end: response.end,
                });
                setStage('done');
                return;
            }

            setError(response.error);
            if (response.code === 'slot_unavailable') {
                // 時間を外して空き枠を取り直す。日付はまだ空きがあれば残る（上の useEffect で判定）
                setStart('');
                setAvailabilityVersion((v) => v + 1);
            } else if (response.code === 'invalid_work') {
                setWorkNotice(response.error);
                setWorks([]);
                setDate('');
                setStart('');
                await loadMenu();
            } else if (response.code === 'outside_window') {
                setDate('');
                setStart('');
            }
        } catch (submitError) {
            console.error('MaintenanceBookingForm: submit error', submitError);
            setError(
                `予約できませんでした。通信状況をご確認のうえ、もう一度お試しください。お急ぎの場合は ${TEL} へお電話ください。`,
            );
        } finally {
            setIsSubmitting(false);
        }
    };

    if (stage === 'loading') {
        return (
            <p role="status" aria-live="polite" className="text-sm text-gray-500">
                LINEの情報と作業メニューを確認しています…
            </p>
        );
    }

    if (stage === 'error') {
        return (
            <div className="grid gap-4">
                <Guide title="現在、LINEでの予約を受け付けられません">
                    お手数ですが、お電話でご予約ください。
                </Guide>
                <TelButton />
            </div>
        );
    }

    if (stage === 'pc') {
        return (
            <div className="grid gap-4">
                <Guide title="スマートフォンのLINEからご予約ください">
                    <p>
                        LINEでの点検・整備の予約は、スマートフォンのLINEアプリからご利用いただけます。スマートフォンで次のURLを開いてください。
                    </p>
                    <p className="u-num mt-3 break-all rounded-lg bg-white px-4 py-3 font-bold text-gray-900">
                        https://liff.line.me/{liffId}
                    </p>
                    <p className="mt-3">お電話でもご予約を承ります。</p>
                </Guide>
                <TelButton />
            </div>
        );
    }

    if (stage === 'needFriend') {
        return (
            <div className="grid gap-4">
                <Guide title="先に友だち追加をお願いします">
                    当社の公式LINEと友だちになっていないと、前日の確認のメッセージをお送りできません。友だち追加のうえ、下のボタンでこの画面をもう一度ご確認ください。
                </Guide>
                <a
                    href={LINE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex h-14 items-center justify-between gap-6 rounded-xl bg-teal-700 px-6 text-[15px] font-bold text-white transition-[background-color,transform] duration-200 hover:bg-teal-600 active:scale-[0.98]"
                >
                    <span>
                        LINEで友だち追加する
                        <span className="sr-only">（新しいタブで開きます）</span>
                    </span>
                    <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                </a>
                <button
                    type="button"
                    onClick={() => {
                        setStage('loading');
                        setUp();
                    }}
                    className="h-12 rounded-xl border border-gray-300 bg-white text-sm font-bold text-gray-900 transition-colors hover:bg-gray-50"
                >
                    友だち追加が済んだら、ここを押してください
                </button>
            </div>
        );
    }

    if (stage === 'noMenu') {
        return (
            <div className="grid gap-4">
                <Guide title="現在はお電話で承っています">
                    今は予約フォームで選べる作業がありません。お手数ですが、お電話でご予約ください。
                </Guide>
                <TelButton />
            </div>
        );
    }

    if (stage === 'done' && result) {
        return (
            <BookingDone
                value={result.value}
                bookingNumber={result.bookingNumber}
                end={result.end}
                basicId={basicId ?? ''}
            />
        );
    }

    const totalMinutes = menu
        .filter((m) => works.includes(m.name))
        .reduce((sum, m) => sum + m.minutes, 0);
    const selectedDay = days.find((d) => d.date === date);
    const hasOpenDay = days.some((d) => d.starts.length > 0);

    return (
        <form onSubmit={handleSubmit} className="relative grid gap-8">
            {/* ① 作業 */}
            <fieldset className="grid gap-3">
                <legend className={cn(labelClass, 'mb-3')}>
                    ① 作業を選ぶ
                    <RequiredChip />
                </legend>
                {workNotice && (
                    <p className="border-l-2 border-amber-500 bg-amber-50 px-4 py-3 text-sm leading-loose text-amber-900">
                        {workNotice}
                    </p>
                )}
                <div className="grid gap-2">
                    {menu.map((item) => (
                        <label
                            key={item.name}
                            className="flex cursor-pointer items-center gap-3 rounded-xl border border-gray-300 bg-white px-4 py-3.5 text-[15px] text-gray-900 transition-colors hover:bg-gray-50 has-[:checked]:border-teal-700 has-[:checked]:bg-teal-50"
                        >
                            <input
                                className="size-4 shrink-0 cursor-pointer accent-teal-700"
                                type="checkbox"
                                name="works"
                                value={item.name}
                                checked={works.includes(item.name)}
                                onChange={(event) =>
                                    handleWorkToggle(item.name, event.target.checked)
                                }
                            />
                            <span className="flex-1 font-bold">{item.name}</span>
                            <span className="text-sm text-gray-500">
                                {formatMinutes(item.minutes)}
                            </span>
                        </label>
                    ))}
                </div>
                {works.length > 0 && (
                    <p className="text-sm font-bold text-teal-700" aria-live="polite">
                        合計の所要時間：{formatMinutes(totalMinutes)}
                    </p>
                )}
            </fieldset>

            {/* ② 日付 */}
            {works.length > 0 && (
                <div className="grid gap-3">
                    <p id="maintenance-date-label" className={labelClass}>
                        ② 日付を選ぶ
                        <RequiredChip />
                    </p>
                    {isCheckingAvailability ? (
                        <p role="status" aria-live="polite" className="text-sm text-gray-500">
                            空き状況を確認しています…
                        </p>
                    ) : availabilityError ? (
                        <p className="border-l-2 border-red-600 bg-red-50 px-4 py-3 text-sm leading-loose text-red-800">
                            {availabilityError}
                        </p>
                    ) : !hasOpenDay ? (
                        <p className="border-l-2 border-amber-500 bg-amber-50 px-4 py-3 text-sm leading-loose text-amber-900">
                            選んだ作業で予約できる空きがありません。お手数ですが、お電話（{TEL}
                            ）でご相談ください。
                        </p>
                    ) : (
                        <>
                            <div
                                role="group"
                                aria-labelledby="maintenance-date-label"
                                className="grid grid-cols-3 gap-2 sm:grid-cols-4"
                            >
                                {days.map((day) => {
                                    const label = formatDateButton(day.date);
                                    const isFull = day.starts.length === 0;
                                    const isSelected = day.date === date;
                                    return (
                                        <button
                                            key={day.date}
                                            type="button"
                                            disabled={isFull}
                                            aria-pressed={isSelected}
                                            aria-label={isFull ? `${label} 空きなし` : undefined}
                                            onClick={() => handleDateSelect(day.date)}
                                            className={cn(
                                                choiceClass,
                                                'flex-col gap-0 text-[14px] leading-tight',
                                                isFull
                                                    ? 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                                                    : isSelected
                                                      ? 'border-teal-700 bg-teal-700 text-white'
                                                      : 'border-gray-300 bg-white text-gray-900 hover:bg-gray-50',
                                            )}
                                        >
                                            <span>{label}</span>
                                            {isFull && (
                                                <span aria-hidden="true" className="text-xs">
                                                    ×
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                            <p className="text-xs leading-relaxed text-gray-500">
                                「×」の日は空きがありません。ご希望の日が選べない場合はお電話（{TEL}
                                ）でご相談ください。
                            </p>
                        </>
                    )}
                </div>
            )}

            {/* ③ 時間 */}
            {selectedDay && selectedDay.starts.length > 0 && !isCheckingAvailability && (
                <div className="grid gap-3">
                    <p id="maintenance-time-label" className={labelClass}>
                        ③ 時間を選ぶ
                        <RequiredChip />
                    </p>
                    <div
                        role="group"
                        aria-labelledby="maintenance-time-label"
                        className="grid grid-cols-3 gap-2 sm:grid-cols-4"
                    >
                        {selectedDay.starts.map((time) => {
                            const isSelected = time === start;
                            return (
                                <button
                                    key={time}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() => setStart(time)}
                                    className={cn(
                                        choiceClass,
                                        isSelected
                                            ? 'border-teal-700 bg-teal-700 text-white'
                                            : 'border-gray-300 bg-white text-gray-900 hover:bg-gray-50',
                                    )}
                                >
                                    {formatStart(time)}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* ④ お客様情報 */}
            <fieldset className="grid gap-6">
                <legend className={cn(labelClass, 'mb-6')}>④ お客様情報を入力</legend>

                <div className="space-y-2">
                    <label className={labelClass} htmlFor="maintenance-name">
                        お名前
                        <RequiredChip />
                    </label>
                    <input
                        className={inputClass}
                        id="maintenance-name"
                        name="name"
                        type="text"
                        autoComplete="name"
                        maxLength={MAINTENANCE_LIMITS.displayName}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        required
                    />
                    <p className="text-xs leading-relaxed text-gray-500">
                        LINEのお名前を初期値にしています。必要に応じて書き換えてください。
                    </p>
                </div>

                <div className="space-y-2">
                    <label className={labelClass} htmlFor="maintenance-phone">
                        お電話番号
                        <RequiredChip />
                    </label>
                    <input
                        className={cn(inputClass, 'tabular-nums')}
                        id="maintenance-phone"
                        name="phone"
                        type="tel"
                        autoComplete="tel"
                        maxLength={MAINTENANCE_LIMITS.phone}
                        value={phone}
                        onChange={(event) => setPhone(event.target.value)}
                        placeholder="例）090-1234-5678"
                        required
                    />
                </div>

                <div className="grid gap-6 md:grid-cols-2">
                    <div className="space-y-2">
                        <label className={labelClass} htmlFor="maintenance-car">
                            車種
                            <RequiredChip />
                        </label>
                        <input
                            className={inputClass}
                            id="maintenance-car"
                            name="carModel"
                            type="text"
                            maxLength={MAINTENANCE_LIMITS.carModel}
                            value={carModel}
                            onChange={(event) => setCarModel(event.target.value)}
                            placeholder="例）ハスラー"
                            required
                        />
                    </div>
                    <div className="space-y-2">
                        <label className={labelClass} htmlFor="maintenance-plate">
                            ナンバー下4桁
                            <RequiredChip />
                        </label>
                        <input
                            className={cn(inputClass, 'max-w-[12rem] tabular-nums')}
                            id="maintenance-plate"
                            name="plateLast4"
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={PLATE_MAX_LENGTH}
                            value={plateLast4}
                            onChange={(event) => setPlateLast4(event.target.value)}
                            placeholder="1234"
                            required
                        />
                    </div>
                </div>

                <div className="space-y-2">
                    <label className={labelClass} htmlFor="maintenance-note">
                        ご連絡事項
                        <OptionalChip />
                    </label>
                    <textarea
                        className={cn(inputClass, 'min-h-[7rem]')}
                        id="maintenance-note"
                        name="note"
                        maxLength={MAINTENANCE_LIMITS.note}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder="例）代車を希望します"
                    />
                </div>
            </fieldset>

            <label className="flex items-start gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm leading-loose text-gray-700">
                <input
                    className="mt-1.5 size-4 shrink-0 cursor-pointer accent-teal-700"
                    name="consent"
                    type="checkbox"
                    checked={consent}
                    onChange={(event) => setConsent(event.target.checked)}
                    required
                />
                <span>
                    <Link href="/privacy" className="font-bold text-teal-700 underline">
                        プライバシーポリシー
                    </Link>
                    に同意します（お預かりした内容は、点検・整備のご予約の受付とご連絡にのみ使用します）
                    <span className="u-chip ml-2 bg-red-50 py-1 text-red-700">必須</span>
                </span>
            </label>

            <div>
                {/* エラーの表示場所。中身が変わると読み上げられるよう、枠は常に置いておく */}
                <div id="maintenance-error" role="alert">
                    {error && (
                        <p className="mb-4 border-l-2 border-red-600 bg-red-50 px-4 py-3 text-sm leading-loose text-red-800">
                            {error}
                        </p>
                    )}
                </div>

                <button
                    className={cn(
                        'group flex h-14 w-full items-center justify-center gap-3 rounded-xl bg-teal-700 text-[15px] font-bold text-white transition-[background-color,transform] duration-200 hover:bg-teal-600 active:scale-[0.98]',
                        isSubmitting && 'cursor-not-allowed opacity-60',
                    )}
                    type="submit"
                    disabled={isSubmitting}
                    aria-busy={isSubmitting}
                    aria-describedby={error ? 'maintenance-error' : undefined}
                >
                    {isSubmitting ? '送信中…' : 'この内容で予約する'}
                    {!isSubmitting && (
                        <ArrowRight className="transition-transform duration-200 group-hover:translate-x-1" />
                    )}
                </button>
            </div>

            {/* ハニーポット。人には見えないので、埋まっていればボットと判断する。
                display:none だと入力可能と見なさないボットがいるため画面外に逃がす */}
            <div
                aria-hidden="true"
                className="absolute left-[-9999px] top-auto size-px overflow-hidden"
            >
                <label htmlFor="maintenance-website">ホームページ（入力不要）</label>
                <input
                    id="maintenance-website"
                    name="website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(event) => setWebsite(event.target.value)}
                />
            </div>
        </form>
    );
}

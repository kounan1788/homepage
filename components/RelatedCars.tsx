import Image from 'next/image';
import Link from 'next/link';
import { carBasePrices, formatPrice } from '@/lib/carPrices';
import { carImageScale, categoryLabels, sortedCarLineup, type CarCategory } from '@/lib/carLineup';

/**
 * 車種ページ下部の「同じカテゴリの他の車種」欄。
 * 検索から車種ページへ直接来た方が、ノレタの一覧へ戻らずに比較できるようにする。
 *
 * route には車種ページ自身のパス（例: '/kcar/hustler'）を渡す。自分自身は一覧から外す。
 */
export default function RelatedCars({ route }: { route: string }) {
    const category = (Object.keys(sortedCarLineup) as CarCategory[]).find((cat) =>
        sortedCarLineup[cat].some((car) => car.route === route)
    );
    if (!category) return null;

    const others = sortedCarLineup[category].filter((car) => car.route !== route);
    if (others.length === 0) return null;

    return (
        <section aria-labelledby="related-cars-heading" className="mt-10">
            <div className="flex items-baseline justify-between gap-4">
                <h2 id="related-cars-heading" className="text-lg font-bold text-gray-900">
                    {`ほかの${categoryLabels[category]}と比べる`}
                </h2>
                <Link href="/noreta" className="whitespace-nowrap text-sm text-teal-700 underline-offset-4 hover:underline">
                    全車種を見る
                </Link>
            </div>

            <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                {others.map((car) => (
                    <li key={car.route}>
                        <Link
                            href={car.route}
                            className="flex h-full flex-col overflow-hidden rounded-xl border border-rule bg-white transition-colors duration-200 hover:border-teal-700"
                        >
                            {/* 写真ごとに縦横比が違うため、ノレタの一覧と同じく切らずに収めて大きさを補正する */}
                            <div className="relative w-full overflow-hidden bg-white pt-[75%]">
                                <Image
                                    src={car.image}
                                    alt=""
                                    fill
                                    sizes="(min-width: 768px) 240px, 50vw"
                                    className="absolute left-0 top-0 object-contain p-2"
                                    style={{ transform: `scale(${carImageScale[car.image] ?? 1})` }}
                                />
                            </div>
                            <div className="flex flex-1 flex-col gap-0.5 border-t border-rule px-3 py-2.5">
                                <span className="text-sm font-bold leading-snug text-gray-900">{car.name}</span>
                                <span className="text-sm font-bold text-teal-700">
                                    <span className="mr-1 text-xs font-normal text-gray-500">月々</span>
                                    <span className="u-num">{formatPrice(carBasePrices[car.route])}</span>
                                </span>
                            </div>
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}

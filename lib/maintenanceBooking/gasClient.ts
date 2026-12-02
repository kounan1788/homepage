/**
 * 点検・整備予約のGAS呼び出し（サーバー専用）。
 *
 * 合言葉（MAINTENANCE_GAS_SECRET）を扱うので、Server Action などサーバー側からだけ import すること。
 * クライアントコンポーネントから import してはいけない。
 */

/** GASの応答を待つ上限（既定） */
const GAS_TIMEOUT_MS = 10 * 1000;

/**
 * GASへJSONをPOSTして、返ったオブジェクトを返す。
 *
 * 環境変数の未設定・HTTPエラー・JSONでない応答・通信失敗はすべて null（原因はサーバーログに残す）。
 * 合言葉はログに出さない。
 *
 * @param payload 送る値（type など。secret はここで足す）
 * @param logPrefix サーバーログの先頭に付ける呼び出し元の名前
 * @param timeoutMs GASの応答を待つ上限（ミリ秒）。省略時は既定の10秒
 */
export async function callMaintenanceGas(
    payload: Record<string, unknown>,
    logPrefix: string,
    timeoutMs: number = GAS_TIMEOUT_MS
): Promise<Record<string, unknown> | null> {
    const url = process.env.MAINTENANCE_GAS_URL;
    const secret = process.env.MAINTENANCE_GAS_SECRET;
    if (!url || !secret) {
        console.error(`${logPrefix}: MAINTENANCE_GAS_URL / MAINTENANCE_GAS_SECRET が未設定です`);
        return null;
    }

    let response: Response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, secret }),
            cache: 'no-store',
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        console.error(`${logPrefix}: GAS fetch error`, error);
        return null;
    }

    if (!response.ok) {
        console.error(`${logPrefix}: GAS HTTP error`, response.status);
        return null;
    }

    try {
        const body: unknown = await response.json();
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
            console.error(`${logPrefix}: GAS response is not a JSON object`);
            return null;
        }
        return body as Record<string, unknown>;
    } catch (error) {
        console.error(`${logPrefix}: GAS response is not JSON`, error);
        return null;
    }
}

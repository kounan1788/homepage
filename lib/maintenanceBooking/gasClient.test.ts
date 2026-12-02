import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callMaintenanceGas } from './gasClient';

describe('callMaintenanceGas', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        vi.stubEnv('MAINTENANCE_GAS_URL', 'https://example.test/gas');
        vi.stubEnv('MAINTENANCE_GAS_SECRET', 'top-secret');
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('環境変数が無ければ通信せずnullを返す', async () => {
        vi.stubEnv('MAINTENANCE_GAS_URL', '');
        expect(await callMaintenanceGas({ type: 'menu' }, 'test')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('secretを足してJSONでPOSTし、返ったオブジェクトをそのまま返す', async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, menu: [] }), { status: 200 }));
        const result = await callMaintenanceGas({ type: 'menu' }, 'test');
        expect(result).toEqual({ ok: true, menu: [] });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://example.test/gas');
        expect(init.method).toBe('POST');
        expect(init.cache).toBe('no-store');
        expect(JSON.parse(init.body)).toEqual({ type: 'menu', secret: 'top-secret' });
    });

    it('待つ上限は既定10秒で、引数で変えられる', async () => {
        const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
        fetchMock.mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
        await callMaintenanceGas({ type: 'menu' }, 'test');
        expect(timeoutSpy).toHaveBeenLastCalledWith(10 * 1000);
        await callMaintenanceGas({ type: 'book' }, 'test', 25 * 1000);
        expect(timeoutSpy).toHaveBeenLastCalledWith(25 * 1000);
    });

    it('JSONでない本文ならnull', async () => {
        fetchMock.mockResolvedValue(new Response('<html>error</html>', { status: 200 }));
        expect(await callMaintenanceGas({ type: 'menu' }, 'test')).toBeNull();
    });

    it('HTTP 500ならnull', async () => {
        fetchMock.mockResolvedValue(new Response('{"ok":true}', { status: 500 }));
        expect(await callMaintenanceGas({ type: 'menu' }, 'test')).toBeNull();
    });

    it('通信失敗ならnull（ログにsecretを出さない）', async () => {
        fetchMock.mockRejectedValue(new Error('network'));
        expect(await callMaintenanceGas({ type: 'menu' }, 'test')).toBeNull();
        expect(JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain(
            'top-secret'
        );
    });
});

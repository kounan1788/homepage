import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const GAS_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * GASファイル（.gs）を1つの node:vm コンテキストに順に読み込み、そのコンテキストを返す。
 * 関数宣言はコンテキストのプロパティになるのでテストから呼べる。
 * const / let で宣言した定数はプロパティにならないため、テストでは関数だけを使う。
 *
 * @param files docs/gas/maintenance-booking/ からの相対ファイル名（読み込む順）
 * @param globals コンテキストに最初から入れておくグローバル値（GASのAPIの代用など）
 */
export function loadGas(files: string[], globals?: Record<string, unknown>): Record<string, any> {
    const ctx = vm.createContext(globals ?? {});
    for (const file of files) {
        const code = fs.readFileSync(path.join(GAS_DIR, file), 'utf8');
        vm.runInContext(code, ctx, { filename: file });
    }
    return ctx as Record<string, any>;
}

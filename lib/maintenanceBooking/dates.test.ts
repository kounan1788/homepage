import { describe, expect, it } from 'vitest';
import { formatJpDate, formatStart, todayInJst } from './dates';

describe('dates', () => {
    it('JSTの今日（UTCではまだ前日の深夜でも）', () => {
        expect(todayInJst(new Date('2026-11-30T15:30:00Z'))).toBe('2026-12-01');
        expect(todayInJst(new Date('2026-11-30T14:59:00Z'))).toBe('2026-11-30');
    });

    it('日付を「12月10日（木）」形式にする', () => {
        expect(formatJpDate('2026-12-10')).toBe('12月10日（木）');
        expect(formatJpDate('2026-12-13')).toBe('12月13日（日）');
    });

    it('開始時刻の先頭のゼロを除く', () => {
        expect(formatStart('09:00')).toBe('9:00');
        expect(formatStart('10:30')).toBe('10:30');
    });
});

import { describe, expect, it } from 'vitest';
import {
	BYTES_PER_MB,
	formatFileSizeMB,
	isFileSizeExceeded,
	parseFileSizeBytes,
	parseMaxFileSizeBytes,
} from '../src/services/sync/file-size-guard';

describe('File size guard', () => {
	it('converts megabyte limits to bytes and disables non-positive limits', () => {
		expect(parseMaxFileSizeBytes(0)).toBe(0);
		expect(parseMaxFileSizeBytes(-10)).toBe(0);
		expect(parseMaxFileSizeBytes(undefined)).toBe(0);
		expect(parseMaxFileSizeBytes(Number.NaN)).toBe(0);
		expect(parseMaxFileSizeBytes(50)).toBe(50 * BYTES_PER_MB);
	});

	it('parses both numeric sizes and Google Drive string sizes', () => {
		expect(parseFileSizeBytes(1024)).toBe(1024);
		expect(parseFileSizeBytes('52428800')).toBe(52_428_800);
		expect(parseFileSizeBytes('0')).toBe(0);
		expect(parseFileSizeBytes('')).toBeUndefined();
		expect(parseFileSizeBytes('invalid')).toBeUndefined();
		expect(parseFileSizeBytes(-5)).toBeUndefined();
	});

	it('flags only files strictly larger than the configured limit', () => {
		const fiftyMB = 50 * BYTES_PER_MB;
		expect(isFileSizeExceeded(fiftyMB + 1, 0)).toBe(false);
		expect(isFileSizeExceeded(fiftyMB, 50)).toBe(false);
		expect(isFileSizeExceeded(fiftyMB - 1, 50)).toBe(false);
		expect(isFileSizeExceeded(fiftyMB + 1, 50)).toBe(true);
		expect(isFileSizeExceeded(String(fiftyMB + 1024), 50)).toBe(true);
		expect(isFileSizeExceeded(undefined, 50)).toBe(false);
	});

	it('formats byte sizes in megabytes cleanly', () => {
		expect(formatFileSizeMB(BYTES_PER_MB)).toBe('1.0 MB');
		expect(formatFileSizeMB(Math.round(64.25 * BYTES_PER_MB))).toBe('64.3 MB');
	});
});

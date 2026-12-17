/**
 * File size safeguard preventing oversized files from saturating mobile memory or bandwidth.
 * Evaluates both local file stats and remote Google Drive metadata before reading or downloading.
 * @module services/sync/file-size-guard
 */

/** Number of bytes in one megabyte (binary MiB). */
export const BYTES_PER_MB = 1024 * 1024;

/**
 * Converts a configured megabyte limit into a byte threshold.
 *
 * @param maxFileSizeMB - Configured maximum file size in megabytes (0 or negative disables the limit).
 * @returns Byte threshold, or 0 when no limit is active.
 */
export const parseMaxFileSizeBytes = (maxFileSizeMB?: number): number => {
	if (typeof maxFileSizeMB !== 'number' || !Number.isFinite(maxFileSizeMB) || maxFileSizeMB <= 0) {
		return 0;
	}
	return maxFileSizeMB * BYTES_PER_MB;
};

/**
 * Parses a local numeric size or a Google Drive numeric string size into bytes.
 *
 * @param sizeBytes - Raw file size from Obsidian `TFile.stat.size` or Drive metadata `size`.
 * @returns Non-negative byte count, or undefined when unavailable.
 */
export const parseFileSizeBytes = (
	sizeBytes: number | string | undefined,
): number | undefined => {
	if (typeof sizeBytes === 'number') {
		return Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : undefined;
	}
	if (typeof sizeBytes === 'string' && sizeBytes.trim().length > 0) {
		const parsed = Number(sizeBytes);
		return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
	}
	return undefined;
};

/**
 * Checks whether a file exceeds the configured maximum sync file size.
 *
 * @param sizeBytes - File size in bytes (number or Google Drive string).
 * @param maxFileSizeMB - Configured maximum file size in megabytes (0 means unlimited).
 * @returns True when a limit is configured and the file strictly exceeds it.
 */
export const isFileSizeExceeded = (
	sizeBytes: number | string | undefined,
	maxFileSizeMB?: number,
): boolean => {
	const limitBytes = parseMaxFileSizeBytes(maxFileSizeMB);
	if (limitBytes <= 0) return false;

	const parsedSize = parseFileSizeBytes(sizeBytes);
	if (parsedSize === undefined) return false;

	return parsedSize > limitBytes;
};

/**
 * Formats a byte size into a concise megabyte label for activity logs.
 *
 * @param sizeBytes - File size in bytes.
 * @returns Human-readable megabyte string (e.g. "64.2 MB").
 */
export const formatFileSizeMB = (sizeBytes: number): string => {
	const mb = sizeBytes / BYTES_PER_MB;
	return `${mb.toFixed(1)} MB`;
};

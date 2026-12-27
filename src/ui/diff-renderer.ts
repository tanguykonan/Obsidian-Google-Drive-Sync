/**
 * Shared visual unified diff renderer and file-size formatting helpers for UI modals.
 * @module ui/diff-renderer
 */

import type { DiffLine } from '../services/sync/diff-service';

/**
 * Labels and empty-state text options for rendering a diff view.
 */
export interface DiffRenderOptions {
	/** Label appended to the added-lines counter (e.g. "revision lines" or "Drive lines"). */
	addedLabel: string;
	/** Label appended to the removed-lines counter (e.g. "local lines"). */
	removedLabel: string;
	/** Optional message displayed when both versions are identical (skips rendering the table). */
	identicalMessage?: string;
}

/**
 * Formats a byte count into a human-readable string.
 *
 * @param bytes - Size in bytes (string or number).
 * @returns Formatted size string (e.g. "12.4 KB").
 */
export const formatFileSize = (bytes?: string | number): string => {
	if (!bytes) return '0 B';
	const num = typeof bytes === 'string' ? parseInt(bytes, 10) : bytes;
	if (isNaN(num) || num <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB'];
	const idx = Math.min(
		Math.floor(Math.log(num) / Math.log(1024)),
		units.length - 1,
	);
	const value = num / Math.pow(1024, idx);
	return `${value.toFixed(1)} ${units[idx]}`;
};

/**
 * Renders a summary statistics bar and unified line-by-line diff table into a container element.
 *
 * @param containerEl - Parent DOM container.
 * @param diffLines - Computed line-by-line diff entries.
 * @param options - Counter labels and optional identical-content message.
 */
export const renderDiffViewer = (
	containerEl: HTMLElement,
	diffLines: DiffLine[],
	options: DiffRenderOptions,
): void => {
	const addedCount = diffLines.filter((l) => l.type === 'added').length;
	const removedCount = diffLines.filter((l) => l.type === 'removed').length;

	const statsBar = containerEl.createDiv({ cls: 'gdrive-diff-stats' });
	statsBar.createSpan({
		cls: 'gdrive-diff-stat mod-added',
		text: `+${addedCount} ${options.addedLabel}`,
	});
	statsBar.createSpan({
		cls: 'gdrive-diff-stat mod-removed',
		text: `-${removedCount} ${options.removedLabel}`,
	});

	if (options.identicalMessage && addedCount === 0 && removedCount === 0) {
		containerEl.createDiv({
			cls: 'gdrive-diff-identical',
			text: options.identicalMessage,
		});
		return;
	}

	const viewerEl = containerEl.createDiv({ cls: 'gdrive-diff-viewer' });

	for (const line of diffLines) {
		const rowEl = viewerEl.createDiv({
			cls: `gdrive-diff-row mod-${line.type}`,
		});

		const lineNumsEl = rowEl.createSpan({ cls: 'gdrive-diff-linenum' });
		const locNum =
			line.localLineNumber !== undefined ? String(line.localLineNumber) : '';
		const remNum =
			line.remoteLineNumber !== undefined ? String(line.remoteLineNumber) : '';
		lineNumsEl.setText(
			`${locNum.padStart(3, ' ')} ${remNum.padStart(3, ' ')}`,
		);

		const signEl = rowEl.createSpan({ cls: 'gdrive-diff-sign' });
		if (line.type === 'added') signEl.setText('+');
		else if (line.type === 'removed') signEl.setText('-');
		else signEl.setText(' ');

		const contentSpan = rowEl.createSpan({ cls: 'gdrive-diff-content' });
		contentSpan.setText(line.text || ' ');
	}
};

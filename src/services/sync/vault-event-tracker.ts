/**
 * Local vault event tracking, auto-push timer scheduling, and status bar state updates.
 * @module services/sync/vault-event-tracker
 */

import { Notice, TAbstractFile, TFile } from 'obsidian';
import type ObsidianGoogleDrive from '../../main';
import { push } from '../sync-push';
import { forgetSyncedHash, moveSyncedHash } from './reconcile';
import { isPathExcluded, parseExclusionPatterns } from './exclusion';
import { findConflictPairs } from './diff-service';
import { TIMINGS } from '../../constants';

/**
 * Cancels the currently pending automatic push timer, if any.
 *
 * @param plugin - Active plugin instance.
 */
export const clearAutoPushTimer = (plugin: ObsidianGoogleDrive): void => {
	if (plugin.autoPushTimer === undefined) return;
	window.clearTimeout(plugin.autoPushTimer);
	plugin.autoPushTimer = undefined;
};

/**
 * Schedules an automatic push operation after the configured inactivity delay.
 *
 * @param plugin - Active plugin instance.
 */
export const scheduleAutoPush = (plugin: ObsidianGoogleDrive): void => {
	clearAutoPushTimer(plugin);
	if (!plugin.settings.autoPush || plugin.syncing) return;

	plugin.autoPushTimer = window.setTimeout(() => {
		plugin.autoPushTimer = undefined;
		if (
			plugin.syncing ||
			!plugin.settings.autoPush ||
			!Object.keys(plugin.settings.operations).length
		) {
			return;
		}
		void push(plugin, true);
	}, TIMINGS.AUTO_PUSH_DELAY_MS);
};

/**
 * Restarts the auto-push timer when unresolved operations remain in the queue.
 *
 * @param plugin - Active plugin instance.
 */
export const resumeAutoPushIfNeeded = (plugin: ObsidianGoogleDrive): void => {
	if (Object.keys(plugin.settings.operations).length) {
		scheduleAutoPush(plugin);
	}
};

/**
 * Updates the status bar to reflect pending local modifications or idle/disconnected state.
 *
 * @param plugin - Active plugin instance.
 */
export const updateStatusBarPending = (plugin: ObsidianGoogleDrive): void => {
	if (plugin.syncing) return;
	const count = Object.keys(plugin.settings.operations).length;
	if (count > 0) {
		plugin.statusBar?.setStatus({ type: 'pending', count });
	} else {
		plugin.statusBar?.setStatus(
			plugin.settings.refreshToken
				? { type: 'idle' }
				: { type: 'disconnected' },
		);
	}
};

/**
 * Scans the vault for sync conflict copies and updates the status bar alert badge.
 *
 * @param plugin - Active plugin instance.
 */
export const updateConflictStatus = (plugin: ObsidianGoogleDrive): void => {
	if (plugin.syncing) return;
	const pairs = findConflictPairs(plugin.app.vault);
	if (pairs.length > 0) {
		plugin.statusBar?.setStatus({ type: 'conflict', count: pairs.length });
	} else {
		updateStatusBarPending(plugin);
	}
};

/**
 * Records a local file or folder creation in the pending operation queue.
 *
 * @param plugin - Active plugin instance.
 * @param file - Created vault file or folder.
 */
export const trackCreate = (
	plugin: ObsidianGoogleDrive,
	file: TAbstractFile,
): void => {
	const patterns = parseExclusionPatterns(
		plugin.settings.excludedPatterns || '',
	);
	if (isPathExcluded(file.path, patterns)) return;

	if (plugin.settings.operations[file.path] === 'delete') {
		if (file instanceof TFile) {
			plugin.settings.operations[file.path] = 'modify';
		} else {
			delete plugin.settings.operations[file.path];
		}
	} else {
		if (file.path.includes('"')) {
			new Notice(
				`File path ${file.path} contains double quotes and will not be synced.`,
			);
			return;
		}
		plugin.settings.operations[file.path] = 'create';
	}
	plugin.debouncedSaveSettings();
	scheduleAutoPush(plugin);
	updateStatusBarPending(plugin);
};

/**
 * Records a local file or folder deletion in the pending operation queue.
 *
 * @param plugin - Active plugin instance.
 * @param file - Deleted vault file or folder.
 */
export const trackDelete = (
	plugin: ObsidianGoogleDrive,
	file: TAbstractFile,
): void => {
	const patterns = parseExclusionPatterns(
		plugin.settings.excludedPatterns || '',
	);
	if (isPathExcluded(file.path, patterns)) return;

	if (plugin.settings.operations[file.path] === 'create') {
		delete plugin.settings.operations[file.path];
	} else if (!file.path.includes('"')) {
		plugin.settings.operations[file.path] = 'delete';
	}
	// The synchronized base belongs to the content, not to the queue: a deleted path
	// must not keep a stale hash that a re-created note would inherit.
	forgetSyncedHash(plugin.settings, file.path);
	plugin.debouncedSaveSettings();
	scheduleAutoPush(plugin);
	updateStatusBarPending(plugin);
};

/**
 * Records a local file modification in the pending operation queue.
 *
 * @param plugin - Active plugin instance.
 * @param file - Modified vault file.
 */
export const trackModify = (
	plugin: ObsidianGoogleDrive,
	file: TAbstractFile,
): void => {
	const patterns = parseExclusionPatterns(
		plugin.settings.excludedPatterns || '',
	);
	if (isPathExcluded(file.path, patterns)) return;

	const operation = plugin.settings.operations[file.path];
	if (operation === 'create' || operation === 'modify') {
		scheduleAutoPush(plugin);
		return;
	}
	plugin.settings.operations[file.path] = 'modify';
	plugin.debouncedSaveSettings();
	scheduleAutoPush(plugin);
	updateStatusBarPending(plugin);
};

/**
 * Records a local file or folder rename while carrying over its synchronized base hash.
 *
 * @param plugin - Active plugin instance.
 * @param file - Renamed vault file or folder.
 * @param oldPath - Previous vault path before the rename.
 */
export const trackRename = (
	plugin: ObsidianGoogleDrive,
	file: TAbstractFile,
	oldPath: string,
): void => {
	// Move the synchronized base first: the delete handler below forgets the old path.
	moveSyncedHash(plugin.settings, oldPath, file.path);
	trackDelete(plugin, { ...file, path: oldPath });
	trackCreate(plugin, file);
	plugin.debouncedSaveSettings();
};

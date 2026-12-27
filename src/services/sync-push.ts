/**
 * Synchronization Push service orchestrating deletions, uploads, modifications, and config sync.
 * @module services/sync-push
 */

import { Notice } from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import { pull } from './sync-pull';
import { ConfirmPushModal } from '../ui/confirm-push-modal';
import { activityLogger } from './sync/activity-log-service';
import { pushDeletes } from './sync/push/push-deletes';
import { pushCreates, pushModifies } from './sync/push/push-files';
import { pushConfigFiles } from './sync/push/push-configs';

/**
 * Pushes pending local vault changes to Google Drive.
 *
 * @param plugin - Plugin instance.
 * @param skipConfirmation - When true, bypasses the modal prompt (used in auto-push).
 */
export const push = async (
	plugin: ObsidianGoogleDrive,
	skipConfirmation = false,
): Promise<void> => {
	if (plugin.syncing) return;
	const initialOperations = Object.entries(plugin.settings.operations).sort(
		([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
	);

	const proceed =
		skipConfirmation ||
		(await new Promise<boolean>((resolve) => {
			new ConfirmPushModal(plugin, initialOperations, resolve).open();
		}));

	if (!proceed) return;

	activityLogger.log(
		'info',
		`Push initiated with ${initialOperations.length} pending operation(s)`,
	);

	const syncNotice = await plugin.startSync();
	try {
		if (!(await pull(plugin, true))) return;
		if (!(await plugin.drive.getRootFolderId(true))) {
			new Notice('Could not verify the Google Drive vault folder.');
			return;
		}

		const operations = Object.entries(plugin.settings.operations).filter(
			// A pathless operation is legacy state created from Drive entries that do not
			// belong to the vault file tree (see `isVaultEntry` in the pull service).
			([path]) => path !== '',
		);
		const deletes = operations.filter(([_, op]) => op === 'delete');
		const creates = operations.filter(([_, op]) => op === 'create');
		const modifies = operations.filter(([_, op]) => op === 'modify');

		const pathsToIds = Object.fromEntries(
			Object.entries(plugin.settings.driveIdToPath)
				.filter(([, path]) => path !== '')
				.map(([id, path]) => [path, id]),
		);

		const deleteResult = await pushDeletes(
			plugin,
			deletes,
			pathsToIds,
			skipConfirmation,
		);
		if (!deleteResult.ok) return;

		syncNotice.setMessage('Syncing (33%)');

		await pushCreates(plugin, creates, pathsToIds, syncNotice);
		await pushModifies(plugin, modifies, syncNotice);
		await pushConfigFiles(plugin, pathsToIds);

		// Operations are removed one by one as their file is uploaded or deleted.
		// Anything still queued here failed during this run and is retried by the
		// next automatic push instead of being silently forgotten.
		if (!(await plugin.endSync(syncNotice, false))) return;

		const remainingOperations = Object.values(plugin.settings.operations);
		const onlyBlockedDeletions =
			deleteResult.massDeletionBlocked &&
			remainingOperations.length > 0 &&
			remainingOperations.every((op) => op === 'delete');

		if (onlyBlockedDeletions) {
			// Avoid looping auto-push every minute while waiting for manual confirmation.
			plugin.clearAutoPushTimer?.();
		} else if (remainingOperations.length) {
			plugin.resumeAutoPushIfNeeded();
		}

		activityLogger.log('info', 'Push synchronization completed successfully');
		new Notice('Sync complete!');
	} finally {
		if (plugin.syncing) plugin.abortSync(syncNotice);
	}
};

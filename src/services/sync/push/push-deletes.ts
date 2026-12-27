/**
 * Remote deletion phase of push synchronization including mass-deletion protection.
 * @module services/sync/push/push-deletes
 */

import { Notice } from 'obsidian';
import type ObsidianGoogleDrive from '../../../main';
import { unSplitPath } from '../../../utils/path-utils';
import { forgetSyncedHash } from '../reconcile';
import { ConfirmMassDeleteModal } from '../../../ui/confirm-mass-delete-modal';
import {
	describeMassDeletion,
	isMassDeletion,
} from '../mass-delete-guard';
import { activityLogger } from '../activity-log-service';

/**
 * Outcome of executing the remote deletion phase during push.
 */
export interface PushDeletesResult {
	/** False when a fatal Drive API error occurred and the push must abort. */
	ok: boolean;
	/** True when the bulk-deletion guard blocked or the user cancelled remote deletions. */
	massDeletionBlocked: boolean;
}

/**
 * Executes pending local deletions (plus deleted `.obsidian` config files) on Google Drive,
 * enforcing mass-deletion safety checks before calling the batch deletion API.
 *
 * @param plugin - Active plugin instance.
 * @param initialDeletes - Queued `[path, 'delete']` entries.
 * @param pathsToIds - Vault-path to Drive-ID lookup map.
 * @param skipConfirmation - True during background auto-push (blocks bulk deletions silently).
 * @returns PushDeletesResult describing success and whether bulk deletion was blocked.
 */
export const pushDeletes = async (
	plugin: ObsidianGoogleDrive,
	initialDeletes: [string, string][],
	pathsToIds: Record<string, string>,
	skipConfirmation: boolean,
): Promise<PushDeletesResult> => {
	const adapter = plugin.app.vault.adapter;
	const deletes: [string, string][] = [...initialDeletes];
	const configSyncEnabled = plugin.settings.syncConfigFiles !== false;

	// When configuration sync is disabled the remote config files are left alone: they
	// are neither uploaded nor treated as locally deleted.
	const configOnDrive = configSyncEnabled
		? await plugin.drive.searchFiles({
				include: ['properties'],
				matches: [{ properties: { config: 'true' } }],
			})
		: [];
	if (!configOnDrive) {
		new Notice('An error occurred fetching Google Drive files.');
		return { ok: false, massDeletionBlocked: false };
	}

	await Promise.all(
		configOnDrive.map(async ({ properties }) => {
			const path = unSplitPath(properties);
			if (!(await adapter.exists(path))) {
				deletes.push([path, 'delete']);
			}
		}),
	);

	if (!deletes.length) {
		return { ok: true, massDeletionBlocked: false };
	}

	// Pair every queued deletion with the Drive ID that is supposed to hold it, and
	// never let the vault folder itself become a deletion target.
	const targets = deletes
		.map(([path]) => [path, pathsToIds[path]] as const)
		.filter(([, id]) => id !== plugin.settings.rootFolderId);

	// One Drive file can be referenced by more than one entry, and the batch endpoint
	// only needs each ID once.
	const uniqueIds = [
		...new Set(
			targets
				.map(([, id]) => id)
				.filter((id): id is string => Boolean(id)),
		),
	];

	targets
		.filter(([, id]) => !id)
		.forEach(([path]) => {
			delete plugin.settings.operations[path];
			activityLogger.log(
				'delete',
				'Skipped deletion, file not found on Google Drive',
				path,
			);
		});

	const knownFiles = Object.keys(plugin.settings.driveIdToPath).length;
	let deletionAllowed = true;
	let massDeletionBlocked = false;

	if (uniqueIds.length && isMassDeletion(uniqueIds.length, knownFiles)) {
		const deletingPaths = targets
			.filter(([, id]) => Boolean(id))
			.map(([path]) => path);

		if (skipConfirmation) {
			deletionAllowed = false;
			massDeletionBlocked = true;
			new Notice(
				`Google Drive sync blocked a bulk deletion: ${describeMassDeletion(
					uniqueIds.length,
					knownFiles,
				)}. The files stay on Drive and in the queue - use "Push to Google Drive" to review and confirm.`,
				12000,
			);
			activityLogger.log(
				'error',
				`Blocked bulk deletion of ${uniqueIds.length} file(s); manual push required`,
			);
		} else {
			deletionAllowed = await new Promise<boolean>((resolve) => {
				new ConfirmMassDeleteModal(
					plugin,
					deletingPaths,
					knownFiles,
					resolve,
				).open();
			});
			if (!deletionAllowed) {
				massDeletionBlocked = true;
				activityLogger.log(
					'info',
					`Bulk deletion of ${uniqueIds.length} file(s) cancelled by user`,
				);
			}
		}
	}

	if (uniqueIds.length && deletionAllowed) {
		const deleteRequest = await plugin.drive.batchDelete(uniqueIds);
		if (!deleteRequest) {
			new Notice('An error occurred deleting Google Drive files.');
			activityLogger.log('error', 'Failed to delete files on Google Drive');
			return { ok: false, massDeletionBlocked };
		}

		// Drop the ID mapping first: the file no longer exists on Drive, so any later
		// pull must not treat it as a remote file that is missing locally.
		uniqueIds.forEach((id) => delete plugin.settings.driveIdToPath[id]);

		targets
			.filter(([, id]) => Boolean(id))
			.forEach(([path]) => {
				delete plugin.settings.operations[path];
				forgetSyncedHash(plugin.settings, path);
				activityLogger.log(
					'delete',
					plugin.settings.useDriveTrash !== false
						? 'Moved file to Google Drive trash'
						: 'Deleted file from Google Drive permanently',
					path,
				);
			});
	}

	return { ok: true, massDeletionBlocked };
};

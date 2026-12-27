/**
 * Cleanup of remotely deleted `.obsidian` configuration files and folders during pull sync.
 * @module services/sync/pull/pull-config-cleanup
 */

import type ObsidianGoogleDrive from '../../../main';
import type { Change } from '../../../types';
import { foldersToBatches } from '../../drive-client';
import { isRemoteDeletion } from './pull-reconcile-ops';

/**
 * Deletes local `.obsidian` config files and folders that were removed on Google Drive,
 * honoring Obsidian's configured trash mode (`local`, `system`, or permanent removal).
 *
 * @param t - Active plugin instance.
 * @param changes - Drive changes feed entries.
 * @param removedPaths - Map of removed Drive file IDs to their previously known vault paths.
 * @param configSyncEnabled - Whether Obsidian configuration sync is enabled.
 */
export const deleteRemovedConfigs = async (
	t: ObsidianGoogleDrive,
	changes: Change[],
	removedPaths: Record<string, string | undefined>,
	configSyncEnabled: boolean,
): Promise<void> => {
	if (!configSyncEnabled) return;

	const { vault } = t.app;
	const adapter = vault.adapter;

	const configDeletions = await Promise.all(
		changes.filter(isRemoteDeletion).map(async ({ fileId }) => {
			const path = removedPaths[fileId];
			if (
				!path ||
				path.includes('plugins/google-drive-sync-plus') ||
				vault.getAbstractFileByPath(path)
			) {
				return undefined;
			}
			const stat = await adapter.stat(path);
			if (!stat) return undefined;
			return { path, type: stat.type };
		}),
	);

	let configDeletionsFiltered = configDeletions.filter(Boolean) as {
		path: string;
		type: 'file' | 'folder';
	}[];

	const vaultWithConfig = vault as unknown as {
		getConfig?: (key: string) => string;
	};
	const trashMethod =
		typeof vaultWithConfig.getConfig === 'function'
			? vaultWithConfig.getConfig('trashOption')
			: 'local';

	if (trashMethod === 'local' || trashMethod === 'system') {
		const deletionMethod =
			trashMethod === 'local'
				? adapter.trashLocal.bind(adapter)
				: adapter.trashSystem.bind(adapter);

		const folders = configDeletionsFiltered.filter(
			(file) => file.type === 'folder',
		);

		if (folders.length) {
			const maxDepth = Math.max(
				...folders.map(({ path }) => path.split('/').length),
			);

			for (let depth = 1; depth <= maxDepth; depth++) {
				const foldersToDelete = configDeletionsFiltered.filter(
					(file) =>
						file.type === 'folder' &&
						file.path.split('/').length === depth,
				);
				await Promise.all(
					foldersToDelete.map(({ path }) => deletionMethod(path)),
				);
				foldersToDelete.forEach(
					(folder) =>
						(configDeletionsFiltered = configDeletionsFiltered.filter(
							({ path }) =>
								!path.startsWith(folder.path + '/') &&
								path !== folder.path,
						)),
				);
			}
		}

		await Promise.all(
			configDeletionsFiltered.map(({ path }) => deletionMethod(path)),
		);
		return;
	}

	const deletedFiles = configDeletionsFiltered.filter(
		(file) => file.type === 'file',
	);
	await Promise.all(deletedFiles.map(({ path }) => adapter.remove(path)));

	const deletedFolders = configDeletionsFiltered.filter(
		(file) => file.type === 'folder',
	);
	const batches = foldersToBatches(deletedFolders.map(({ path }) => path));
	batches.reverse();

	for (const batch of batches) {
		await Promise.all(
			batch.map(async (folder) => {
				const list = await adapter.list(folder);
				if (list.files.length + list.folders.length) return;
				void adapter.rmdir(folder, false);
			}),
		);
	}
};

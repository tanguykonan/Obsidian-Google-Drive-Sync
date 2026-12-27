/**
 * Upload of modified `.obsidian` configuration folders and files during push sync.
 * @module services/sync/push/push-configs
 */

import { Notice } from 'obsidian';
import type ObsidianGoogleDrive from '../../../main';
import {
	batchAsync,
	fileNameFromPath,
	foldersToBatches,
} from '../../drive-client';
import { splitPath } from '../../../utils/path-utils';

/**
 * Ensures remote `.obsidian` parent folders exist and uploads or updates modified config files.
 *
 * SECURITY NOTE: `google-drive-sync-plus/data.json` is excluded by `getConfigFilesToSync`
 * because it contains sensitive OAuth tokens and device-local state.
 *
 * @param plugin - Active plugin instance.
 * @param pathsToIds - Mutable vault-path to Drive-ID lookup map updated with created IDs.
 */
export const pushConfigFiles = async (
	plugin: ObsidianGoogleDrive,
	pathsToIds: Record<string, string>,
): Promise<void> => {
	const adapter = plugin.app.vault.adapter;
	const configFilesToSync = await plugin.drive.getConfigFilesToSync();

	const foldersToCreate = new Set<string>();
	configFilesToSync.forEach((path) => {
		const parts = path.split('/');
		for (let i = 1; i < parts.length; i++) {
			foldersToCreate.add(parts.slice(0, i).join('/'));
		}
	});

	foldersToCreate.forEach((folder) => {
		if (pathsToIds[folder]) foldersToCreate.delete(folder);
	});

	if (foldersToCreate.size) {
		const batches = foldersToBatches(Array.from(foldersToCreate));

		for (const batch of batches) {
			await batchAsync(
				batch.map((folder) => async () => {
					const id = await plugin.drive.createFolder({
						name: folder.split('/').pop() || '',
						parent: pathsToIds[
							folder.split('/').slice(0, -1).join('/')
						],
						properties: {
							...splitPath(folder),
							config: 'true',
						},
						modifiedTime: new Date().toISOString(),
					});
					if (!id) {
						new Notice('An error occurred creating Google Drive folders.');
						return;
					}

					plugin.settings.driveIdToPath[id] = folder;
					pathsToIds[folder] = id;
				}),
			);
		}
	}

	await batchAsync(
		configFilesToSync.map((path) => async () => {
			if (pathsToIds[path]) {
				await plugin.drive.updateFile(
					pathsToIds[path],
					new Blob([await adapter.readBinary(path)]),
					{ modifiedTime: new Date().toISOString() },
				);
				return;
			}

			const id = await plugin.drive.uploadFile(
				new Blob([await adapter.readBinary(path)]),
				fileNameFromPath(path),
				pathsToIds[path.split('/').slice(0, -1).join('/')],
				{
					properties: { ...splitPath(path), config: 'true' },
					modifiedTime: new Date().toISOString(),
				},
			);
			if (!id) {
				new Notice('An error occurred creating Google Drive config files.');
				return;
			}

			plugin.settings.driveIdToPath[id] = path;
			pathsToIds[path] = id;
		}),
	);
};

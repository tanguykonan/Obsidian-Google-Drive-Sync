/**
 * Upload of created folders, created notes, and modified notes during push sync.
 * @module services/sync/push/push-files
 */

import { Notice, TFile, TFolder } from 'obsidian';
import type ObsidianGoogleDrive from '../../../main';
import {
	batchAsync,
	foldersToBatches,
	getSyncMessage,
} from '../../drive-client';
import { splitPath } from '../../../utils/path-utils';
import { computeMd5 } from '../hash-service';
import { rememberSyncedHash } from '../reconcile';
import {
	formatFileSizeMB,
	isFileSizeExceeded,
	parseFileSizeBytes,
} from '../file-size-guard';
import { activityLogger } from '../activity-log-service';
import { encryptData, isEncrypted } from '../../crypto/crypto-service';

const prepareUploadPayload = async (
	plugin: ObsidianGoogleDrive,
	file: TFile,
): Promise<{ payload: ArrayBuffer; plainMd5: string }> => {
	let rawData = await plugin.app.vault.readBinary(file);
	// The base of the three-way reconciliation is always the plaintext, the
	// same value pull computes after decrypting the remote copy.
	const plainMd5 = computeMd5(rawData);
	if (
		plugin.settings.e2eeEnabled &&
		plugin.settings.e2eePassword &&
		!isEncrypted(rawData)
	) {
		rawData = await encryptData(rawData, plugin.settings.e2eePassword);
	}
	return { payload: rawData, plainMd5 };
};

/**
 * Creates queued folders and uploads queued new files to Google Drive.
 *
 * @param plugin - Active plugin instance.
 * @param creates - Queued `[path, 'create']` entries.
 * @param pathsToIds - Mutable vault-path to Drive-ID lookup map updated with created IDs.
 * @param syncNotice - Active progress Notice.
 */
export const pushCreates = async (
	plugin: ObsidianGoogleDrive,
	creates: [string, string][],
	pathsToIds: Record<string, string>,
	syncNotice: Notice,
): Promise<void> => {
	if (!creates.length) return;

	const { vault } = plugin.app;
	let completed = 0;
	const files = creates.map(([path]) => vault.getAbstractFileByPath(path));

	const folders = files.filter(
		(file): file is TFolder => file instanceof TFolder,
	);

	if (folders.length) {
		const batches = foldersToBatches(folders);

		for (const batch of batches) {
			await batchAsync(
				batch.map((folder) => async () => {
					const id = await plugin.drive.createFolder({
						name: folder.name,
						parent: folder.parent
							? pathsToIds[folder.parent.path]
							: undefined,
						properties: splitPath(folder.path),
						modifiedTime: new Date().toISOString(),
					});
					if (!id) {
						new Notice('An error occurred creating Google Drive folders.');
						return;
					}

					completed++;
					syncNotice.setMessage(
						getSyncMessage(33, 66, completed, files.length),
					);

					plugin.settings.driveIdToPath[id] = folder.path;
					pathsToIds[folder.path] = id;
					delete plugin.settings.operations[folder.path];
				}),
			);
		}
	}

	const notes = files.filter((file): file is TFile => file instanceof TFile);

	await batchAsync(
		notes.map((note) => async () => {
			const noteSize = parseFileSizeBytes(note.stat?.size);
			if (isFileSizeExceeded(noteSize, plugin.settings.maxFileSizeMB)) {
				completed++;
				delete plugin.settings.operations[note.path];
				activityLogger.log(
					'info',
					`Skipped large file (${formatFileSizeMB(noteSize ?? 0)} exceeds ${plugin.settings.maxFileSizeMB} MB limit)`,
					note.path,
				);
				return;
			}

			const { payload, plainMd5 } = await prepareUploadPayload(plugin, note);
			const id = await plugin.drive.uploadFile(
				new Blob([payload]),
				note.name,
				note.parent ? pathsToIds[note.parent.path] : undefined,
				{
					properties: splitPath(note.path),
					modifiedTime: new Date().toISOString(),
				},
			);
			if (!id) {
				new Notice('An error occurred creating Google Drive files.');
				return;
			}

			completed++;
			syncNotice.setMessage(getSyncMessage(33, 66, completed, files.length));

			plugin.settings.driveIdToPath[id] = note.path;
			rememberSyncedHash(plugin.settings, note.path, plainMd5);
			delete plugin.settings.operations[note.path];
			activityLogger.log(
				'push',
				'Uploaded new note to Google Drive',
				note.path,
			);
		}),
	);
};

/**
 * Uploads queued local file modifications to their existing Google Drive counterparts.
 *
 * @param plugin - Active plugin instance.
 * @param modifies - Queued `[path, 'modify']` entries.
 * @param syncNotice - Active progress Notice.
 */
export const pushModifies = async (
	plugin: ObsidianGoogleDrive,
	modifies: [string, string][],
	syncNotice: Notice,
): Promise<void> => {
	if (!modifies.length) return;

	const { vault } = plugin.app;
	let completed = 0;
	const files = modifies
		.map(([path]) => vault.getFileByPath(path))
		.filter((file): file is TFile => file instanceof TFile);

	const pathToId = Object.fromEntries(
		Object.entries(plugin.settings.driveIdToPath).map(([id, path]) => [
			path,
			id,
		]),
	);

	await batchAsync(
		files.map((file) => async () => {
			const fileSize = parseFileSizeBytes(file.stat?.size);
			if (isFileSizeExceeded(fileSize, plugin.settings.maxFileSizeMB)) {
				completed++;
				delete plugin.settings.operations[file.path];
				activityLogger.log(
					'info',
					`Skipped large file (${formatFileSizeMB(fileSize ?? 0)} exceeds ${plugin.settings.maxFileSizeMB} MB limit)`,
					file.path,
				);
				return;
			}

			const { payload, plainMd5 } = await prepareUploadPayload(plugin, file);
			const id = await plugin.drive.updateFile(
				pathToId[file.path] as string,
				new Blob([payload]),
				{ modifiedTime: new Date().toISOString() },
			);
			if (!id) {
				new Notice('An error occurred modifying Google Drive files.');
				return;
			}

			completed++;
			rememberSyncedHash(plugin.settings, file.path, plainMd5);
			delete plugin.settings.operations[file.path];
			activityLogger.log('push', 'Updated note on Google Drive', file.path);
			syncNotice.setMessage(getSyncMessage(66, 99, completed, files.length));
		}),
	);
};

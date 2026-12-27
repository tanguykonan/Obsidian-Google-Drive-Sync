/**
 * Batch remote deletion and minimal local folder/file deletion utilities.
 * @module services/drive/drive-batch
 */

import { TAbstractFile, TFolder } from 'obsidian';
import type ObsidianGoogleDrive from '../../main';
import type { DriveAgent } from '../drive-agent';

/**
 * Builds the nested HTTP request of one batch entry.
 *
 * Deleting through `DELETE /drive/v3/files/{id}` removes the file permanently and skips
 * the Drive trash entirely, so a wrong rename, a sync mistake, or a mis-click in Obsidian
 * destroyed the only remote copy. `PATCH {"trashed":true}` keeps the file recoverable
 * from the Drive trash for 30 days, which is what every other sync tool does.
 *
 * @param fileId - Google Drive file ID.
 * @param useTrash - Whether to move the file to the Drive trash instead of deleting it.
 * @returns HTTP request lines of the batch entry.
 */
const buildDeleteRequest = (fileId: string, useTrash: boolean): string[] =>
	useTrash
		? [
				`PATCH /drive/v3/files/${fileId} HTTP/1.1`,
				'Content-Type: application/json',
				'',
				'{"trashed":true}',
			]
		: [`DELETE /drive/v3/files/${fileId} HTTP/1.1`, ''];

/**
 * Creates batch remote deletion and minimal-operation local deletion helpers.
 *
 * @param t - Plugin instance.
 * @param drive - Configured Drive HTTP transport agent.
 * @returns Object exposing batchDelete and deleteFilesMinimumOperations.
 */
export const createDriveBatchDelete = (
	t: ObsidianGoogleDrive,
	drive: DriveAgent,
) => {
	const batchDelete = async (ids: string[]): Promise<boolean | undefined> => {
		// The vault's root folder on Drive must never be deleted: `driveIdToPath` used to map
		// it to the empty vault path, which turned it into a regular deletion candidate.
		const targets = [
			...new Set(
				ids.filter((id) => Boolean(id) && id !== t.settings.rootFolderId),
			),
		];
		if (!targets.length) return true;

		const useTrash = t.settings.useDriveTrash !== false;

		for (let offset = 0; offset < targets.length; offset += 100) {
			const batch = targets.slice(offset, offset + 100);
			const boundary = `batch_${crypto.randomUUID()}`;
			const body =
				batch
					.map((fileId, index) =>
						[
							`--${boundary}`,
							'Content-Type: application/http',
							`Content-ID: <request_${offset + index + 1}>`,
							'',
							...buildDeleteRequest(fileId, useTrash),
						].join('\r\n'),
					)
					.concat(`--${boundary}--`)
					.join('\r\n') + '\r\n';

			const response = await drive.post('batch/drive/v3', {
				headers: {
					'Content-Type': `multipart/mixed; boundary=${boundary}`,
				},
				body,
			});
			if (!response.ok) return undefined;

			const result = await response.text();
			const statuses = Array.from(
				result.matchAll(/HTTP\/1\.1 (\d{3})/g),
				(match) => Number(match[1]),
			);
			// `404 Not Found` means the file is already gone (deleted from another device,
			// or removed by hand in Drive). The deletion goal is met, so it must not fail
			// the whole push and block every other pending change.
			if (
				statuses.length !== batch.length ||
				statuses.some(
					(status) => status !== 404 && (status < 200 || status >= 300),
				)
			) {
				return undefined;
			}
		}

		return true;
	};

	const deleteFilesMinimumOperations = async (
		files: (TAbstractFile | null | undefined)[],
	): Promise<void> => {
		let validFiles = files.filter(
			(file): file is TAbstractFile => file instanceof TAbstractFile,
		);
		const folders = validFiles.filter((file) => file instanceof TFolder);

		if (folders.length) {
			const maxDepth = Math.max(
				...folders.map(({ path }) => path.split('/').length),
			);

			for (let depth = 1; depth <= maxDepth; depth++) {
				const foldersToDelete = validFiles.filter(
					(file) =>
						file instanceof TFolder &&
						file.path.split('/').length === depth,
				);
				await Promise.all(
					foldersToDelete.map((folder) => t.deleteFile(folder)),
				);
				foldersToDelete.forEach((folder) => {
					validFiles = validFiles.filter(
						({ path }) =>
							!path.startsWith(folder.path + '/') &&
							path !== folder.path,
					);
				});
			}
		}

		await Promise.all(validFiles.map((file) => t.deleteFile(file)));
	};

	return {
		batchDelete,
		deleteFilesMinimumOperations,
	};
};

/**
 * Remote folder creation, file download, E2EE decryption, and three-way reconciliation for pull sync.
 * @module services/sync/pull/pull-upsert
 */

import { Notice, TFile } from 'obsidian';
import type ObsidianGoogleDrive from '../../../main';
import type { FileMetadata } from '../../../types';
import {
	batchAsync,
	folderMimeType,
	foldersToBatches,
	getSyncMessage,
	isDownloadableFile,
	unSplitPath,
} from '../../drive-client';
import { computeMd5 } from '../hash-service';
import {
	decideSync,
	getSyncedHash,
	rememberSyncedHash,
} from '../reconcile';
import {
	resolveConflictCopy,
	resolveLocalConflictCopy,
} from '../conflict-manager';
import { activityLogger } from '../activity-log-service';
import {
	formatFileSizeMB,
	isFileSizeExceeded,
	parseFileSizeBytes,
} from '../file-size-guard';
import { decryptData, isEncrypted } from '../../crypto/crypto-service';

const readLocalPlaintext = async (
	t: ObsidianGoogleDrive,
	path: string,
	localFile: TFile | boolean,
): Promise<{
	localMd5?: string;
	localPlain?: ArrayBuffer;
	wasLocalEncrypted: boolean;
}> => {
	if (!localFile) return { wasLocalEncrypted: false };

	const { vault } = t.app;
	let localContent: ArrayBuffer;
	try {
		localContent =
			localFile instanceof TFile
				? await vault.readBinary(localFile)
				: await vault.adapter.readBinary(path);
	} catch (readErr) {
		console.warn(
			`Could not read local file for hash comparison: ${path}`,
			readErr,
		);
		return { wasLocalEncrypted: false };
	}

	// If local content was stored encrypted (e.g. from a manual Drive
	// download), decrypt it first: the stored hash is always the plaintext.
	let localDecrypted = localContent;
	let wasLocalEncrypted = false;
	if (isEncrypted(localContent) && t.settings.e2eePassword) {
		try {
			localDecrypted = await decryptData(
				localContent,
				t.settings.e2eePassword,
			);
			wasLocalEncrypted = true;
		} catch {
			// Ignore decryption error, fallback to raw comparison
		}
	}

	return {
		localMd5: computeMd5(localDecrypted),
		localPlain: localDecrypted,
		wasLocalEncrypted,
	};
};

/**
 * Downloads, decrypts, reconciles, and writes remote folders and files into the local vault.
 *
 * @param t - Active plugin instance.
 * @param recentlyModified - Remote Drive entries modified since the last checkpoint.
 * @param isConfigPath - Predicate identifying `.obsidian` configuration paths.
 * @param syncNotice - Optional progress Notice to update during downloads.
 */
export const upsertRemoteFiles = async (
	t: ObsidianGoogleDrive,
	recentlyModified: FileMetadata[],
	isConfigPath: (path: string) => boolean,
	syncNotice?: Notice,
): Promise<void> => {
	const { vault } = t.app;
	const adapter = vault.adapter;

	const newFolders = recentlyModified.filter(
		({ mimeType }) => mimeType === folderMimeType,
	);

	if (newFolders.length) {
		const batches = foldersToBatches(
			newFolders.map(({ properties }) => unSplitPath(properties)),
		);

		for (const batch of batches) {
			await Promise.all(
				batch.map(async (folder) => {
					delete t.settings.operations[folder];
					if (
						vault.getFolderByPath(folder) ||
						(await adapter.exists(folder))
					) {
						return;
					}
					return t.createFolder(folder);
				}),
			);
		}
	}

	let completed = 0;
	const newNotes = recentlyModified.filter(({ mimeType }) =>
		isDownloadableFile(mimeType),
	);

	const skippedDocs = recentlyModified.filter(
		({ mimeType }) =>
			mimeType !== folderMimeType && !isDownloadableFile(mimeType),
	);
	for (const doc of skippedDocs) {
		const docPath = unSplitPath(doc.properties);
		activityLogger.log(
			'info',
			'Skipped Google Workspace file (cannot be downloaded as binary)',
			docPath,
		);
	}

	await batchAsync(
		newNotes.map((file: FileMetadata) => async () => {
			const path = unSplitPath(file.properties);
			// `adapter.exists()` is also true for folders, which cannot be compared
			// with a file payload; only treat real files as a local counterpart.
			const localFile =
				vault.getFileByPath(path) ||
				(await adapter.stat(path))?.type === 'file';

			completed++;

			const remoteSize = parseFileSizeBytes(file.size);
			if (isFileSizeExceeded(remoteSize, t.settings.maxFileSizeMB)) {
				activityLogger.log(
					'info',
					`Skipped large remote file (${formatFileSizeMB(remoteSize ?? 0)} exceeds ${t.settings.maxFileSizeMB} MB limit)`,
					path,
				);
				return;
			}

			let content = await t.drive.getFile(file.id).arrayBuffer();

			if (isEncrypted(content)) {
				if (!t.settings.e2eePassword) {
					new Notice(`E2EE password required to decrypt ${path}.`, 6000);
					activityLogger.log(
						'error',
						`Cannot decrypt ${path}: missing E2EE password`,
					);
					return;
				}
				try {
					content = await decryptData(content, t.settings.e2eePassword);
				} catch {
					new Notice(
						`E2EE decryption failed for ${path}. Invalid password?`,
						6000,
					);
					activityLogger.log(
						'error',
						`Decryption failed for ${path}: invalid password or corrupted data`,
					);
					return;
				}
			}

			const remoteMd5 = computeMd5(content);
			const { localMd5, localPlain, wasLocalEncrypted } =
				await readLocalPlaintext(t, path, localFile);

			const baseHash = getSyncedHash(t.settings, path);
			const pendingOp = t.settings.operations[path];
			const rawDecision = decideSync({
				localHash: localMd5,
				remoteHash: remoteMd5,
				baseHash,
			});

			// Without a recorded base hash (for example on the first pull after upgrading,
			// or for synced `.obsidian` config files), only flag a conflict when the local
			// vault actually has a pending create/modify operation on a regular note.
			const decision =
				rawDecision === 'conflict' &&
				(isConfigPath(path) ||
					(!baseHash &&
						pendingOp !== 'modify' &&
						pendingOp !== 'create'))
					? 'remote-wins'
					: rawDecision;

			if (decision === 'unchanged') {
				delete t.settings.operations[path];
				rememberSyncedHash(t.settings, path, remoteMd5);
				// If the local file on disk was encrypted, write the decrypted plaintext now
				if (wasLocalEncrypted && localFile instanceof TFile) {
					await t.modifyFile(localFile, content, file.modifiedTime);
				}
				return;
			}

			if (decision === 'local-wins') {
				// Drive still holds the content that was synchronized last time, so the
				// local copy is the only thing that changed: keep it and make sure the
				// push at the end of this cycle uploads it.
				t.settings.operations[path] = 'modify';
				return;
			}

			if (decision === 'conflict') {
				// Both sides changed since the last sync, so exactly one of them can keep
				// the note. The newer version wins and the older one is preserved in a
				// timestamped copy: keeping the local file unconditionally reverted the
				// freshly edited remote note on every device that still had an older copy.
				const remoteTime = new Date(file.modifiedTime ?? 0).getTime();
				const localTime =
					localFile instanceof TFile
						? (localFile.stat?.mtime ?? 0)
						: ((await adapter.stat(path))?.mtime ?? 0);

				if (localPlain && localTime > 0 && remoteTime > localTime) {
					await resolveLocalConflictCopy(t, path, localPlain, localTime);
					if (localFile instanceof TFile) {
						await t.modifyFile(localFile, content, file.modifiedTime);
					} else {
						await t.upsertFile(path, content, file.modifiedTime);
					}
					// Recorded only after the write: a failed download must not claim
					// that the note already matches Drive.
					rememberSyncedHash(t.settings, path, remoteMd5);
					delete t.settings.operations[path];
					return;
				}

				await resolveConflictCopy(t, path, content, file.modifiedTime);
				// Remember the remote version that was just preserved, so later pulls do
				// not copy the same content again, and keep the local version queued:
				// it is the newer one, and the remote copy above is already safe.
				rememberSyncedHash(t.settings, path, remoteMd5);
				t.settings.operations[path] = 'modify';
				return;
			}

			syncNotice?.setMessage(
				getSyncMessage(33, 100, completed, newNotes.length),
			);

			if (localFile instanceof TFile) {
				activityLogger.log('pull', 'Updated note from Google Drive', path);
				await t.modifyFile(localFile, content, file.modifiedTime);
			} else {
				activityLogger.log(
					'pull',
					'Downloaded new file from Google Drive',
					path,
				);
				await t.upsertFile(path, content, file.modifiedTime);
			}

			// Drive is the only side that changed: the downloaded content becomes the
			// new base for the next reconciliation and the local file now matches it,
			// so no upload is pending for this path any more. Recorded after the write,
			// so a failed download cannot mark the note as synchronized.
			rememberSyncedHash(t.settings, path, remoteMd5);
			delete t.settings.operations[path];
		}),
	);
};

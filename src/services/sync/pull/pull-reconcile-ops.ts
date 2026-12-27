/**
 * Local operation queue reconciliation and remote deletion resolution for pull sync.
 * @module services/sync/pull/pull-reconcile-ops
 */

import { TAbstractFile, TFile, TFolder } from 'obsidian';
import type ObsidianGoogleDrive from '../../../main';
import type { Change, FileMetadata } from '../../../types';
import { unSplitPath } from '../../drive-client';

/**
 * Checks whether a Drive change feed entry represents a remote deletion or trash action.
 *
 * A file removed from the Drive web UI is only moved to the trash, which the
 * changes feed reports as `removed: false` with `file.trashed: true`. Such files
 * are excluded from `searchFiles`, so ignoring the flag left the local copy in
 * place forever - and later local edits were pushed back into the trash, where
 * they are invisible.
 *
 * @param change - Single change record from Google Drive changes feed.
 * @returns True if the file was permanently removed or moved to Drive trash.
 */
export const isRemoteDeletion = ({ removed, file }: Change): boolean =>
	removed || file?.trashed === true;

/**
 * Reconciles pending local operations against known cloud paths and currently loaded vault files.
 *
 * @param t - Active plugin instance.
 * @param recentlyModified - Remote vault entries modified since the last checkpoint.
 * @param isSyncedPath - Predicate returning true when a vault path is not excluded.
 */
export const reconcileLocalOperations = (
	t: ObsidianGoogleDrive,
	recentlyModified: FileMetadata[],
	isSyncedPath: (path: string) => boolean,
): void => {
	const { vault } = t.app;

	const cloudSet = new Set(
		Object.values(t.settings.driveIdToPath).filter(
			(path) =>
				path !== '' &&
				isSyncedPath(path) &&
				!path.startsWith(vault.configDir + '/') &&
				path !== vault.configDir,
		),
	);

	const localSet = new Set(
		vault
			.getAllLoadedFiles()
			.map((file) => file.path)
			.filter((path) => path !== '/' && isSyncedPath(path)),
	);

	cloudSet.forEach((path) => {
		if (!localSet.has(path)) {
			t.settings.operations[path] = 'delete';
		}
	});

	for (const path in t.settings.operations) {
		if (!path) {
			// Legacy state written before empty paths were filtered out.
			delete t.settings.operations[path];
			continue;
		}

		if (!isSyncedPath(path)) {
			// Excluded paths must never be queued for upload.
			delete t.settings.operations[path];
			continue;
		}

		if (
			path === vault.configDir ||
			path.startsWith(vault.configDir + '/')
		) {
			continue;
		}

		const operation = t.settings.operations[path];
		const existsLocally = localSet.has(path);

		if (operation === 'delete' && existsLocally) {
			t.settings.operations[path] = 'modify';
		} else if (operation === 'create' && !existsLocally) {
			delete t.settings.operations[path];
		} else if (operation === 'modify' && !existsLocally) {
			t.settings.operations[path] = 'delete';
		}
	}

	recentlyModified.forEach(({ properties }) =>
		cloudSet.add(unSplitPath(properties)),
	);

	localSet.forEach((path) => {
		if (!cloudSet.has(path)) {
			t.settings.operations[path] = 'create';
		}
	});
};

/**
 * Extracts remotely deleted vault items from the Drive changes feed and drops their Drive ID mappings.
 *
 * @param t - Active plugin instance.
 * @param changes - Drive changes feed entries.
 * @returns Map of deleted Drive file IDs to paths plus matched local vault files/folders.
 */
export const collectRemoteDeletions = (
	t: ObsidianGoogleDrive,
	changes: Change[],
): {
	removedPaths: Record<string, string | undefined>;
	deletions: (TAbstractFile | null | undefined)[];
} => {
	const { vault } = t.app;

	const removedPaths = Object.fromEntries(
		changes
			.filter(isRemoteDeletion)
			.map(({ fileId }) => [fileId, t.settings.driveIdToPath[fileId]]),
	);

	const deletions = changes.filter(isRemoteDeletion).map(({ fileId }) => {
		const path = t.settings.driveIdToPath[fileId];
		if (!path) return undefined;
		delete t.settings.driveIdToPath[fileId];

		const file = vault.getAbstractFileByPath(path);

		if (!file && t.settings.operations[path] === 'delete') {
			delete t.settings.operations[path];
			return undefined;
		}
		return file;
	});

	return { removedPaths, deletions };
};

/**
 * Applies remotely deleted files and folders to the local vault while preserving locally modified files
 * and folders that still contain surviving local-only children.
 *
 * @param t - Active plugin instance.
 * @param deletions - Candidate local files and folders deleted remotely.
 * @param pathToId - Current vault-path to Drive-ID lookup map.
 */
export const applyRemoteDeletions = async (
	t: ObsidianGoogleDrive,
	deletions: (TAbstractFile | null | undefined)[],
	pathToId: Record<string, string>,
): Promise<void> => {
	const deletedFiles = deletions
		.filter((file): file is TFile => file instanceof TFile)
		.filter((file: TFile) => {
			if (t.settings.operations[file.path] === 'modify') {
				if (!pathToId[file.path]) {
					t.settings.operations[file.path] = 'create';
				}
				return false;
			}
			return true;
		});

	const deletionPaths = deletions.map((file) => file?.path);

	const deletedFolders = deletions
		.filter((folder): folder is TFolder => folder instanceof TFolder)
		.filter((folder: TFolder) => {
			// The folder still exists on Drive (it was recreated there), keep it.
			if (pathToId[folder.path]) return false;

			const hasSurvivingChildren = folder.children.some(
				({ path }) => !deletionPaths.includes(path),
			);
			if (hasSurvivingChildren) {
				// Local-only content lives inside: removing the folder would
				// discard files that were never uploaded. Keep the folder and
				// re-create it on Drive so the surviving notes have a parent.
				t.settings.operations[folder.path] = 'create';
				return false;
			}

			// Everything it contained was deleted remotely too, so the folder
			// goes away locally. It must not be queued for re-creation either:
			// that would resurrect it on Drive on the next push.
			return true;
		});

	await t.drive.deleteFilesMinimumOperations([
		...deletedFolders,
		...deletedFiles,
	]);
};

/**
 * Synchronization Pull service orchestrating Drive change discovery, reconciliation, upserts, and cleanup.
 * @module services/sync-pull
 */

import { Notice } from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import type { FileMetadata } from '../types';
import { unSplitPath } from './drive-client';
import { refreshAccessToken } from './drive-agent';
import { activityLogger } from './sync/activity-log-service';
import { isPathExcluded, parseExclusionPatterns } from './sync/exclusion';
import {
	applyRemoteDeletions,
	collectRemoteDeletions,
	reconcileLocalOperations,
} from './sync/pull/pull-reconcile-ops';
import { upsertRemoteFiles } from './sync/pull/pull-upsert';
import { deleteRemovedConfigs } from './sync/pull/pull-config-cleanup';

/**
 * Pulls remote additions, modifications, and deletions from Google Drive into the local vault.
 * Performs three-way reconciliation against previously synced plaintext hashes and enforces exclusion and file-size rules.
 *
 * @param t - Active plugin instance.
 * @param silenceNotices - When true, suppresses standalone progress notices (used by push, reset, and auto-pull).
 * @returns Promise resolving to true when the pull completed without fatal errors.
 */
export const pull = async (
	t: ObsidianGoogleDrive,
	silenceNotices = false,
): Promise<boolean> => {
	let syncNotice: Notice | undefined = undefined;

	if (!silenceNotices) {
		if (t.syncing) return false;
		syncNotice = await t.startSync();
	}

	try {
		const { vault } = t.app;

		/**
		 * Tells whether a remote Drive entry belongs to the vault file tree.
		 *
		 * Entries without a `path` custom property are not vault files: the sync root folder
		 * only carries `vault` metadata, and files dropped straight into the Drive folder have
		 * no metadata at all.
		 */
		const isVaultEntry = ({ id, properties }: FileMetadata): boolean =>
			id !== t.settings.rootFolderId && unSplitPath(properties) !== '';

		const exclusionPatterns = parseExclusionPatterns(
			t.settings.excludedPatterns || '',
		);
		const isSyncedPath = (path: string): boolean =>
			!isPathExcluded(path, exclusionPatterns);
		const configSyncEnabled = t.settings.syncConfigFiles !== false;
		const isConfigPath = (path: string): boolean =>
			path === vault.configDir || path.startsWith(vault.configDir + '/');

		if (!t.accessToken.token) {
			if (!(await refreshAccessToken(t))) {
				new Notice('Failed to refresh access token. Please re-authenticate.');
				t.abortSync(syncNotice);
				return false;
			}
		}

		// Everything that happens after this instant must be picked up by the next sync,
		// so the checkpoint can never overtake a remote change that was not downloaded.
		t.syncWindowStartedAt = Date.now();

		const remoteFiles = await t.drive.searchFiles({
			include: ['id', 'modifiedTime', 'properties', 'mimeType', 'size'],
			matches: [
				{
					modifiedTime: {
						gt: new Date(t.settings.lastSyncedAt).toISOString(),
					},
				},
			],
		});
		if (!remoteFiles) {
			new Notice('An error occurred fetching Google Drive files.');
			t.abortSync(syncNotice);
			return false;
		}
		const recentlyModified = remoteFiles
			.filter(isVaultEntry)
			.filter(({ properties }) => {
				const path = unSplitPath(properties);
				if (!configSyncEnabled && isConfigPath(path)) return false;
				return isSyncedPath(path);
			});

		reconcileLocalOperations(t, recentlyModified, isSyncedPath);

		const feed = await t.drive.getChanges(t.settings.changesToken);
		if (!feed) {
			new Notice('An error occurred fetching Google Drive changes.');
			t.abortSync(syncNotice);
			return false;
		}
		if (feed.newStartPageToken) {
			// Resume exactly where this read stopped, even if the sync fails later.
			t.pendingChangesToken = feed.newStartPageToken;
		}
		const changes = feed.changes;

		const { removedPaths, deletions } = collectRemoteDeletions(t, changes);

		if (!recentlyModified.length && !deletions.length) {
			if (silenceNotices) return true;
			const ended = await t.endSync(syncNotice);
			if (ended) new Notice("You're up to date!");
			return ended;
		}

		const pathToId = Object.fromEntries(
			Object.entries(t.settings.driveIdToPath)
				.filter(([, path]) => path !== '')
				.map(([id, path]) => [path, id]),
		);

		recentlyModified.forEach(({ id, properties }) => {
			pathToId[unSplitPath(properties)] = id;
		});
		t.settings.driveIdToPath = Object.fromEntries(
			Object.entries(pathToId).map(([path, id]) => [id, path]),
		);

		await applyRemoteDeletions(t, deletions, pathToId);
		syncNotice?.setMessage('Syncing (33%)');

		await upsertRemoteFiles(t, recentlyModified, isConfigPath, syncNotice);
		await deleteRemovedConfigs(t, changes, removedPaths, configSyncEnabled);

		if (silenceNotices) return true;

		const ended = await t.endSync(syncNotice);
		if (ended) {
			activityLogger.log('info', 'Pull synchronization completed successfully');
			new Notice('Files have been synced from Google Drive!');
		}
		return ended;
	} catch (error) {
		t.abortSync(syncNotice);
		activityLogger.log(
			'error',
			`Pull failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		new Notice('Sync failed unexpectedly. Please try again.');
		console.error('Google Drive pull failed', error);
		return false;
	}
};

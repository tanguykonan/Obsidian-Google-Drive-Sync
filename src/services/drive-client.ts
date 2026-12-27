/**
 * High-level Google Drive API client facade composing query, CRUD, revision, batch, and config modules.
 * @module services/drive-client
 */

import { requestUrl } from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import { fileNameFromPath, splitPath, unSplitPath } from '../utils/path-utils';
import { batchAsync, foldersToBatches, getSyncMessage } from '../utils/batch';
import { getDriveAgent } from './drive-agent';
import { ENDPOINTS } from '../constants';
import {
	createDriveSearch,
	folderMimeType,
	isDownloadableFile,
} from './drive/drive-query';
import { createDriveFileOps } from './drive/drive-files';
import { createDriveRevisionsAndChanges } from './drive/drive-revisions';
import { createDriveBatchDelete } from './drive/drive-batch';
import { getConfigFilesToSync } from './drive/config-discovery';

export {
	batchAsync,
	foldersToBatches,
	getSyncMessage,
	fileNameFromPath,
	splitPath,
	unSplitPath,
	folderMimeType,
	isDownloadableFile,
};

/**
 * Tests connectivity to Google's servers via a lightweight HTTP 204 ping.
 *
 * @returns Promise resolving to true if internet connectivity is confirmed.
 */
export const checkConnection = async (): Promise<boolean> => {
	try {
		const result = await requestUrl({
			url: ENDPOINTS.GOOGLE_CONNECTIVITY_PING,
			throw: false,
		});
		return result.status >= 200 && result.status < 300;
	} catch {
		return false;
	}
};

/**
 * High-level Google Drive client providing file, folder, revision, and metadata management.
 *
 * @param t - Plugin instance.
 * @returns Object exposing all Google Drive client operations.
 */
export const getDriveClient = (t: ObsidianGoogleDrive) => {
	const drive = getDriveAgent(t);
	const search = createDriveSearch(t, drive);
	const files = createDriveFileOps(t, drive, search);
	const revisions = createDriveRevisionsAndChanges(drive);
	const batch = createDriveBatchDelete(t, drive);

	return {
		...search,
		...files,
		...revisions,
		...batch,
		checkConnection,
		getConfigFilesToSync: () => getConfigFilesToSync(t),
	};
};

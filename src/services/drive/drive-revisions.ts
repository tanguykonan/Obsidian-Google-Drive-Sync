/**
 * Google Drive file revisions and incremental changes feed operations.
 * @module services/drive/drive-revisions
 */

import type { Change, DriveRevision } from '../../types';
import type { DriveAgent } from '../drive-agent';
import { decryptData, isEncrypted } from '../crypto/crypto-service';

interface ChangesApiResponse {
	changes?: Change[];
	nextPageToken?: string;
	newStartPageToken?: string;
}

/**
 * Aggregated result of reading all pages of the Google Drive changes feed.
 */
export interface ChangesPage {
	changes: Change[];
	/**
	 * Token to resume from on the next sync. Google returns it on the last page and
	 * it marks the exact position the feed was read up to - unlike a fresh
	 * `changes/startPageToken` taken later, it does not skip the changes that
	 * happened while the sync was running.
	 */
	newStartPageToken?: string;
}

/**
 * Creates Drive file revision history and changes feed operations.
 *
 * @param drive - Configured Drive HTTP transport agent.
 * @returns Object exposing revision and changes feed methods.
 */
export const createDriveRevisionsAndChanges = (drive: DriveAgent) => {
	/**
	 * Lists all revisions for a given Google Drive file sorted from newest to oldest.
	 *
	 * @param fileId - The Google Drive file ID.
	 * @returns Array of file revisions sorted from newest to oldest.
	 */
	const getFileRevisions = async (fileId: string): Promise<DriveRevision[]> => {
		try {
			const res = await drive
				.get(
					`drive/v3/files/${fileId}/revisions?fields=revisions(id,modifiedTime,size,keepForever,originalFilename,mimeType)&pageSize=100`,
				)
				.json<{ revisions?: DriveRevision[] }>();
			const revisions = res.revisions ?? [];
			return revisions.sort(
				(a, b) =>
					new Date(b.modifiedTime).getTime() - new Date(a.modifiedTime).getTime(),
			);
		} catch (error) {
			console.error(`Failed to fetch revisions for file ${fileId}`, error);
			throw error;
		}
	};

	/**
	 * Retrieves the text content of a specific file revision, decrypting if needed.
	 *
	 * @param fileId - The Google Drive file ID.
	 * @param revisionId - The revision identifier.
	 * @param e2eePassword - Optional E2EE password used to decrypt encrypted payloads.
	 * @returns The decoded text content of the revision.
	 */
	const getRevisionContent = async (
		fileId: string,
		revisionId: string,
		e2eePassword?: string,
	): Promise<string> => {
		const res = await drive.get(
			`drive/v3/files/${fileId}/revisions/${revisionId}?alt=media&acknowledgeAbuse=true`,
		);
		const buffer = await res.arrayBuffer();
		if (buffer && isEncrypted(buffer) && e2eePassword) {
			const decrypted = await decryptData(buffer, e2eePassword);
			return new TextDecoder().decode(decrypted);
		}
		if (buffer) {
			return new TextDecoder().decode(buffer);
		}
		return res.text();
	};

	/**
	 * Retrieves the binary ArrayBuffer of a specific file revision.
	 *
	 * @param fileId - The Google Drive file ID.
	 * @param revisionId - The revision identifier.
	 * @returns ArrayBuffer containing raw binary data.
	 */
	const getRevisionBinary = async (
		fileId: string,
		revisionId: string,
	): Promise<ArrayBuffer> => {
		const res = await drive.get(
			`drive/v3/files/${fileId}/revisions/${revisionId}?alt=media&acknowledgeAbuse=true`,
		);
		return res.arrayBuffer();
	};

	const getChangesStartToken = async (): Promise<string | undefined> => {
		try {
			const res = await drive
				.get('drive/v3/changes/startPageToken')
				.json<{ startPageToken: string }>();
			return res?.startPageToken;
		} catch (error) {
			console.error('Failed to get changes start token', error);
			return undefined;
		}
	};

	const getChanges = async (
		pageToken: string,
	): Promise<ChangesPage | undefined> => {
		try {
			const changes: Change[] = [];
			let newStartPageToken: string | undefined;
			let nextToken: string | undefined = pageToken;
			do {
				const res: ChangesApiResponse = await drive
					.get(
						`drive/v3/changes?pageToken=${nextToken}&fields=nextPageToken,newStartPageToken,changes(kind,removed,fileId,time,file(id,name,description,mimeType,starred,properties,modifiedTime,trashed))`,
					)
					.json<ChangesApiResponse>();
				if (res.changes) {
					changes.push(...res.changes);
				}
				newStartPageToken = res.newStartPageToken ?? newStartPageToken;
				nextToken = res.nextPageToken;
			} while (nextToken);
			return { changes, newStartPageToken };
		} catch (error) {
			console.error('Failed to get Drive changes', error);
			return undefined;
		}
	};

	return {
		getFileRevisions,
		getRevisionContent,
		getRevisionBinary,
		getChangesStartToken,
		getChanges,
	};
};

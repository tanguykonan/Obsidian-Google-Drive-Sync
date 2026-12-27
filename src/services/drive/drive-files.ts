/**
 * Google Drive file and folder CRUD plus root vault folder management.
 * @module services/drive/drive-files
 */

import type ObsidianGoogleDrive from '../../main';
import type { FileMetadata, QueryMatch } from '../../types';
import type { DriveAgent } from '../drive-agent';
import { DRIVE_FS } from '../../constants';
import { folderMimeType } from './drive-query';

interface DriveSearchDeps {
	searchFiles: (params: {
		matches?: QueryMatch[];
		include?: (keyof FileMetadata)[];
		filterByVault?: boolean;
	}) => Promise<FileMetadata[] | undefined>;
}

/**
 * Creates Drive file CRUD and root/app parent folder resolution operations.
 *
 * @param t - Plugin instance.
 * @param drive - Configured Drive HTTP transport agent.
 * @param search - Search helper dependency for locating existing Drive folders.
 * @returns Object exposing folder resolution and file CRUD operations.
 */
export const createDriveFileOps = (
	t: ObsidianGoogleDrive,
	drive: DriveAgent,
	search: DriveSearchDeps,
) => {
	/**
	 * Locates or creates the top-level master folder on Google Drive ("Obsidian-Google-Drive").
	 * All vault folders are grouped inside this central master folder to avoid root clutter.
	 */
	const getOrCreateAppParentFolderId = async (): Promise<string | undefined> => {
		const parentName = DRIVE_FS.PARENT_APP_FOLDER_NAME;
		const results = await search.searchFiles({
			matches: [
				{
					name: parentName,
					mimeType: folderMimeType,
				},
			],
			include: ['id', 'trashed'],
			filterByVault: false,
		});

		const existing = results?.find((file) => !file.trashed);
		if (existing?.id) {
			return existing.id;
		}

		const metadata: Record<string, unknown> = {
			name: parentName,
			mimeType: folderMimeType,
			parents: ['root'],
			description: 'Master folder for all Obsidian vaults synced by Google Drive Sync',
		};

		const result = await drive
			.post('drive/v3/files?fields=id', { json: metadata })
			.json<{ id: string }>();

		return result?.id;
	};

	const getRootFolderId = async (
		forceSearch = false,
	): Promise<string | undefined> => {
		if (t.settings.rootFolderId && !forceSearch) {
			return t.settings.rootFolderId;
		}

		const vaultName = t.app.vault.getName();
		const results = await search.searchFiles({
			matches: [
				{
					name: vaultName,
					mimeType: folderMimeType,
					properties: { vault: vaultName },
				},
			],
			include: ['id', 'trashed'],
		});

		const existing = results?.find((file) => !file.trashed);
		if (existing?.id) {
			t.settings.rootFolderId = existing.id;
			await t.saveSettings();
			return existing.id;
		}

		// Ensure the parent "Obsidian-Google-Drive" directory exists first
		const appParentFolderId = await getOrCreateAppParentFolderId();

		const folderId = await createFolder({
			name: vaultName,
			parent: appParentFolderId,
			description: `Obsidian vault folder for "${vaultName}" created by Google Drive Sync`,
			properties: { vault: vaultName },
		});

		if (folderId) {
			t.settings.rootFolderId = folderId;
			await t.saveSettings();
			return folderId;
		}

		return undefined;
	};

	const createFolder = async ({
		name,
		parent,
		description,
		properties,
		modifiedTime,
	}: {
		name: string;
		parent?: string;
		description?: string;
		properties?: Record<string, string>;
		modifiedTime?: string;
	}): Promise<string | undefined> => {
		if (!parent) {
			parent = await getRootFolderId();
			if (!parent) return undefined;
		}

		const metadata: Record<string, unknown> = {
			name,
			mimeType: folderMimeType,
			parents: [parent],
			description,
			properties: {
				vault: t.app.vault.getName(),
				...properties,
			},
		};
		if (modifiedTime) metadata.modifiedTime = modifiedTime;

		const result = await drive
			.post('drive/v3/files?fields=id', { json: metadata })
			.json<{ id: string }>();

		return result?.id;
	};

	const uploadFile = async (
		file: Blob,
		name: string,
		parent?: string,
		metadata: Partial<Omit<FileMetadata, 'id'>> = {},
	): Promise<string | undefined> => {
		if (!parent) {
			parent = await getRootFolderId();
			if (!parent) return undefined;
		}

		const fileMetadata = {
			name,
			mimeType: file.type || 'application/octet-stream',
			parents: [parent],
			...metadata,
			properties: {
				vault: t.app.vault.getName(),
				...(metadata.properties || {}),
			},
		};

		const form = new FormData();
		form.append(
			'metadata',
			new Blob([JSON.stringify(fileMetadata)], { type: 'application/json' }),
		);
		form.append('file', file);

		const result = await drive
			.post('upload/drive/v3/files?uploadType=multipart&fields=id', {
				body: form,
			})
			.json<{ id: string }>();

		return result?.id;
	};

	const updateFile = async (
		id: string,
		newContent: Blob,
		newMetadata: Partial<Omit<FileMetadata, 'id'>> = {},
	): Promise<string | undefined> => {
		const form = new FormData();
		form.append(
			'metadata',
			new Blob([JSON.stringify(newMetadata)], {
				type: 'application/json',
			}),
		);
		form.append('file', newContent);

		const result = await drive
			.patch(`upload/drive/v3/files/${id}?uploadType=multipart&fields=id`, {
				body: form,
			})
			.json<{ id: string }>();

		return result?.id;
	};

	const updateFileMetadata = async (
		id: string,
		metadata: Partial<Omit<FileMetadata, 'id'>>,
	): Promise<string | undefined> => {
		const result = await drive
			.patch(`drive/v3/files/${id}?fields=id`, { json: metadata })
			.json<{ id: string }>();
		return result?.id;
	};

	const deleteFile = async (id: string): Promise<boolean | undefined> => {
		const result = await drive.delete(`drive/v3/files/${id}`);
		if (!result.ok) return undefined;
		return true;
	};

	const getFile = (id: string) => {
		if (!id || id === 'undefined' || !id.trim()) {
			throw new Error('Invalid Google Drive file ID for getFile');
		}
		return drive.get(`drive/v3/files/${id}?alt=media&acknowledgeAbuse=true`);
	};

	const getFileMetadata = (id: string) => {
		if (!id || id === 'undefined' || !id.trim()) {
			throw new Error('Invalid Google Drive file ID for getFileMetadata');
		}
		return drive.get(`drive/v3/files/${id}`).json<FileMetadata>();
	};

	return {
		getOrCreateAppParentFolderId,
		getRootFolderId,
		createFolder,
		uploadFile,
		updateFile,
		updateFileMetadata,
		deleteFile,
		getFile,
		getFileMetadata,
	};
};

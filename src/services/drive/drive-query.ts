/**
 * Google Drive query builder, pagination, and path-to-ID lookup operations.
 * @module services/drive/drive-query
 */

import type ObsidianGoogleDrive from '../../main';
import type {
	DateComparison,
	FileMetadata,
	QueryMatch,
	StringSearch,
} from '../../types';
import type { DriveAgent } from '../drive-agent';
import { DRIVE_FS } from '../../constants';
import { splitPath, unSplitPath } from '../../utils/path-utils';

/**
 * Google Drive MIME type representing a folder.
 */
export const folderMimeType = DRIVE_FS.FOLDER_MIME_TYPE;

/**
 * Checks whether a Google Drive MIME type represents a downloadable binary file.
 * Google Docs Editors files (Docs, Sheets, Slides, Shortcuts, Forms) cannot be downloaded with alt=media.
 *
 * @param mimeType - Google Drive MIME type string.
 * @returns True if the file has binary content that can be downloaded.
 */
export const isDownloadableFile = (mimeType?: string): boolean => {
	if (!mimeType) return true;
	if (mimeType === folderMimeType) return false;
	if (mimeType.startsWith('application/vnd.google-apps.')) return false;
	return true;
};

const escapeQueryValue = (value: string): string =>
	value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");

const stringSearchToQuery = (search: StringSearch): string | undefined => {
	if (typeof search === 'string') return `='${escapeQueryValue(search)}'`;
	if ('contains' in search) {
		return ` contains '${escapeQueryValue(search.contains)}'`;
	}
	if ('not' in search) return `!='${escapeQueryValue(search.not)}'`;
	return undefined;
};

const queryHandlers = {
	name: (name: StringSearch) => 'name' + stringSearchToQuery(name),
	mimeType: (mimeType: StringSearch) =>
		'mimeType' + stringSearchToQuery(mimeType),
	parent: (parent: string) => `'${escapeQueryValue(parent)}' in parents`,
	starred: (starred: boolean) => `starred=${starred}`,
	query: (query: string) => `fullText contains '${escapeQueryValue(query)}'`,
	properties: (properties: Record<string, string>) =>
		Object.entries(properties)
			.map(
				([key, value]) =>
					`properties has { key='${escapeQueryValue(key)}' and value='${escapeQueryValue(value)}' }`,
			)
			.join(' and '),
	modifiedTime: (modifiedTime: DateComparison) => {
		if ('eq' in modifiedTime) return `modifiedTime='${modifiedTime.eq}'`;
		if ('gt' in modifiedTime) return `modifiedTime>'${modifiedTime.gt}'`;
		if ('lt' in modifiedTime) return `modifiedTime<'${modifiedTime.lt}'`;
		return undefined;
	},
};

/**
 * Builds an encoded Google Drive v3 search query string from structured match clauses.
 *
 * @param matches - OR-joined match objects whose keys are AND-joined.
 * @param vaultName - Vault name used when scoping results by vault custom property.
 * @param filterByVault - Whether to restrict results to the active vault property.
 * @returns URL-encoded Google Drive query string.
 */
export const buildDriveQuery = (
	matches: QueryMatch[],
	vaultName: string,
	filterByVault = true,
): string => {
	const vaultFilter = filterByVault
		? ` and properties has { key='vault' and value='${escapeQueryValue(vaultName)}' }`
		: '';

	return encodeURIComponent(
		`(${matches
			.map((match) => {
				const entries = Object.entries(match).flatMap(([key, value]) =>
					value === undefined
						? []
						: Array.isArray(value)
							? value.map((v) => [key, v as string])
							: [[key, value]],
				);
				return `(${entries
					.map(([key, value]) =>
						queryHandlers[key as keyof QueryMatch](value as never),
					)
					.join(' and ')})`;
			})
			.join(' or ')}) and trashed=false${vaultFilter}`,
	);
};

/**
 * Creates Drive file search, pagination, and path lookup operations bound to a plugin instance.
 *
 * @param t - Plugin instance.
 * @param drive - Configured Drive HTTP transport agent.
 * @returns Object exposing paginateFiles, searchFiles, idFromPath, and idsFromPaths.
 */
export const createDriveSearch = (t: ObsidianGoogleDrive, drive: DriveAgent) => {
	const paginateFiles = async ({
		matches,
		pageToken,
		order = 'descending',
		pageSize = 30,
		include = [],
		filterByVault = true,
	}: {
		matches?: QueryMatch[];
		pageToken?: string;
		order?: 'ascending' | 'descending';
		pageSize?: number;
		include?: (keyof FileMetadata)[];
		filterByVault?: boolean;
	}): Promise<{ files: FileMetadata[]; nextPageToken?: string }> => {
		const query = matches?.length
			? `&q=${buildDriveQuery(matches, t.app.vault.getName(), filterByVault)}`
			: '';
		const token = pageToken ? `&pageToken=${pageToken}` : '';
		const fields = include.length
			? `nextPageToken,files(${include.join(',')})`
			: 'nextPageToken,files(id,name,description,mimeType,starred,properties,modifiedTime,trashed)';
		const sortOrder = order === 'ascending' ? 'asc' : 'desc';

		return drive
			.get(
				`drive/v3/files?orderBy=modifiedTime ${sortOrder}&pageSize=${pageSize}&fields=${fields}${query}${token}`,
			)
			.json<{ files: FileMetadata[]; nextPageToken?: string }>();
	};

	const searchFiles = async ({
		matches,
		include,
		filterByVault = true,
	}: {
		matches?: QueryMatch[];
		include?: (keyof FileMetadata)[];
		filterByVault?: boolean;
	}): Promise<FileMetadata[] | undefined> => {
		try {
			const files: FileMetadata[] = [];
			let nextPageToken: string | undefined = undefined;
			do {
				const response = await paginateFiles({
					matches,
					pageToken: nextPageToken,
					include,
					pageSize: 100,
					filterByVault,
				});
				files.push(...response.files);
				nextPageToken = response.nextPageToken;
			} while (nextPageToken);
			return files;
		} catch (error) {
			console.error('Failed to search Google Drive files', error);
			return undefined;
		}
	};

	const idFromPath = async (path: string): Promise<string | undefined> => {
		const files = await searchFiles({
			matches: [{ properties: splitPath(path) }],
		});
		if (!files?.length) return undefined;
		return files[0]?.id;
	};

	const idsFromPaths = async (paths: string[]) => {
		const files = await searchFiles({
			matches: paths.map((path) => ({ properties: splitPath(path) })),
		});
		if (!files) return undefined;
		return files.map((file) => ({
			id: file.id,
			path: unSplitPath(file.properties),
		}));
	};

	return {
		paginateFiles,
		searchFiles,
		idFromPath,
		idsFromPaths,
	};
};

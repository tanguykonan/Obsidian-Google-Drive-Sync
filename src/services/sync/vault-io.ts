/**
 * Safe vault file-system operations that preserve pending operation state and modification times.
 * @module services/sync/vault-io
 */

import { TAbstractFile, TFile } from 'obsidian';
import type ObsidianGoogleDrive from '../../main';

/**
 * Supported modification date inputs accepted by vault write helpers.
 */
export type ModificationDate = number | string | Date | undefined;

const normalizeMtime = (modificationDate?: ModificationDate): number | undefined => {
	if (modificationDate === undefined) return undefined;
	if (typeof modificationDate === 'string') {
		return new Date(modificationDate).getTime();
	}
	if (modificationDate instanceof Date) return modificationDate.getTime();
	return modificationDate;
};

const restoreOperationState = (
	plugin: ObsidianGoogleDrive,
	path: string,
	oldOperation: 'create' | 'modify' | 'delete' | undefined,
): void => {
	if (oldOperation) plugin.settings.operations[path] = oldOperation;
	else delete plugin.settings.operations[path];
};

/**
 * Creates a folder in the vault while preserving pending operation queue state.
 *
 * @param plugin - Active plugin instance.
 * @param path - Relative folder path to create.
 */
export const createVaultFolder = async (
	plugin: ObsidianGoogleDrive,
	path: string,
): Promise<void> => {
	const oldOperation = plugin.settings.operations[path];
	await plugin.app.vault.createFolder(path);
	restoreOperationState(plugin, path, oldOperation);
};

/**
 * Creates a new binary file in the vault with modification time preservation.
 *
 * @param plugin - Active plugin instance.
 * @param path - Relative vault file path.
 * @param content - Binary file content.
 * @param modificationDate - Optional modification timestamp.
 */
export const createVaultFile = async (
	plugin: ObsidianGoogleDrive,
	path: string,
	content: ArrayBuffer,
	modificationDate?: ModificationDate,
): Promise<void> => {
	const oldOperation = plugin.settings.operations[path];
	await plugin.app.vault.createBinary(path, content, {
		mtime: normalizeMtime(modificationDate),
	});
	restoreOperationState(plugin, path, oldOperation);
};

/**
 * Modifies an existing binary file in the vault with modification time preservation.
 *
 * @param plugin - Active plugin instance.
 * @param file - Active TFile instance to modify.
 * @param content - Binary file content.
 * @param modificationDate - Optional modification timestamp.
 */
export const modifyVaultFile = async (
	plugin: ObsidianGoogleDrive,
	file: TFile,
	content: ArrayBuffer,
	modificationDate?: ModificationDate,
): Promise<void> => {
	const oldOperation = plugin.settings.operations[file.path];
	await plugin.app.vault.modifyBinary(file, content, {
		mtime: normalizeMtime(modificationDate),
	});
	restoreOperationState(plugin, file.path, oldOperation);
};

/**
 * Writes a binary file using the low-level vault adapter while preserving queue state.
 *
 * @param plugin - Active plugin instance.
 * @param filePath - Relative path to the file.
 * @param content - Binary file content.
 * @param modificationDate - Optional modification timestamp.
 */
export const upsertVaultFile = async (
	plugin: ObsidianGoogleDrive,
	filePath: string,
	content: ArrayBuffer,
	modificationDate?: ModificationDate,
): Promise<void> => {
	const oldOperation = plugin.settings.operations[filePath];
	await plugin.app.vault.adapter.writeBinary(filePath, content, {
		mtime: normalizeMtime(modificationDate),
	});
	restoreOperationState(plugin, filePath, oldOperation);
};

/**
 * Safely trashes a vault file and removes any pending operation entry for its path.
 *
 * @param plugin - Active plugin instance.
 * @param file - Abstract file to trash.
 */
export const deleteVaultFile = async (
	plugin: ObsidianGoogleDrive,
	file: TAbstractFile,
): Promise<void> => {
	delete plugin.settings.operations[file.path];
	await plugin.app.fileManager.trashFile(file);
};

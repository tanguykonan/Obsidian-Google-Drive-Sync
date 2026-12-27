/**
 * Discovery of Obsidian configuration and community plugin files eligible for sync.
 * @module services/drive/config-discovery
 */

import type ObsidianGoogleDrive from '../../main';
import { DRIVE_FS } from '../../constants';
import { fileNameFromPath } from '../../utils/path-utils';

const BLACKLISTED_CONFIG_FILES: readonly string[] =
	DRIVE_FS.BLACKLISTED_CONFIG_FILES;
const WHITELISTED_PLUGIN_FILES: readonly string[] =
	DRIVE_FS.WHITELISTED_PLUGIN_FILES;

/**
 * Tells whether a file inside a plugin folder belongs to the synced configuration.
 *
 * `data.json` is only synced on explicit opt-in: it holds credentials (API keys, OAuth
 * tokens, ...) of every installed plugin, and it used to be uploaded to Google Drive in
 * plaintext whenever end-to-end encryption was disabled. Keeping the toggle off means
 * plugin settings no longer travel between devices, while nothing secret leaves the
 * vault.
 *
 * @param t - Active plugin instance.
 * @param path - Vault path of a plugin file.
 * @returns True when the file should be uploaded to Google Drive.
 */
const isSyncablePluginFile = (
	t: ObsidianGoogleDrive,
	path: string,
): boolean => {
	const fileName = fileNameFromPath(path);
	if (WHITELISTED_PLUGIN_FILES.includes(fileName)) return true;

	return (
		t.settings.syncPluginData === true &&
		fileName === DRIVE_FS.PLUGIN_DATA_FILE_NAME
	);
};

/**
 * Scans `.obsidian` and its `plugins/` subfolders for configuration files modified since `lastSyncedAt`.
 *
 * @param t - Active plugin instance.
 * @returns List of relative vault paths eligible for upload.
 */
export const getConfigFilesToSync = async (
	t: ObsidianGoogleDrive,
): Promise<string[]> => {
	// Config sync is opt-out: it uploads plaintext `.obsidian` files (hotkeys, plugin
	// settings, other plugins' data) without passing through E2EE or the exclusion
	// patterns, so users who keep their configuration local must be able to say so.
	if (t.settings.syncConfigFiles === false) return [];

	const configFilesToSync: string[] = [];
	const { vault } = t.app;
	const { adapter } = vault;

	const [configFiles, plugins] = await Promise.all([
		adapter.list(vault.configDir),
		adapter.list(vault.configDir + '/plugins'),
	]);

	await Promise.all(
		configFiles.files
			.filter(
				(path) =>
					!BLACKLISTED_CONFIG_FILES.includes(fileNameFromPath(path)),
			)
			.map(async (path) => {
				const file = await adapter.stat(path);
				if ((file?.mtime || 0) > t.settings.lastSyncedAt) {
					configFilesToSync.push(path);
				}
			})
			.concat(
				plugins.folders
					.filter(
						(pluginFolder) =>
							!DRIVE_FS.SENSITIVE_PLUGIN_IDS.some(
								(id) =>
									pluginFolder.endsWith(`/${id}`) ||
									pluginFolder.endsWith(`\\${id}`),
							),
					)
					.map(async (pluginFolder) => {
						const files = await adapter.list(pluginFolder);
						await Promise.all(
							files.files
								.filter((path) => isSyncablePluginFile(t, path))
								.map(async (path) => {
									const file = await adapter.stat(path);
									if ((file?.mtime || 0) > t.settings.lastSyncedAt) {
										configFilesToSync.push(path);
									}
								}),
						);
					}),
			),
	);

	return configFilesToSync;
};

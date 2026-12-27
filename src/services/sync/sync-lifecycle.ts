/**
 * Sync lifecycle state management (start, end, abort) and workspace UI bootstrap.
 * @module services/sync/sync-lifecycle
 */

import { Notice, TFile } from 'obsidian';
import type ObsidianGoogleDrive from '../../main';
import { checkConnection } from '../drive-client';
import { pull } from '../sync-pull';
import { push } from '../sync-push';
import { FileRevisionsModal } from '../../ui/file-revisions-modal';
import { ACTIVITY_LOG_VIEW_TYPE } from '../../ui/activity-log-view';
import { TIMINGS } from '../../constants';

/**
 * Opens or reveals the Google Drive activity log view in the right sidebar leaf.
 *
 * @param plugin - Active plugin instance.
 */
export const activateActivityLogView = async (
	plugin: ObsidianGoogleDrive,
): Promise<void> => {
	const { workspace } = plugin.app;
	let leaf = workspace.getLeavesOfType(ACTIVITY_LOG_VIEW_TYPE)[0];
	if (!leaf) {
		const rightLeaf = workspace.getRightLeaf(false);
		if (rightLeaf) {
			leaf = rightLeaf;
			await leaf.setViewState({
				type: ACTIVITY_LOG_VIEW_TYPE,
				active: true,
			});
		}
	}
	if (leaf) {
		await workspace.revealLeaf(leaf);
	}
};

/**
 * Registers the sync ribbon action, vault listeners, context menu item, auto-pull timers,
 * and triggers an initial background pull once workspace layout is ready.
 *
 * @param plugin - Active plugin instance.
 */
export const setupRibbonAndEvents = (plugin: ObsidianGoogleDrive): void => {
	if (!plugin.ribbonIcon) {
		plugin.ribbonIcon = plugin.addRibbonIcon(
			'refresh-cw',
			'Push to Google Drive',
			() => {
				if (plugin.syncing) return;
				void push(plugin);
			},
		);
	}

	const { vault } = plugin.app;
	plugin.app.workspace.onLayoutReady(() => {
		plugin.registerEvent(vault.on('create', plugin.handleCreate.bind(plugin)));
		plugin.registerEvent(vault.on('delete', plugin.handleDelete.bind(plugin)));
		plugin.registerEvent(vault.on('modify', plugin.handleModify.bind(plugin)));
		plugin.registerEvent(vault.on('rename', plugin.handleRename.bind(plugin)));

		plugin.registerEvent(
			plugin.app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFile && file.extension === 'md') {
					menu.addItem((item) => {
						item.setTitle('Google Drive: Version history')
							.setIcon('history')
							.onClick(() => {
								new FileRevisionsModal(plugin.app, plugin, file).open();
							});
					});
				}
			}),
		);

		plugin.autoPull.attachVisibilityListener();
		plugin.autoPull.start();

		void checkConnection().then(async (connected) => {
			if (!connected) return;
			plugin.syncing = true;
			plugin.ribbonIcon?.addClass('spin');
			try {
				if (await pull(plugin, true)) await plugin.endSync();
			} finally {
				if (plugin.syncing) plugin.abortSync();
			}
		});
	});
};

/**
 * Safe initialization helper called after initial authentication.
 * Avoids re-invoking onload() and duplicating command/ribbon registrations.
 *
 * @param plugin - Active plugin instance.
 */
export const initSyncAfterAuth = async (
	plugin: ObsidianGoogleDrive,
): Promise<void> => {
	setupRibbonAndEvents(plugin);
	new Notice(
		'Sync complete! Changes will now synchronize with Google Drive.',
		TIMINGS.NOTICE_SHORT_MS,
	);
};

/**
 * Prepares the plugin state and UI indicators for a sync operation.
 *
 * @param plugin - Active plugin instance.
 * @returns Notice instance displaying sync progress.
 * @throws Error if internet connectivity check fails.
 */
export const startSyncCycle = async (
	plugin: ObsidianGoogleDrive,
): Promise<Notice> => {
	if (!(await checkConnection())) {
		new Notice(
			'You are not connected to the internet. Please try again when reconnected.',
		);
		throw new Error('No internet connection');
	}
	plugin.clearAutoPushTimer();
	plugin.ribbonIcon?.addClass('spin');
	plugin.syncing = true;
	plugin.statusBar?.setStatus({ type: 'syncing', progress: 0 });
	return new Notice('Syncing (0%)', 0);
};

/**
 * Concludes a successful synchronization cycle, persisting checkpoints and resetting status.
 *
 * @param plugin - Active plugin instance.
 * @param syncNotice - Active progress Notice to dismiss.
 * @param retainConfigChanges - Whether to retain configuration file timestamps.
 * @returns True if synchronization concluded cleanly.
 */
export const endSyncCycle = async (
	plugin: ObsidianGoogleDrive,
	syncNotice?: Notice,
	retainConfigChanges = true,
): Promise<boolean> => {
	// The checkpoint must describe the moment the remote scan started, not the moment
	// the sync finished: anything changed remotely in between was never downloaded and
	// would be skipped forever by the `modifiedTime > lastSyncedAt` filter.
	const syncedAt = plugin.syncWindowStartedAt ?? Date.now();
	plugin.syncWindowStartedAt = undefined;
	if (retainConfigChanges) {
		const configFilesToSync = await plugin.drive.getConfigFilesToSync();
		await Promise.all(
			configFilesToSync.map(async (file) =>
				plugin.app.vault.adapter.writeBinary(
					file,
					await plugin.app.vault.adapter.readBinary(file),
					{ mtime: Date.now() },
				),
			),
		);
	}

	// Prefer the position the changes feed was actually read up to. Asking for a fresh
	// start token here would skip every change made between the pull and this line.
	const changesToken =
		plugin.pendingChangesToken ?? (await plugin.drive.getChangesStartToken());
	plugin.pendingChangesToken = undefined;
	if (!changesToken) {
		new Notice('An error occurred fetching Google Drive changes token.');
		plugin.abortSync(syncNotice);
		return false;
	}
	plugin.settings.lastSyncedAt = syncedAt;
	plugin.settings.changesToken = changesToken;
	await plugin.saveSettings();
	plugin.ribbonIcon?.removeClass('spin');
	plugin.syncing = false;
	syncNotice?.hide();
	plugin.updateConflictStatus();
	plugin.resumeAutoPushIfNeeded();
	return true;
};

/**
 * Aborts an active sync operation and returns indicators to idle, pending, or disconnected state.
 *
 * @param plugin - Active plugin instance.
 * @param syncNotice - Optional active Notice to dismiss.
 */
export const abortSyncCycle = (
	plugin: ObsidianGoogleDrive,
	syncNotice?: Notice,
): void => {
	plugin.ribbonIcon?.removeClass('spin');
	plugin.syncing = false;
	syncNotice?.hide();
	if (plugin.settings.refreshToken) {
		const count = Object.keys(plugin.settings.operations).length;
		if (count > 0) {
			plugin.statusBar?.setStatus({ type: 'pending', count });
		} else {
			plugin.statusBar?.setStatus({ type: 'idle' });
		}
	} else {
		plugin.statusBar?.setStatus({ type: 'disconnected' });
	}
	plugin.resumeAutoPushIfNeeded();
};

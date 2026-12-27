/**
 * Main entry point for the Obsidian Google Drive Sync plugin.
 * Handles plugin lifecycle (onload, onunload) and delegates feature logic to dedicated services.
 * @module main
 */

import { debounce, Notice, Plugin, TAbstractFile, TFile } from 'obsidian';
import { AccessTokenState, DEFAULT_SETTINGS, PluginSettings } from './types';
import { SettingsTab } from './settings/settings-tab';
import { getDriveClient } from './services/drive-client';
import { AutoPullController } from './services/sync/auto-pull-service';
import { handleOAuthProtocolCallback } from './services/auth/token-service';
import { SyncStatusBar } from './ui/status-bar';
import { OnboardingModal } from './ui/onboarding-modal';
import { ActivityLogView, ACTIVITY_LOG_VIEW_TYPE } from './ui/activity-log-view';
import { registerPluginCommands } from './commands';
import { TIMINGS } from './constants';
import * as vaultTracker from './services/sync/vault-event-tracker';
import * as vaultIo from './services/sync/vault-io';
import * as syncLifecycle from './services/sync/sync-lifecycle';

/**
 * Obsidian plugin coordinating Google Drive synchronization, settings persistence, and UI lifecycle.
 */
export default class ObsidianGoogleDrive extends Plugin {
	declare settings: PluginSettings;
	accessToken: AccessTokenState = { token: '', expiresAt: 0 };
	drive = getDriveClient(this);
	ribbonIcon?: HTMLElement;
	statusBar?: SyncStatusBar;
	syncing = false;
	autoPushTimer?: number;
	autoPull = new AutoPullController(this);
	syncWindowStartedAt?: number;
	pendingChangesToken?: string;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new SettingsTab(this.app, this));
		registerPluginCommands(this);
		this.registerObsidianProtocolHandler('google-drive-sync-plus', (params) =>
			handleOAuthProtocolCallback(this, params),
		);
		this.registerView(ACTIVITY_LOG_VIEW_TYPE, (leaf) => new ActivityLogView(leaf, this));

		this.app.workspace.onLayoutReady(() => {
			this.statusBar = new SyncStatusBar(this);
			if (!this.settings.refreshToken) {
				this.statusBar.setStatus({ type: 'disconnected' });
				new OnboardingModal(this).open();
			} else {
				this.updateConflictStatus();
			}
		});

		if (!this.settings.refreshToken) {
			new Notice(
				'Google Drive sync: Please configure your refresh token in settings before syncing. Back up your vault before first sync.',
				10000,
			);
			return;
		}
		syncLifecycle.setupRibbonAndEvents(this);
	}

	onunload(): void {
		this.clearAutoPushTimer();
		this.autoPull.stop();
		void this.saveSettings();
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as PluginSettings);
	}
	saveSettings(): Promise<void> { return this.saveData(this.settings); }
	debouncedSaveSettings = debounce(this.saveSettings.bind(this), TIMINGS.SETTINGS_SAVE_DEBOUNCE_MS, true);

	activateActivityLogView = (): Promise<void> => syncLifecycle.activateActivityLogView(this);
	refreshAutoPull(): void { this.autoPull.start(); }
	initSyncAfterAuth(): Promise<void> { return syncLifecycle.initSyncAfterAuth(this); }
	clearAutoPushTimer(): void { vaultTracker.clearAutoPushTimer(this); }
	scheduleAutoPush(): void { vaultTracker.scheduleAutoPush(this); }
	resumeAutoPushIfNeeded(): void { vaultTracker.resumeAutoPushIfNeeded(this); }
	updateConflictStatus(): void { vaultTracker.updateConflictStatus(this); }
	handleCreate(file: TAbstractFile): void { vaultTracker.trackCreate(this, file); }
	handleDelete(file: TAbstractFile): void { vaultTracker.trackDelete(this, file); }
	handleModify(file: TAbstractFile): void { vaultTracker.trackModify(this, file); }
	handleRename(file: TAbstractFile, oldPath: string): void { vaultTracker.trackRename(this, file, oldPath); }
	createFolder(path: string): Promise<void> { return vaultIo.createVaultFolder(this, path); }
	createFile(path: string, content: ArrayBuffer, date?: vaultIo.ModificationDate): Promise<void> { return vaultIo.createVaultFile(this, path, content, date); }
	modifyFile(file: TFile, content: ArrayBuffer, date?: vaultIo.ModificationDate): Promise<void> { return vaultIo.modifyVaultFile(this, file, content, date); }
	upsertFile(path: string, content: ArrayBuffer, date?: vaultIo.ModificationDate): Promise<void> { return vaultIo.upsertVaultFile(this, path, content, date); }
	deleteFile(file: TAbstractFile): Promise<void> { return vaultIo.deleteVaultFile(this, file); }
	startSync(): Promise<Notice> { return syncLifecycle.startSyncCycle(this); }
	endSync(syncNotice?: Notice, retainConfigChanges = true): Promise<boolean> { return syncLifecycle.endSyncCycle(this, syncNotice, retainConfigChanges); }
	abortSync(syncNotice?: Notice): void { syncLifecycle.abortSyncCycle(this, syncNotice); }
}

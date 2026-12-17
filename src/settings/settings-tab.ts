/**
 * Settings tab definition for the Google Drive Sync plugin.
 * Built using Obsidian's declarative SettingDefinitionItem API (v1.13+).
 * @module settings/settings-tab
 */

import {
	App,
	Menu,
	Notice,
	PluginSettingTab,
	setIcon,
	type SettingDefinitionItem,
} from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import { refreshAccessToken } from '../services/drive-agent';
import {
	disconnectGoogleDrive,
	startGoogleOAuthFlow,
} from '../services/auth/token-service';
import { decryptAllLocalFiles } from '../services/crypto/bulk-crypto-service';
import { AUTO_PULL_INTERVAL_OPTIONS, TIMINGS } from '../constants';
import { SETTINGS_COPY } from '../constants/settings-copy';

/**
 * Settings tab providing configuration fields for tokens, auto-push, and custom OAuth client credentials.
 */
export class SettingsTab extends PluginSettingTab {
	plugin: ObsidianGoogleDrive;

	/**
	 * Creates a new SettingsTab.
	 *
	 * @param app - Obsidian App instance.
	 * @param plugin - Plugin instance.
	 */
	constructor(app: App, plugin: ObsidianGoogleDrive) {
		super(app, plugin);
		this.plugin = plugin;
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		const isConnected = Boolean(this.plugin.settings.refreshToken);

		return [
			{
				name: SETTINGS_COPY.connection.name,
				desc: isConnected
					? SETTINGS_COPY.connection.descConnected
					: SETTINGS_COPY.connection.descDisconnected,
				render: (setting) => {
					setting.settingEl.empty();
					const infoEl = setting.settingEl.createDiv();
					infoEl.createEl('b', {
						text: isConnected
							? SETTINGS_COPY.connection.statusConnected
							: SETTINGS_COPY.connection.statusDisconnected,
					});

					const controlEl = setting.settingEl.createDiv({ cls: 'setting-item-control' });
					if (isConnected) {
						const btn = controlEl.createEl('button', {
							text: SETTINGS_COPY.connection.disconnectButton,
						});
						btn.onclick = async () => {
							await disconnectGoogleDrive(this.plugin);
							new Notice(SETTINGS_COPY.connection.disconnectedNotice);
						};
					} else {
						const btn = controlEl.createEl('button', {
							text: SETTINGS_COPY.connection.connectButton,
							cls: 'mod-cta',
						});
						btn.onclick = () => {
							void startGoogleOAuthFlow(this.plugin);
						};
					}
				},
			},
			{
				name: SETTINGS_COPY.refreshToken.name,
				desc: SETTINGS_COPY.refreshToken.desc,
				control: {
					type: 'text',
					key: 'refreshToken',
					placeholder: SETTINGS_COPY.refreshToken.placeholder,
					validate: async (value: string) => {
						if (!value) {
							return SETTINGS_COPY.refreshToken.emptyError;
						}

						if (value === this.plugin.settings.refreshToken) {
							return;
						}

						if (!(await refreshAccessToken(this.plugin, value))) {
							return SETTINGS_COPY.refreshToken.refreshFailedError;
						}

						const changesToken =
							await this.plugin.drive.getChangesStartToken();
						if (!changesToken) {
							return SETTINGS_COPY.refreshToken.changesTokenError;
						}
						this.plugin.settings.changesToken = changesToken;

						await this.plugin.saveSettings();
						new Notice(SETTINGS_COPY.refreshToken.savedNotice);

						// Safe service restart without re-registering onload commands or listeners!
						window.setTimeout(() => {
							void this.plugin.initSyncAfterAuth();
						}, TIMINGS.INITIAL_SYNC_DELAY_MS);
						return;
					},
				},
			},
			{
				name: SETTINGS_COPY.autoPush.name,
				desc: SETTINGS_COPY.autoPush.desc,
				control: {
					type: 'toggle',
					key: 'autoPush',
					defaultValue: false,
				},
			},
			{
				name: SETTINGS_COPY.autoPullInterval.name,
				desc: SETTINGS_COPY.autoPullInterval.desc,
				render: (setting) => {
					setting.controlEl.empty();

					const getCurrentLabel = (): string => {
						const current = this.plugin.settings.autoPullIntervalMinutes ?? 0;
						const match = AUTO_PULL_INTERVAL_OPTIONS.find(
							(option) => option.minutes === current,
						);
						return match ? match.label : SETTINGS_COPY.autoPullInterval.defaultLabel;
					};

					const trigger = setting.controlEl.createEl('button', {
						cls: 'gdrive-select-trigger',
						attr: { type: 'button', 'aria-haspopup': 'listbox' },
					});
					const labelEl = trigger.createSpan({
						cls: 'gdrive-select-label',
						text: getCurrentLabel(),
					});
					const iconEl = trigger.createSpan({ cls: 'gdrive-select-chevron' });
					setIcon(iconEl, 'chevron-down');

					trigger.onclick = () => {
						const menu = new Menu();
						const current = this.plugin.settings.autoPullIntervalMinutes ?? 0;
						for (const option of AUTO_PULL_INTERVAL_OPTIONS) {
							menu.addItem((item) => {
								item.setTitle(option.label)
									.setChecked(option.minutes === current)
									.onClick(async () => {
										this.plugin.settings.autoPullIntervalMinutes = option.minutes;
										labelEl.setText(option.label);
										await this.plugin.saveSettings();
										this.plugin.refreshAutoPull();
									});
							});
						}
						const rect = trigger.getBoundingClientRect();
						menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
					};
				},
			},
			{
				name: SETTINGS_COPY.pullOnResume.name,
				desc: SETTINGS_COPY.pullOnResume.desc,
				control: {
					type: 'toggle',
					key: 'pullOnResume',
					defaultValue: false,
				},
			},
			{
				name: SETTINGS_COPY.maxFileSize.name,
				desc: SETTINGS_COPY.maxFileSize.desc,
				control: {
					type: 'number',
					key: 'maxFileSizeMB',
					placeholder: SETTINGS_COPY.maxFileSize.placeholder,
					min: 0,
					step: 1,
					defaultValue: 0,
				},
			},
			{
				name: SETTINGS_COPY.useDriveTrash.name,
				desc: SETTINGS_COPY.useDriveTrash.desc,
				control: {
					type: 'toggle',
					key: 'useDriveTrash',
					defaultValue: true,
				},
			},
			{
				name: SETTINGS_COPY.syncPluginData.name,
				desc: SETTINGS_COPY.syncPluginData.desc,
				control: {
					type: 'toggle',
					key: 'syncPluginData',
					defaultValue: false,
				},
			},
			{
				name: SETTINGS_COPY.excludedPatterns.name,
				desc: SETTINGS_COPY.excludedPatterns.desc,
				control: {
					type: 'textarea',
					key: 'excludedPatterns',
					placeholder: SETTINGS_COPY.excludedPatterns.placeholder,
					rows: 4,
				},
			},
			{
				name: SETTINGS_COPY.syncConfigFiles.name,
				desc: SETTINGS_COPY.syncConfigFiles.desc,
				control: {
					type: 'toggle',
					key: 'syncConfigFiles',
					defaultValue: true,
				},
			},
			{
				name: SETTINGS_COPY.e2eeEnabled.name,
				desc: SETTINGS_COPY.e2eeEnabled.desc,
				control: {
					type: 'toggle',
					key: 'e2eeEnabled',
					defaultValue: false,
				},
			},
			{
				name: SETTINGS_COPY.e2eePassword.name,
				desc: SETTINGS_COPY.e2eePassword.desc,
				control: {
					type: 'text',
					key: 'e2eePassword',
					placeholder: SETTINGS_COPY.e2eePassword.placeholder,
				},
			},
			{
				name: SETTINGS_COPY.decryptLocalFiles.name,
				desc: SETTINGS_COPY.decryptLocalFiles.desc,
				render: (setting) => {
					setting.settingEl.empty();
					const infoEl = setting.settingEl.createDiv();
					infoEl.createSpan({
						text: SETTINGS_COPY.decryptLocalFiles.label,
					});

					const controlEl = setting.settingEl.createDiv({
						cls: 'setting-item-control',
					});
					const btn = controlEl.createEl('button', {
						text: SETTINGS_COPY.decryptLocalFiles.button,
					});
					btn.onclick = async () => {
						btn.disabled = true;
						btn.setText(SETTINGS_COPY.decryptLocalFiles.buttonBusy);
						try {
							await decryptAllLocalFiles(this.plugin);
						} finally {
							btn.disabled = false;
							btn.setText(SETTINGS_COPY.decryptLocalFiles.button);
						}
					};
				},
			},
		];
	}

	override async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === 'maxFileSizeMB') {
			const parsed = Number(value);
			const normalized = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
			await super.setControlValue(key, normalized);
			return;
		}
		await super.setControlValue(key, value);
		if (key === 'autoPush') {
			if (value) this.plugin.resumeAutoPushIfNeeded();
			else this.plugin.clearAutoPushTimer();
		} else if (key === 'e2eePassword' && typeof value === 'string' && value.trim()) {
			// Automatically check and decrypt any existing encrypted files in the vault
			const res = await decryptAllLocalFiles(this.plugin, true);
			if (res.decrypted > 0) {
				new Notice(
					`Google Drive: Automatically decrypted ${res.decrypted} file(s) in your vault.`,
					TIMINGS.NOTICE_LONG_MS,
				);
			}
		}
	}
}

/**
 * Settings tab definition for the Google Drive Sync plugin.
 * Built using Obsidian's declarative SettingDefinitionItem API (v1.13+).
 * @module settings/settings-tab
 */

import {
	App,
	Notice,
	PluginSettingTab,
	type SettingDefinitionItem,
} from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import { decryptAllLocalFiles } from '../services/crypto/bulk-crypto-service';
import { TIMINGS } from '../constants';
import { SETTINGS_COPY } from '../constants/settings-copy';
import {
	renderAutoPullIntervalSetting,
	renderConnectionSetting,
	renderDecryptLocalFilesSetting,
	validateRefreshTokenSetting,
} from './settings-renderers';

/**
 * Settings tab providing declarative configuration fields for Google Drive sync and encryption.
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
				render: (setting) =>
					renderConnectionSetting(this.plugin, setting, isConnected),
			},
			{
				name: SETTINGS_COPY.refreshToken.name,
				desc: SETTINGS_COPY.refreshToken.desc,
				control: {
					type: 'text',
					key: 'refreshToken',
					placeholder: SETTINGS_COPY.refreshToken.placeholder,
					validate: (value: string) =>
						validateRefreshTokenSetting(this.plugin, value),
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
				render: (setting) =>
					renderAutoPullIntervalSetting(this.plugin, setting),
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
				render: (setting) =>
					renderDecryptLocalFilesSetting(this.plugin, setting),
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
		} else if (
			key === 'e2eePassword' &&
			typeof value === 'string' &&
			value.trim()
		) {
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

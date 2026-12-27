/**
 * Custom setting DOM renderers and refresh-token validation for the plugin settings tab.
 * @module settings/settings-renderers
 */

import { Menu, Notice, setIcon, type Setting } from 'obsidian';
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
 * Renders the Google Drive connection status row and Connect/Disconnect action button.
 *
 * @param plugin - Active plugin instance.
 * @param setting - Obsidian Setting row container.
 * @param isConnected - Whether a refresh token is currently stored.
 */
export const renderConnectionSetting = (
	plugin: ObsidianGoogleDrive,
	setting: Setting,
	isConnected: boolean,
): void => {
	setting.settingEl.empty();
	const infoEl = setting.settingEl.createDiv();
	infoEl.createEl('b', {
		text: isConnected
			? SETTINGS_COPY.connection.statusConnected
			: SETTINGS_COPY.connection.statusDisconnected,
	});

	const controlEl = setting.settingEl.createDiv({
		cls: 'setting-item-control',
	});
	if (isConnected) {
		const btn = controlEl.createEl('button', {
			text: SETTINGS_COPY.connection.disconnectButton,
		});
		btn.onclick = async () => {
			await disconnectGoogleDrive(plugin);
			new Notice(SETTINGS_COPY.connection.disconnectedNotice);
		};
	} else {
		const btn = controlEl.createEl('button', {
			text: SETTINGS_COPY.connection.connectButton,
			cls: 'mod-cta',
		});
		btn.onclick = () => {
			void startGoogleOAuthFlow(plugin);
		};
	}
};

/**
 * Renders the styled dropdown trigger and native Obsidian Menu selector for auto-pull intervals.
 *
 * @param plugin - Active plugin instance.
 * @param setting - Obsidian Setting row container.
 */
export const renderAutoPullIntervalSetting = (
	plugin: ObsidianGoogleDrive,
	setting: Setting,
): void => {
	setting.controlEl.empty();

	const getCurrentLabel = (): string => {
		const current = plugin.settings.autoPullIntervalMinutes ?? 0;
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
		const current = plugin.settings.autoPullIntervalMinutes ?? 0;
		for (const option of AUTO_PULL_INTERVAL_OPTIONS) {
			menu.addItem((item) => {
				item.setTitle(option.label)
					.setChecked(option.minutes === current)
					.onClick(async () => {
						plugin.settings.autoPullIntervalMinutes = option.minutes;
						labelEl.setText(option.label);
						await plugin.saveSettings();
						plugin.refreshAutoPull();
					});
			});
		}
		const rect = trigger.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
	};
};

/**
 * Renders the manual bulk decryption action row for local E2EE files.
 *
 * @param plugin - Active plugin instance.
 * @param setting - Obsidian Setting row container.
 */
export const renderDecryptLocalFilesSetting = (
	plugin: ObsidianGoogleDrive,
	setting: Setting,
): void => {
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
			await decryptAllLocalFiles(plugin);
		} finally {
			btn.disabled = false;
			btn.setText(SETTINGS_COPY.decryptLocalFiles.button);
		}
	};
};

/**
 * Validates a manually entered OAuth refresh token, stores the initial Drive changes token,
 * and bootstraps sync services when valid.
 *
 * @param plugin - Active plugin instance.
 * @param value - Candidate refresh token string entered by the user.
 * @returns Validation error message, or undefined when valid.
 */
export const validateRefreshTokenSetting = async (
	plugin: ObsidianGoogleDrive,
	value: string,
): Promise<string | undefined> => {
	if (!value) {
		return SETTINGS_COPY.refreshToken.emptyError;
	}

	if (value === plugin.settings.refreshToken) {
		return;
	}

	if (!(await refreshAccessToken(plugin, value))) {
		return SETTINGS_COPY.refreshToken.refreshFailedError;
	}

	const changesToken = await plugin.drive.getChangesStartToken();
	if (!changesToken) {
		return SETTINGS_COPY.refreshToken.changesTokenError;
	}
	plugin.settings.changesToken = changesToken;

	await plugin.saveSettings();
	new Notice(SETTINGS_COPY.refreshToken.savedNotice);

	// Safe service restart without re-registering onload commands or listeners!
	window.setTimeout(() => {
		void plugin.initSyncAfterAuth();
	}, TIMINGS.INITIAL_SYNC_DELAY_MS);
	return;
};

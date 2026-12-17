/**
 * Centralized UI copy (labels, descriptions, placeholders, and button text) for plugin settings.
 * Keeping all settings copy in one module simplifies wording edits and future localization.
 * @module constants/settings-copy
 */

/**
 * All user-facing text rendered in the Google Drive Sync Plus settings tab.
 */
export const SETTINGS_COPY = {
	connection: {
		name: 'Google Drive connection',
		descConnected: 'Account connected to Google Drive.',
		descDisconnected: 'Connect your Google Drive account in one click (no technical setup needed).',
		statusConnected: 'Connected',
		statusDisconnected: 'Disconnected',
		connectButton: 'Connect with Google Drive',
		disconnectButton: 'Disconnect',
		disconnectedNotice: 'Disconnected from Google Drive.',
	},
	refreshToken: {
		name: 'Refresh token',
		desc: 'Is required to access your Google Drive for syncing. We suggest cloning your Google Drive vault to the current vault before syncing.',
		placeholder: 'Refresh Token',
		emptyError: 'Refresh token cannot be empty',
		refreshFailedError: 'Failed to refresh access token.',
		changesTokenError: 'An error occurred fetching Google Drive changes token.',
		savedNotice: 'Refresh token saved! Initializing sync.',
	},
	autoPush: {
		name: 'Automatically push changes',
		desc: 'Push one minute after the most recent local file change.',
	},
	autoPullInterval: {
		name: 'Automatic pull interval',
		desc: 'Silently check Google Drive for remote changes at a fixed interval.',
		defaultLabel: 'Off',
	},
	pullOnResume: {
		name: 'Pull when returning to Obsidian',
		desc: 'Silently pull remote updates when switching back to Obsidian.',
	},
	maxFileSize: {
		name: 'Maximum file size (MB)',
		desc: 'Ignore files larger than this limit in megabytes. Set to 0 for no limit (50 is recommended on mobile or when encryption is enabled).',
		placeholder: '0 (unlimited)',
	},
	useDriveTrash: {
		name: 'Move deleted files to Google Drive trash',
		desc: 'Files removed from the vault are moved to the Drive trash instead of being deleted permanently. Turn this off only if you want deletions to free up storage immediately.',
	},
	syncPluginData: {
		name: 'Sync plugin settings files',
		desc: 'Upload the data.json file of your other plugins to Google Drive. These files contain API keys and access tokens of those plugins, so they leave your vault unprotected unless End-to-End Encryption is enabled. Files are uploaded the next time they change.',
	},
	excludedPatterns: {
		name: 'Excluded patterns',
		desc: 'Paths or patterns to ignore during sync, separated by newlines or commas (e.g. *.tmp, temp/, private/**, *(Conflict *).md). Local junk such as .trash/, .git/, node_modules/ and OS metadata files is always ignored.',
		placeholder: '*.tmp\ntemp/\nprivate/**\n*(Conflict *).md',
	},
	syncConfigFiles: {
		name: 'Sync Obsidian configuration',
		desc: 'Sync your Obsidian configuration folder (shortcuts, appearance, and plugin settings) with Google Drive. These files are transferred in plain text. Turn off this option to keep your configuration only on this device.',
	},
	e2eeEnabled: {
		name: 'End-to-End Encryption (E2EE)',
		desc: 'Optionally encrypt your notes with AES-256-GCM before uploading to Google Drive. Keeps your data completely zero-knowledge.',
	},
	e2eePassword: {
		name: 'E2EE encryption password',
		desc: 'Passphrase used to derive your 256-bit encryption key. Keep this password safe: lost passwords cannot be recovered.',
		placeholder: 'Enter secret passphrase',
	},
	decryptLocalFiles: {
		name: 'Decrypt local vault files',
		desc: 'Scan your vault and decrypt any notes starting with GDS_ENC_V1 in place. Useful if you downloaded your encrypted vault folder directly from Google Drive.',
		label: 'Decrypt all encrypted files in local vault.',
		button: 'Decrypt vault files',
		buttonBusy: 'Decrypting...',
	},
} as const;

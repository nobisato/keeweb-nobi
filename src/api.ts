// Every call from the interface to the Rust side.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Backend, ReadResult } from './core/session';

export type Provider = 'onedrive' | 'gdrive';

export interface VaultInfo {
    id: string;
    name: string;
    kind: 'file' | Provider;
    place: string;
    /** The only copy is inside this app, so removing the vault deletes it. */
    own: boolean;
}

export interface Settings {
    language: 'en' | 'vi';
    theme: 'system' | 'light' | 'dark';
    lockMinutes: number;
    clipboardSeconds: number;
    lockWithScreen: boolean;
    sort: 'name' | 'modified' | 'created';
    /** Logins pinned to the top on this device. */
    pinned: string[];
}

export interface CloudStatus {
    provider: Provider;
    configured: boolean;
    connected: boolean;
}

export interface CloudItem {
    id: string;
    name: string;
    folder: boolean;
}

export interface Finger {
    /** none: there is no fingerprint on this phone yet. */
    can: 'ready' | 'none' | 'no';
    /** This vault can be opened with a fingerprint. */
    saved: boolean;
}

export const backend: Backend = {
    read: (id) => invoke<ReadResult>('vault_read', { id }),
    rev: (id) => invoke('vault_rev', { id }),
    write: (id, data, rev) => invoke('vault_write', { id, data, rev }),
    stash: (id, data) => invoke('vault_stash', { id, data })
};

export const api = {
    vaults: () => invoke<VaultInfo[]>('vaults'),
    pickVault: () => invoke<VaultInfo | null>('vault_pick'),
    createVault: (data: string) => invoke<VaultInfo | null>('vault_create', { data }),
    /** Returns false if no place was chosen. */
    exportVault: (name: string, data: string) => invoke<boolean>('vault_export', { name, data }),
    forgetVault: (id: string) => invoke<void>('vault_forget', { id }),
    /** Turns unsynced changes, or else the newest backup, into a vault of their own. */
    setAside: (id: string) => invoke<VaultInfo>('vault_set_aside', { id }),
    pickKeyFile: () => invoke<{ name: string; data: string } | null>('key_file_pick'),
    /** Returns false if no place was chosen. */
    saveKeyFile: (name: string, data: string) => invoke<boolean>('key_file_save', { name, data }),
    /** A file to attach, up to 10 MB. */
    pickFile: () => invoke<{ name: string; data: string } | null>('file_pick'),
    /** The clipboard's picture as RGBA pixels, base64, where the web view does not hand pasted pictures to the page. */
    clipboardImage: () => invoke<{ width: number; height: number; data: string } | null>('clipboard_image'),
    /** Returns false if no place was chosen. */
    saveFile: (name: string, data: string) => invoke<boolean>('file_save', { name, data }),
    argon2: (a: Record<string, string | number>) => invoke<string>('argon2', a),
    cloudStatus: () => invoke<CloudStatus[]>('cloud_status'),
    connect: (provider: Provider) => invoke<VaultInfo[]>('cloud_connect', { provider }),
    /** Ends a sign-in that still waits for the browser. */
    cancelSignIn: () => invoke<void>('cloud_cancel'),
    disconnect: (provider: Provider) => invoke<void>('cloud_disconnect', { provider }),
    oneDriveList: (folder: string | null) => invoke<CloudItem[]>('onedrive_list', { folder }),
    oneDriveAdd: (item: string) => invoke<VaultInfo>('onedrive_add', { item }),
    /** Returns the seconds until the clipboard is cleared, or 0 if it stays. */
    copy: (value: string, secret: boolean) => invoke<number>('copy', { value, secret }),
    settings: () => invoke<Settings>('settings'),
    saveSettings: (value: Settings) => invoke<void>('settings_save', { value }),
    openUrl: (address: string) => invoke<void>('open_url', { address }),
    /** `lost`: changes could not be kept anywhere, so the window should not close by itself. */
    busy: (value: boolean, lost: boolean) => invoke<void>('busy', { value, lost }),
    onLock: (f: () => void) => listen('lock', f),
    // Android only.
    onBack: (f: () => void) => listen('back', f),
    insets: () => invoke<Record<'top' | 'right' | 'bottom' | 'left', number>>('insets'),
    bars: (dark: boolean) => invoke<void>('bars', { dark }),
    leave: () => invoke<void>('leave'),
    finger: (id: string) => invoke<Finger>('finger', { id }),
    fingerSave: (id: string, key: string, title: string, cancel: string) => invoke<void>('finger_save', { id, key, title, cancel }),
    fingerLoad: (id: string, title: string, cancel: string) => invoke<string>('finger_load', { id, title, cancel }),
    fingerForget: (id: string) => invoke<void>('finger_forget', { id })
};

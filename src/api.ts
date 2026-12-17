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
}

export interface Settings {
    language: 'en' | 'vi';
    theme: 'system' | 'light' | 'dark';
    lockMinutes: number;
    clipboardSeconds: number;
    lockWithScreen: boolean;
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
    forgetVault: (id: string) => invoke<void>('vault_forget', { id }),
    /** Turns unsynced changes into a vault of their own. */
    setAside: (id: string) => invoke<void>('vault_set_aside', { id }),
    pickKeyFile: () => invoke<{ name: string; data: string } | null>('key_file_pick'),
    argon2: (a: Record<string, string | number>) => invoke<string>('argon2', a),
    cloudStatus: () => invoke<CloudStatus[]>('cloud_status'),
    connect: (provider: Provider) => invoke<VaultInfo[]>('cloud_connect', { provider }),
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
    onLock: (f: () => void) => listen('lock', f)
};

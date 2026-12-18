// Runs the interface in a plain browser with a sample vault in memory. Never part of a release build.
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import * as K from 'kdbxweb';
import * as V from './core/vault';

export async function mockBackend() {
    const argon2 = async (a: Record<string, string>) => V.toB64(await crypto.subtle.digest('SHA-256', V.fromB64(a.password)));
    V.setArgon2(async (p) => crypto.subtle.digest('SHA-256', p));

    const db = V.create(V.credentials('demo'), 'Sample');
    const names = ['Personal', 'Finance', 'Work', 'Shopping'];
    const [personal, finance, work, shopping] = names.map((n) => db.createGroup(db.getDefaultGroup(), n).uuid.id);
    const otp = 'otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const add = (g: string, Title: string, UserName: string, URL: string, Password: string, more = {}) =>
        V.add(db, g, { Title, UserName, URL, Password, ...more });
    add(personal, 'Northwind Mail', 'alex.rivera@example.com', 'mail.example.com', 'Rừng7-thuyền-Ấm-41', { otp, Notes: 'Recovery codes are in the desk drawer.' });
    add(finance, 'Blue River Bank', 'alex.rivera', 'https://bank.example', 'q8#Vt!2mZr$0Lx&c', { otp });
    add(finance, 'Tangerine Pay', 'alex.rivera@example.com', 'pay.example', 'summer2019');
    const code = add(work, 'Code Hosting', 'arivera', 'git.example.org', 'hT4_pwe9Kq-Zu72nBa1y', { otp });
    code.fields.set('Recovery PIN', K.ProtectedValue.fromString('4321-9876'));
    add(work, 'Staging server', 'deploy', 'ssh.example.net', '7Yd%kWm3*Lp9sQe!', { Notes: 'Port\t2222\nUser\tdeploy' });
    add(personal, 'Home Wi-Fi', 'Rivera-5G', '', 'maple-kettle-orbit-88');
    add(shopping, 'Page & Co. <Books>', 'alex.rivera@example.com', 'books.example', 'bN2x!8fRw0@uGh5t');
    // The well-known BIP39 test phrase, never a real wallet's.
    V.add(db, finance, { Title: 'Cold wallet', Notes: 'Paper copy in the safe.' }, {
        wallet: {
            app: 'Ledger Nano X', passphrase: '', phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
            keys: [
                { coin: 'BTC', label: 'Native SegWit', address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', key: '' },
                { coin: 'DOGE', label: 'Main', address: 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L', key: 'QSample-not-a-real-key' }
            ]
        }
    });

    let data = V.toB64(await V.serialize(db));
    let rev = 1;
    let settings = { language: 'en', theme: 'system', lockMinutes: 5, clipboardSeconds: 30, lockWithScreen: true, sort: 'name', pinned: [] as string[] };
    const vault = { id: 'demo', name: 'personal.kdbx', kind: 'onedrive', place: 'OneDrive', own: false };
    const commands: Record<string, (a: any) => unknown> = {
        // #two adds a second vault, which reads the same sample, for trying several open vaults.
        vaults: () => (location.hash === '#empty' ? [] : location.hash === '#two' ? [vault, { ...vault, id: 'work', name: 'work.kdbx', kind: 'file', place: 'Documents' }] : [vault]),
        vault_read: () => ({ data, rev: String(rev), offline: null, stash: null }),
        vault_rev: () => String(rev),
        vault_write: (a) => {
            data = a.data;
            return String(++rev);
        },
        argon2,
        cloud_status: () => [{ provider: 'onedrive', configured: true, connected: true }, { provider: 'gdrive', configured: true, connected: false }],
        vault_export: () => true,
        key_file_save: () => true,
        file_save: () => true,
        file_pick: () => ({ name: 'scan.pdf', data: btoa('%PDF-1.4 sample') }),
        clipboard_image: () => null,
        onedrive_list: () => [{ id: '1', name: 'Documents', folder: true }, { id: '2', name: 'personal.kdbx', folder: false }],
        insets: () => ({ top: 32, right: 0, bottom: 24, left: 0 }),
        copy: (a) => (a.secret ? settings.clipboardSeconds : 0),
        settings: () => settings,
        settings_save: (a) => {
            settings = a.value;
        }
    };
    mockWindows('main');
    mockIPC((cmd, args) => commands[cmd]?.(args) ?? null, { shouldMockEvents: true });
}

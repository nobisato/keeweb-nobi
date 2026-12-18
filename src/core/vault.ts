// Reading and changing .kdbx vaults. No interface code and no I/O here.
import * as K from 'kdbxweb';

export type Db = K.Kdbx;
export type Entry = K.KdbxEntry;

export const buf = (u: Uint8Array | ArrayBuffer): ArrayBuffer =>
    u instanceof ArrayBuffer ? u : (u.slice().buffer as ArrayBuffer);
export const toB64 = (b: ArrayBuffer | Uint8Array) => K.ByteUtils.bytesToBase64(buf(b));
export const fromB64 = (s: string) => buf(K.ByteUtils.base64ToBytes(s));

/** Set only while saving, so that checking the result does not derive the same key a second time. */
let derived: Map<string, ArrayBuffer> | null = null;

export function setArgon2(impl: Parameters<typeof K.CryptoEngine.setArgon2Impl>[0]) {
    K.CryptoEngine.setArgon2Impl(async (password, salt, ...rest) => {
        const id = [toB64(password), toB64(salt), ...rest].join();
        const known = derived?.get(id);
        // Copies, because kdbxweb wipes the buffers it is given.
        if (known) return known.slice(0);
        const hash = await impl(password, salt, ...rest);
        derived?.set(id, hash.slice(0));
        return hash;
    });
}

// kdbxweb drops every tab while reading, which silently damages notes written by other apps.
// An escaped tab survives. Whitespace between tags is left alone.
const XmlUtils = K.XmlUtils as { parse: typeof K.XmlUtils.parse };
const parseXml = XmlUtils.parse;
XmlUtils.parse = (xml) =>
    parseXml(
        xml.replace(/[^<]+/g, (m) => {
            const end = m.indexOf('>') + 1;
            return end && m.includes('\t', end) && m.slice(end).trim() ? m.slice(0, end) + m.slice(end).replace(/\t/g, '&#9;') : m;
        })
    );

// kdbxweb leaves these out when it copies an item, so every merge would lose what other apps keep there.
for (const proto of [K.KdbxEntry.prototype, K.KdbxGroup.prototype] as { copyFrom(from: any): void }[]) {
    const copyFrom = proto.copyFrom;
    proto.copyFrom = function (this: any, from: any) {
        copyFrom.call(this, from);
        this.customData = from.customData && new Map(from.customData);
        this.previousParentGroup = from.previousParentGroup;
        this.tags = from.tags.slice();
        if ('qualityCheck' in from) this.qualityCheck = from.qualityCheck;
    };
}

/** Error with a short code that the interface translates. */
export class VaultError extends Error {
    constructor(readonly code: string) {
        super(code);
    }
}

export const credentials = (password: string, keyFile?: ArrayBuffer) =>
    // A key file without a password is different from a key file with an empty password.
    new K.Credentials(password || !keyFile ? K.ProtectedValue.fromString(password) : null, keyFile);

/** The same key file with a new password. */
export async function withPassword(old: K.KdbxCredentials, password: string): Promise<K.KdbxCredentials> {
    const c = credentials(password);
    await c.ready;
    c.keyFileHash = old.keyFileHash;
    return c;
}

/** A new KeePass 2 key file (.keyx) with 32 random bytes. */
export const newKeyFile = () => K.Credentials.createRandomKeyFile(2);

/** The same password with a new key file, or with none. A vault must keep at least one of them. */
export async function withKeyFile(old: K.KdbxCredentials, keyFile: Uint8Array | null): Promise<K.KdbxCredentials> {
    if (!keyFile && !old.passwordHash) throw new VaultError('no-password');
    const c = new K.Credentials(null, keyFile);
    await c.ready;
    c.passwordHash = old.passwordHash;
    return c;
}

/** What opens a vault, without the password itself: the hashes that KeePass derives its key from. */
export function keyOf(c: K.KdbxCredentials): string {
    const b64 = (v?: K.ProtectedValue) => v && toB64(v.getBinary());
    return JSON.stringify([b64(c.passwordHash) ?? null, b64(c.keyFileHash) ?? null]);
}

export async function credentialsOf(key: string): Promise<K.KdbxCredentials> {
    const [password, keyFile] = (JSON.parse(key) as (string | null)[]).map((v) => (v === null ? undefined : K.ProtectedValue.fromBinary(fromB64(v))));
    const c = new K.Credentials(null);
    await c.ready;
    c.passwordHash = password;
    c.keyFileHash = keyFile;
    return c;
}

/** Ten times what KeePass picks for a one-second delay on a fast computer. */
const MAX_AES_ROUNDS = 5e8;

/**
 * The header is not protected by the password, so whoever can write the file chooses these numbers.
 * Argon2 is limited on the Rust side.
 */
function checkWork(data: ArrayBuffer) {
    let rounds: unknown;
    try {
        const h = K.KdbxHeader.read(new K.BinaryStream(data), { kdbx: new K.Kdbx() } as K.KdbxContext);
        rounds = h.keyEncryptionRounds ?? h.kdfParameters?.get('R');
    } catch {
        return; // Loading reports what is wrong with the header.
    }
    const n = rounds instanceof K.Int64 ? rounds.hi * 2 ** 32 + rounds.lo : Number(rounds ?? 0);
    if (n > MAX_AES_ROUNDS) throw new VaultError('kdf-too-large');
}

export async function load(data: ArrayBuffer, cred: K.KdbxCredentials): Promise<Db> {
    checkWork(data);
    try {
        return await K.Kdbx.load(data, cred);
    } catch (e) {
        if (e instanceof K.KdbxError) {
            const C = K.Consts.ErrorCodes;
            if (e.code === C.InvalidKey) throw new VaultError('wrong-key');
            if (e.code === C.BadSignature || e.code === C.FileCorrupt) throw new VaultError('damaged');
            if (e.code === C.InvalidVersion || e.code === C.Unsupported) throw new VaultError('unsupported');
        }
        throw e;
    }
}

export function create(cred: K.KdbxCredentials, name: string): Db {
    const db = K.Kdbx.create(cred, name);
    useStrongKdf(db);
    return db;
}

const MEMORY = 64 * 1024 * 1024;

function useStrongKdf(db: Db) {
    db.setKdf(K.Consts.KdfId.Argon2id);
    // kdbxweb defaults to 1 MiB, which is far too cheap to guess against.
    const T = K.VarDictionary.ValueType;
    const p = db.header.kdfParameters!;
    p.set('M', T.UInt64, K.Int64.from(MEMORY));
    p.set('I', T.UInt64, K.Int64.from(10));
    p.set('P', T.UInt32, 2);
}

/** Raises key derivation that is cheaper to guess against than ours. KDBX 3 has no Argon2 and stays as it is. */
export function strengthen(db: Db) {
    if (db.versionMajor >= 4 && memoryOf(db) < MEMORY) useStrongKdf(db);
}

const memoryOf = (db: Db) => Number(db.header.kdfParameters?.get('M') ?? 0);

/** Takes over a newer format and stronger key derivation, which kdbxweb would undo with the next save. */
function mergeHeader(db: Db, remote: Db) {
    if (remote.versionMajor > db.versionMajor) db.setVersion(remote.versionMajor as 4);
    if (remote.versionMajor === db.versionMajor) db.header.versionMinor = Math.max(db.versionMinor, remote.versionMinor);
    if (memoryOf(remote) > memoryOf(db)) db.header.kdfParameters = remote.header.kdfParameters;
}

const entriesOf = (db: Db) => new Map(db.groups.flatMap((g) => [...g.allEntries()]).map((e) => [e.uuid.id, e]));

/** Puts an entry that is no longer in the vault back, into its group or the nearest one that still exists. */
export function revive(db: Db, e: Entry) {
    let to: K.KdbxGroup | undefined;
    for (let g = e.parentGroup; g && !to; g = g.parentGroup) to = db.getGroup(g.uuid);
    e.parentGroup = to ?? db.getDefaultGroup();
    e.parentGroup.entries.push(e);
    e.times.locationChanged = new Date();
    db.deletedObjects = db.deletedObjects.filter((d) => d.uuid?.id !== e.uuid.id);
}

/**
 * Merges another copy into `db`. Returns true if that copy lacks logins that only the merge could save.
 *
 * kdbxweb drops logins nobody meant to delete: new ones in a group that was deleted elsewhere, and ones edited after
 * they were deleted elsewhere. Those are put back here.
 */
export function merge(db: Db, remote: Db): boolean {
    const [ours, theirs] = [entriesOf(db), entriesOf(remote)];
    const deleted = new Map<string, number>();
    for (const d of [...db.deletedObjects, ...remote.deletedObjects]) {
        if (d.uuid) deleted.set(d.uuid.id, Math.max(deleted.get(d.uuid.id) ?? 0, d.deletionTime?.getTime() || 0));
    }
    // Attachments and icons of logins that are put back must not be cleaned up before that.
    db.cleanup = () => {};
    let revived = false;
    try {
        db.merge(remote);
        mergeHeader(db, remote);
        const left = entriesOf(db);
        for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
            if (left.has(id)) continue;
            const [our, their] = [ours.get(id), theirs.get(id)];
            const changed = Math.max(our?.lastModTime || 0, their?.lastModTime || 0);
            if (deleted.has(id) && changed <= deleted.get(id)!) continue;
            let e = our;
            if (!e) {
                e = new K.KdbxEntry();
                e.copyFrom(their!);
                e.parentGroup = their!.parentGroup;
            }
            if (their) e.merge({ remoteEntries: theirs } as Parameters<Entry['merge']>[0]);
            revive(db, e);
            revived = true;
        }
    } finally {
        delete (db as Partial<Db>).cleanup;
    }
    db.cleanup({ historyRules: true, customIcons: true, binaries: true });
    return revived;
}

/** Entries, their versions and attachments: a file that lost any of them must not replace a good one. */
const count = (db: Db) => {
    let n = 0;
    for (const g of db.groups) for (const e of g.allEntries()) for (const x of [e, ...e.history]) n += 1 + x.binaries.size;
    return n;
};

/** Encrypts the vault, then opens the result to prove it is readable before anything is overwritten. */
export async function serialize(db: Db): Promise<ArrayBuffer> {
    // Files that were attached in a form and then removed, or never saved, are not kept in the vault.
    db.cleanup({ historyRules: true, binaries: true });
    try {
        for (;;) {
            derived = new Map();
            const expected = count(db);
            const data = await db.save();
            if (count(await load(data.slice(0), db.credentials)) === expected) return data;
            // An edit made while saving also changes the count; only then is another try worthwhile.
            if (count(db) === expected) throw new VaultError('verify-failed');
        }
    } finally {
        derived = null;
    }
}

export const text = (v: K.KdbxEntryField | undefined): string =>
    v === undefined ? '' : typeof v === 'string' ? v : v.getText();
export const field = (e: Entry, name: string) => text(e.fields.get(name));

export const binId = (db: Db) => (db.meta.recycleBinEnabled ? db.meta.recycleBinUuid?.id : undefined);

/** Deleting this would not go to the bin but be final. */
export const isFinal = (db: Db, i: Item) => i.deleted || !db.meta.recycleBinEnabled;

export interface GroupInfo {
    id: string;
    name: string;
    depth: number;
    /** This group and everything below it. */
    ids: Set<string>;
}

export function groups(db: Db): GroupInfo[] {
    const bin = binId(db);
    const out: GroupInfo[] = [];
    const walk = (g: K.KdbxGroup, depth: number) => {
        if (g.uuid.id === bin) return;
        const ids = new Set<string>();
        for (const s of g.allGroups()) if (s.uuid.id !== bin) ids.add(s.uuid.id);
        out.push({ id: g.uuid.id, name: g.name ?? '', depth, ids });
        g.groups.forEach((s) => walk(s, depth + 1));
    };
    db.getDefaultGroup().groups.forEach((g) => walk(g, 0));
    return out;
}

export interface Item {
    id: string;
    title: string;
    user: string;
    url: string;
    groupId: string;
    groupName: string;
    deleted: boolean;
    weak: boolean;
    /** The same password is used by another login that is not deleted. */
    reused: boolean;
    expired: boolean;
    tags: string[];
    /** One of COLORS, if the login has one. */
    color?: string;
    /** A crypto wallet rather than a login. Its coins stand in for the user name. */
    wallet: boolean;
    created: number;
    modified: number;
    search: string;
    entry: Entry;
}

/** Colours a login can be marked with, stored as KeePass background colours. */
export const COLORS = ['#e5484d', '#f76b15', '#f5c400', '#30a46c', '#0a66e8', '#8e4ec6'];

export const atRisk = (i: Item) => i.weak || i.reused || i.expired;

export const fold = (s: string) =>
    s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

export function items(db: Db, now = Date.now()): Item[] {
    const bin = binId(db);
    const out: Item[] = [];
    const uses = new Map<string, number>();
    const walk = (g: K.KdbxGroup, deleted: boolean) => {
        deleted ||= g.uuid.id === bin;
        for (const e of g.entries) {
            const [title, login, url, notes] = ['Title', 'UserName', 'URL', 'Notes'].map((f) => field(e, f));
            const password = field(e, 'Password');
            const w = isWallet(e) ? wallet(e) : null;
            const user = w ? [...new Set(w.keys.map((k) => k.coin))].join(' · ') : login;
            // A wallet's addresses can be found by typing, but never its phrase or keys.
            const coins = w ? [w.app, ...w.keys.flatMap((k) => [k.coin, coinName(k.coin), k.label, k.address])] : [];
            if (!deleted && password) uses.set(password, (uses.get(password) ?? 0) + 1);
            // Hidden extra fields are left out, as hidden values should not turn up by typing.
            const open = [...extras(e).filter((x) => !x.secret).flatMap((x) => [x.name, x.value]), ...coins];
            out.push({
                id: e.uuid.id,
                title,
                user,
                url,
                groupId: g.uuid.id,
                groupName: g.name ?? '',
                deleted,
                weak: !deleted && password !== '' && strength(password).level === 'weak',
                reused: false,
                expired: !deleted && !!e.times.expires && !!e.times.expiryTime && e.times.expiryTime.getTime() <= now,
                tags: e.tags.slice(),
                color: COLORS.includes(e.bgColor?.toLowerCase() ?? '') ? e.bgColor!.toLowerCase() : undefined,
                wallet: !!w,
                created: e.times.creationTime?.getTime() ?? 0,
                modified: e.times.lastModTime?.getTime() ?? 0,
                search: fold([title, user, url, notes, ...e.tags, ...open].join('\n')),
                entry: e
            });
        }
        g.groups.forEach((s) => walk(s, deleted));
    };
    db.groups.forEach((g) => walk(g, false));
    for (const i of out) {
        const password = field(i.entry, 'Password');
        i.reused = !i.deleted && password !== '' && (uses.get(password) ?? 0) > 1;
    }
    const order = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    return out.sort((a, b) => order.compare(a.title, b.title) || order.compare(a.user, b.user));
}

export function findEntry(db: Db, id: string): Entry {
    for (const g of db.groups) for (const e of g.allEntries()) if (e.uuid.id === id) return e;
    throw new VaultError('entry-gone');
}

export type Fields = Record<'Title' | 'UserName' | 'Password' | 'URL' | 'Notes' | 'otp', string>;

const protect: Record<string, 'title' | 'userName' | 'password' | 'url' | 'notes'> = {
    Title: 'title',
    UserName: 'userName',
    Password: 'password',
    URL: 'url',
    Notes: 'notes'
};

const KNOWN = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp', 'TOTP Seed', 'TOTP Settings']);

/**
 * Whether a field is one of the login's own extra fields, such as a PIN, rather than one the app knows. In a wallet, the
 * wallet's own fields are not extra fields.
 */
export const isExtra = (name: string, inWallet = false) => !KNOWN.has(name) && !name.startsWith('TimeOtp-') && !(inWallet && isWalletField(name));

// A crypto wallet keeps everything in plain KeePass fields, so that other KeePass apps can still show and change it.
const PHRASE = 'Recovery phrase';
const APP = 'Wallet app';
const PASS = 'Wallet passphrase';
const KEY_FIELD = /^Key (\d+) (coin|label|address|private key)$/;
const isWalletField = (name: string) => name === PHRASE || name === APP || name === PASS || KEY_FIELD.test(name);

export interface WalletKey {
    /** A short name such as BTC, or any name the user typed. */
    coin: string;
    label: string;
    address: string;
    /** The private key. */
    key: string;
}

export interface Wallet {
    app: string;
    phrase: string;
    /** The optional BIP39 passphrase, also called the 25th word. */
    passphrase: string;
    keys: WalletKey[];
}

/** Coins offered in the wallet form: short name, full name, colour. */
export const COINS: [string, string, string][] = [
    ['BTC', 'Bitcoin', '#f7931a'],
    ['ETH', 'Ethereum', '#627eea'],
    ['DOGE', 'Dogecoin', '#c2a633'],
    ['SOL', 'Solana', '#14b88a'],
    ['BNB', 'BNB Chain', '#d9a40b'],
    ['TRX', 'Tron', '#eb0029'],
    ['LTC', 'Litecoin', '#345d9d'],
    ['TON', 'TON', '#0098ea']
];
export const coinName = (coin: string) => COINS.find(([c]) => c === coin)?.[1] ?? coin;
export const coinColor = (coin: string) => COINS.find(([c]) => c === coin)?.[2] ?? '#7a7f8c';

/** A wallet has a recovery phrase field and no user name or password, so a login that only has such an extra field stays a login. */
export const isWallet = (e: Entry) => e.fields.has(PHRASE) && !field(e, 'UserName') && !field(e, 'Password');

export function wallet(e: Entry): Wallet {
    const keys = new Map<number, WalletKey>();
    const part = { coin: 'coin', label: 'label', address: 'address', 'private key': 'key' } as const;
    for (const [k, v] of e.fields) {
        const m = KEY_FIELD.exec(k);
        if (!m) continue;
        const x = keys.get(+m[1]) ?? { coin: '', label: '', address: '', key: '' };
        x[part[m[2] as keyof typeof part]] = text(v);
        keys.set(+m[1], x);
    }
    return { app: field(e, APP), phrase: field(e, PHRASE), passphrase: field(e, PASS), keys: [...keys].sort((a, b) => a[0] - b[0]).map(([, x]) => x) };
}

/** Trimmed, with the phrase's words one space apart and without keys that have nothing but a coin. */
const cleanWallet = (w: Wallet): Wallet => ({
    app: w.app.trim(),
    phrase: w.phrase.trim().split(/\s+/).join(' '),
    passphrase: w.passphrase,
    keys: w.keys
        .map((k) => ({ coin: k.coin.trim() || 'BTC', label: k.label.trim(), address: k.address.trim(), key: k.key.trim() }))
        .filter((k) => k.label || k.address || k.key)
});

/** Coins the vault's wallets use that are not in COINS, so that a coin typed once is offered again. */
export function ownCoins(db: Db): string[] {
    const out = new Set<string>();
    for (const g of db.groups) for (const e of g.allEntries()) if (isWallet(e)) for (const k of wallet(e).keys) if (!COINS.some(([c]) => c === k.coin)) out.add(k.coin);
    return [...out].sort();
}

export interface Extra {
    name: string;
    value: string;
    /** Hidden on screen and kept encrypted in memory, like a password. */
    secret: boolean;
}

export const extras = (e: Entry): Extra[] =>
    [...e.fields].filter(([k]) => isExtra(k, isWallet(e))).map(([name, v]) => ({ name, value: text(v), secret: typeof v !== 'string' }));

/** Names must be filled in, differ from each other and from the fields the app knows. */
export const badExtras = (list: Extra[], inWallet = false) =>
    list.some((x, i) => !x.name.trim() || !isExtra(x.name.trim(), inWallet) || list.findIndex((y) => y.name.trim() === x.name.trim()) !== i);

export type Attachment = Entry['binaries'] extends Map<string, infer V> ? V : never;

/** Puts a file in the vault's attachment store. It belongs to a login once the login's attachments name it. */
export const newAttachment = (db: Db, data: Uint8Array | ArrayBuffer): Promise<Attachment> => db.createBinary(K.ProtectedValue.fromBinary(buf(data)));

export function attachmentData(a: Attachment): Uint8Array {
    const v = 'hash' in a ? a.value : a;
    return new Uint8Array(v instanceof K.ProtectedValue ? v.getBinary() : v);
}

export const attachmentSize = (a: Attachment) => ('hash' in a ? a.value : a).byteLength;

const sameFiles = (a: Map<string, Attachment>, b: Map<string, Attachment>) => a.size === b.size && [...a].every(([n, v]) => b.get(n) === v);

/** Extra fields, attachments, tags, colour and expiry, each given whole and only when the form changed them. */
export interface More {
    extras?: Extra[];
    files?: Map<string, Attachment>;
    tags?: string[];
    /** A colour from COLORS, or '' for none. */
    color?: string;
    /** null for never. */
    expires?: Date | null;
    /** Makes the entry a crypto wallet, or changes it. */
    wallet?: Wallet;
}

/** Tags as KeePass keeps them: trimmed, without empty or repeated ones. */
export const cleanTags = (list: string[]) => [...new Set(list.map((x) => x.trim()).filter(Boolean))];

const expiryOf = (e: Entry) => (e.times.expires && e.times.expiryTime ? e.times.expiryTime.getTime() : null);

/** Writes changed fields, keeping the old version in the entry's history. Returns false if nothing changed. */
export function update(db: Db, e: Entry, values: Partial<Fields>, isNew = false, more: More = {}): boolean {
    const changed = Object.entries(values).filter(([k, v]) => field(e, k) !== v);
    const w = more.wallet && cleanWallet(more.wallet);
    const inWallet = !!w || isWallet(e);
    const list = more.extras?.map((x) => ({ ...x, name: x.name.trim() }));
    if (list && badExtras(list, inWallet)) throw new VaultError('field-name');
    const newWallet = !!w && JSON.stringify(w) !== JSON.stringify(isWallet(e) ? wallet(e) : null);
    const newExtras = !!list && JSON.stringify(list) !== JSON.stringify(extras(e));
    const newFiles = !!more.files && !sameFiles(more.files, e.binaries);
    const tags = more.tags && cleanTags(more.tags);
    const newTags = !!tags && tags.join('\n') !== e.tags.join('\n');
    const newColor = more.color !== undefined && more.color !== (e.bgColor ?? '');
    const newExpiry = more.expires !== undefined && (more.expires?.getTime() ?? null) !== expiryOf(e);
    if (!changed.length && !newExtras && !newFiles && !newTags && !newColor && !newExpiry && !newWallet) return false;
    if (!isNew) e.pushHistory();
    for (const [k, v] of changed) {
        const secret =
            k === 'otp' || db.meta.memoryProtection[protect[k]] || e.fields.get(k) instanceof K.ProtectedValue;
        if (k === 'otp' && !v) e.fields.delete(k);
        else e.fields.set(k, secret ? K.ProtectedValue.fromString(v) : v);
    }
    if (newWallet) {
        for (const k of [...e.fields.keys()]) if (isWalletField(k)) e.fields.delete(k);
        const secret = (v: string) => K.ProtectedValue.fromString(v);
        e.fields.set(PHRASE, secret(w!.phrase));
        if (w!.app) e.fields.set(APP, w!.app);
        if (w!.passphrase) e.fields.set(PASS, secret(w!.passphrase));
        w!.keys.forEach((k, i) => {
            const n = `Key ${i + 1}`;
            e.fields.set(`${n} coin`, k.coin);
            if (k.label) e.fields.set(`${n} label`, k.label);
            if (k.address) e.fields.set(`${n} address`, k.address);
            if (k.key) e.fields.set(`${n} private key`, secret(k.key));
        });
    }
    if (newExtras) {
        for (const k of [...e.fields.keys()]) if (isExtra(k, inWallet)) e.fields.delete(k);
        for (const x of list!) e.fields.set(x.name, x.secret ? K.ProtectedValue.fromString(x.value) : x.value);
    }
    if (newFiles) {
        e.binaries = new Map(more.files);
        // A save or merge since the file was attached may have cleared it from the store as unused. kdbxweb would then
        // leave it, and the entry's later attachments, out of the file without a word.
        for (const a of e.binaries.values()) if ('hash' in a) db.binaries.addWithHash(a);
    }
    if (newTags) e.tags = tags!;
    if (newColor) e.bgColor = more.color || undefined;
    if (newExpiry) {
        e.times.expires = !!more.expires;
        e.times.expiryTime = more.expires ?? undefined;
    }
    e.times.update();
    return true;
}

export function add(db: Db, groupId: string | undefined, values: Partial<Fields>, more: More = {}): Entry {
    const e = db.createEntry((groupId && db.getGroup(groupId)) || db.getDefaultGroup());
    update(db, e, values, true, more);
    return e;
}

/**
 * Adds imported logins under a new top-level group, with a subgroup for each group or folder they name.
 * Returns how many were added.
 */
export function importLogins(db: Db, groupName: string, list: { values: Partial<Fields>; group: string; extras: Extra[] }[]): number {
    const top = db.createGroup(db.getDefaultGroup(), groupName);
    const subs = new Map<string, K.KdbxGroup>();
    for (const x of list) {
        let g = top;
        if (x.group) {
            if (!subs.has(x.group)) subs.set(x.group, db.createGroup(top, x.group));
            g = subs.get(x.group)!;
        }
        // Names that clash with each other or with known fields are left out rather than failing the whole import.
        const extras = x.extras.filter((y, i) => !badExtras([y]) && x.extras.findIndex((z) => z.name === y.name) === i);
        add(db, g.uuid.id, x.values, { extras });
    }
    return list.length;
}

/** A new login in the same group with the same fields, attachments, tags and colour, but no history. */
export function duplicate(db: Db, e: Entry, title: string): Entry {
    const copy = db.createEntry(e.parentGroup ?? db.getDefaultGroup());
    const { uuid, times } = copy;
    copy.copyFrom(e);
    copy.uuid = uuid;
    copy.times = times;
    const old = e.fields.get('Title');
    copy.fields.set('Title', old instanceof K.ProtectedValue ? K.ProtectedValue.fromString(title) : title);
    return copy;
}

export function moveTo(db: Db, e: Entry, groupId: string) {
    const g = db.getGroup(groupId);
    if (g && e.parentGroup !== g) db.move(e, g);
}

function inBin(db: Db, g: K.KdbxGroup | undefined): boolean {
    for (const bin = binId(db); g; g = g.parentGroup) if (g.uuid.id === bin) return true;
    return false;
}

/**
 * Moves to the recycle bin; deletes for good if it is already there or the vault has none. Without `final`, a login
 * that another device has put in the bin meanwhile stays there.
 */
export function trash(db: Db, e: Entry, final = true) {
    if (inBin(db, e.parentGroup)) return final ? db.move(e, null) : undefined;
    // Other apps only make the bin when it is first needed. Without one, kdbxweb would delete for good.
    if (db.meta.recycleBinEnabled) db.createRecycleBin();
    db.remove(e);
}

export function restore(db: Db, e: Entry) {
    const prev = e.previousParentGroup && db.getGroup(e.previousParentGroup);
    db.move(e, prev && !inBin(db, prev) ? prev : db.getDefaultGroup());
}

/** Earlier versions of an entry, newest first. The vault decides how many are kept, usually 10. */
export const versions = (e: Entry): Entry[] => [...e.history].sort((a, b) => b.lastModTime - a.lastModTime);

/** Names of the fields and attachments that differ between two versions. */
export function differences(a: Entry, b: Entry): string[] {
    const names = new Set([...a.fields.keys(), ...b.fields.keys()]);
    const files = (e: Entry) => [...e.binaries].map(([name, v]) => name + ('hash' in v ? v.hash : '')).sort().join();
    const out = [...names].filter((n) => field(a, n) !== field(b, n));
    return files(a) === files(b) ? out : [...out, 'attachments'];
}

/** Brings an earlier version back. The present one joins the history, so this can be undone. */
export function revert(e: Entry, version: Entry) {
    const { locationChanged } = e.times;
    const { previousParentGroup } = e;
    e.pushHistory();
    e.copyFrom(version);
    e.previousParentGroup = previousParentGroup;
    e.times.locationChanged = locationChanged;
    e.times.update();
}

const findGroup = (db: Db, id: string): K.KdbxGroup => {
    const g = db.getGroup(id);
    if (!g || inBin(db, g)) throw new VaultError('group-gone');
    return g;
};

/** Returns the new group's ID. Without `parentId` it goes to the top level. */
export const addGroup = (db: Db, name: string, parentId?: string): string =>
    db.createGroup(parentId ? findGroup(db, parentId) : db.getDefaultGroup(), name).uuid.id;

export function renameGroup(db: Db, id: string, name: string) {
    const g = findGroup(db, id);
    g.name = name;
    g.times.update();
}

/** Moves a group with everything in it to the recycle bin. An empty one is simply removed. */
export function trashGroup(db: Db, id: string) {
    const g = findGroup(db, id);
    if (![...g.allEntries()].length) return db.move(g, null);
    if (db.meta.recycleBinEnabled) db.createRecycleBin();
    db.remove(g);
}

// Passwords

export interface GenOptions {
    length: number;
    upper?: boolean;
    lower?: boolean;
    digits: boolean;
    symbols: boolean;
    brackets?: boolean;
    /** Also use the look-alikes I, O, l, 0 and 1. */
    similar?: boolean;
}

export const KINDS = ['upper', 'lower', 'digits', 'symbols', 'brackets'] as const;
const SETS = { upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower: 'abcdefghijkmnopqrstuvwxyz', digits: '23456789', symbols: '!@#$%^&*-_=+?', brackets: '()[]{}<>' };
const ALIKE: Partial<Record<(typeof KINDS)[number], string>> = { upper: 'IO', lower: 'l', digits: '01' };

function randomBelow(n: number): number {
    const b = new Uint32Array(1);
    const limit = 2 ** 32 - (2 ** 32 % n);
    do crypto.getRandomValues(b);
    while (b[0] >= limit);
    return b[0] % n;
}

/** Words picked at random from `list`, joined with dashes. With 7772 words, each adds almost 13 bits. */
export function passphrase(count: number, list: string[]): string {
    return Array.from({ length: count }, () => list[randomBelow(list.length)]).join('-');
}

export function generate(o: GenOptions): string {
    // Upper and lower case are on unless turned off.
    const sets = KINDS.filter((k) => o[k] ?? (k === 'upper' || k === 'lower')).map((k) => SETS[k] + (o.similar ? (ALIKE[k] ?? '') : ''));
    if (!sets.length) sets.push(SETS.lower);
    // Shorter than the number of kinds, no password could have them all and the loop below would never end.
    const length = Math.max(o.length, sets.length);
    const all = sets.join('');
    // Redraw until every chosen kind appears: unlike fixing positions, this keeps all valid results equally likely.
    for (;;) {
        let r = '';
        while (r.length < length) r += all[randomBelow(all.length)];
        if (sets.every((s) => [...r].some((c) => s.includes(c)))) return r;
    }
}

export interface Strength {
    level: 'weak' | 'fair' | 'strong';
    percent: number;
}

const COMMON = /pass(word|wd)?|mat ?khau|admin|qwerty|asdf|zxcv|iloveyou|anhyeuem|welcome|letmein|login|abc|(0?[1-9]|[12]\d|3[01])(0?[1-9]|1[0-2])(19|20)\d\d|(19|20)\d\d/gi;

/** A rough upper bound. It cannot recognise a leaked or reused password. */
export function strength(p: string): Strength {
    const kinds: [RegExp, number][] = [[/[a-z]/, 26], [/[A-Z]/, 26], [/\d/, 10], [/[^A-Za-z\d]/, 33]];
    const pool = kinds.reduce((n, [re, size]) => n + (re.test(p) ? size : 0), 0);
    // Common words, keyboard rows, years and dates are what guessing tools try first: each counts as one character.
    const plain = p.replace(COMMON, '\u0001');
    // Repeats and runs such as "aaaa" or "1234" count once.
    let length = 0;
    const c = [...plain].map((x) => x.codePointAt(0)!);
    c.forEach((x, i) => {
        const d = x - c[i - 1];
        if (!(i > 1 && Math.abs(d) <= 1 && d === c[i - 1] - c[i - 2])) length++;
    });
    const bits = length * Math.log2(pool || 1);
    return { level: bits < 55 ? 'weak' : bits < 80 ? 'fair' : 'strong', percent: Math.min(100, Math.round(bits)) };
}

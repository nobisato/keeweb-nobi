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

const count = (db: Db) => {
    let n = 0;
    for (const g of db.groups) for (const e of g.allEntries()) n += 1 + e.history.length;
    return n;
};

/** Encrypts the vault, then opens the result to prove it is readable before anything is overwritten. */
export async function serialize(db: Db): Promise<ArrayBuffer> {
    db.cleanup({ historyRules: true });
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
    search: string;
    entry: Entry;
}

export const fold = (s: string) =>
    s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

export function items(db: Db): Item[] {
    const bin = binId(db);
    const out: Item[] = [];
    const walk = (g: K.KdbxGroup, deleted: boolean) => {
        deleted ||= g.uuid.id === bin;
        for (const e of g.entries) {
            const [title, user, url] = ['Title', 'UserName', 'URL'].map((f) => field(e, f));
            const password = field(e, 'Password');
            out.push({
                id: e.uuid.id,
                title,
                user,
                url,
                groupId: g.uuid.id,
                groupName: g.name ?? '',
                deleted,
                weak: !deleted && password !== '' && strength(password).level === 'weak',
                search: fold([title, user, url, ...e.tags].join('\n')),
                entry: e
            });
        }
        g.groups.forEach((s) => walk(s, deleted));
    };
    db.groups.forEach((g) => walk(g, false));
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

/** Writes changed fields, keeping the old version in the entry's history. Returns false if nothing changed. */
export function update(db: Db, e: Entry, values: Partial<Fields>, isNew = false): boolean {
    const changed = Object.entries(values).filter(([k, v]) => field(e, k) !== v);
    if (!changed.length) return false;
    if (!isNew) e.pushHistory();
    for (const [k, v] of changed) {
        const secret =
            k === 'otp' || db.meta.memoryProtection[protect[k]] || e.fields.get(k) instanceof K.ProtectedValue;
        if (k === 'otp' && !v) e.fields.delete(k);
        else e.fields.set(k, secret ? K.ProtectedValue.fromString(v) : v);
    }
    e.times.update();
    return true;
}

export function add(db: Db, groupId: string | undefined, values: Partial<Fields>): Entry {
    const e = db.createEntry((groupId && db.getGroup(groupId)) || db.getDefaultGroup());
    update(db, e, values, true);
    return e;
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
    digits: boolean;
    symbols: boolean;
}

// Without the look-alikes I, l, O, 0 and 1.
const SETS = { letters: 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', digits: '23456789', symbols: '!@#$%^&*-_=+?' };

function randomBelow(n: number): number {
    const b = new Uint8Array(1);
    const limit = 256 - (256 % n);
    do crypto.getRandomValues(b);
    while (b[0] >= limit);
    return b[0] % n;
}

export function generate(o: GenOptions): string {
    const sets = [SETS.letters, o.digits && SETS.digits, o.symbols && SETS.symbols].filter((s) => !!s) as string[];
    const all = sets.join('');
    // Redraw until every chosen kind appears: unlike fixing positions, this keeps all valid results equally likely.
    for (;;) {
        let r = '';
        while (r.length < o.length) r += all[randomBelow(all.length)];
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

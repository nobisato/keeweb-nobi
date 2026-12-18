import { argon2Sync } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import * as K from 'kdbxweb';
import * as V from '../src/core/vault';
import { base32, code, ofEntry, parse } from '../src/core/otp';
import { importRows, parseCsv } from '../src/core/csv';
import { checkPhrase } from '../src/core/seed';
import { Session, type Backend } from '../src/core/session';

const useArgon2 = () =>
    V.setArgon2(async (message, nonce, memory, passes, tagLength, parallelism, type) =>
        V.buf(
            argon2Sync(type === 0 ? 'argon2d' : 'argon2id', {
                message: new Uint8Array(message), nonce: new Uint8Array(nonce), memory, passes, tagLength, parallelism
            })
        )
    );
beforeAll(useArgon2);

const cred = (p = 'mật khẩu chính') => V.credentials(p);

/** Small KDF settings keep the tests quick. */
function make() {
    const db = V.create(cred(), 'Test');
    db.header.kdfParameters!.set('M', K.VarDictionary.ValueType.UInt64, K.Int64.from(1024 * 1024));
    db.header.kdfParameters!.set('I', K.VarDictionary.ValueType.UInt64, K.Int64.from(1));
    return db;
}

describe('key kept for fingerprint unlock', () => {
    const file = V.buf(new TextEncoder().encode('a key file'));
    it.each([['password', V.credentials('mật khẩu')], ['both', V.credentials('mật khẩu', file)], ['key file only', V.credentials('', file)]])('opens the vault: %s', async (_, c) => {
        const db = make();
        db.credentials = c;
        const data = await V.serialize(db);
        const key = V.keyOf(c);
        expect(key).not.toContain('mật khẩu');
        expect((await V.load(data, await V.credentialsOf(key))).meta.name).toBe('Test');
        await expect(V.load(data, await V.credentialsOf(V.keyOf(await cred('khác').ready)))).rejects.toThrow('wrong-key');
    });
});

/** A vault in memory that other devices can change and that can lose its connection. */
class Fake implements Backend {
    n = 1;
    online = true;
    stashed: string | null = null;
    cached: string;
    constructor(public data: string) {
        this.cached = data;
    }
    async read() {
        if (this.online) this.cached = this.data;
        return { data: this.cached, rev: String(this.n), offline: this.online ? null : 'offline', stash: this.stashed };
    }
    async rev() {
        if (!this.online) throw 'offline';
        return String(this.n);
    }
    async write(_: string, data: string, rev: string) {
        if (!this.online) throw 'offline';
        if (rev !== String(this.n)) throw 'conflict';
        this.data = this.cached = data;
        this.stashed = null;
        return String(++this.n);
    }
    async stash(_: string, data: string) {
        this.stashed = data;
    }
}

const start = async (db = make()) => new Fake(V.toB64(await V.serialize(db)));
const titles = (db: V.Db) => V.items(db).filter((i) => !i.deleted).map((i) => i.title);
const past = (e: V.Entry, seconds: number) => {
    e.times.lastModTime = e.times.locationChanged = new Date(Date.now() - seconds * 1000);
};

describe('vault', () => {
    it('keeps passwords in any script intact', async () => {
        const db = make();
        const all = ['mậtkhẩu123', '€1234', '中文密码', '😀ok', '𠀀x', ' spaces ', '<&">'];
        all.forEach((Password, i) => V.add(db, undefined, { Title: `t${i}`, Password }));
        const again = await V.load(await V.serialize(db), cred());
        expect(V.items(again).map((i) => V.field(i.entry, 'Password'))).toEqual(all);
        expect(V.items(again)[0].entry.fields.get('Password')).toBeInstanceOf(K.ProtectedValue);
    });

    it('keeps tabs and line breaks in notes', async () => {
        const db = make();
        const Notes = 'name\tvalue\n\tindented & <b>';
        V.add(db, undefined, { Title: 'a', Notes });
        expect(V.field(V.items(await V.load(await V.serialize(db), cred()))[0].entry, 'Notes')).toBe(Notes);
    });

    it('uses strong key derivation for new vaults', () => {
        const p = V.create(cred(), 'x').header.kdfParameters!;
        expect(Number(p.get('M')!.valueOf())).toBe(64 * 1024 * 1024);
        expect(Number(p.get('I')!.valueOf())).toBe(10);
        expect(K.ByteUtils.bytesToBase64(p.get('$UUID') as ArrayBuffer)).toBe(K.Consts.KdfId.Argon2id);
    });

    it('derives the key once per save', async () => {
        let n = 0;
        V.setArgon2(async (p) => (n++, crypto.subtle.digest('SHA-256', p)));
        try {
            const data = await V.serialize(make());
            expect(n).toBe(1);
            await V.load(data, cred());
            expect(n).toBe(2);
        } finally {
            useArgon2();
        }
    });

    it('reports a wrong password and a damaged file differently', async () => {
        const data = await V.serialize(make());
        await expect(V.load(data.slice(0), cred('no'))).rejects.toMatchObject({ code: 'wrong-key' });
        await expect(V.load(new Uint8Array(100).buffer, cred())).rejects.toMatchObject({ code: 'damaged' });
    });

    it('keeps what it does not show: attachments, custom fields and old versions', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a', Password: 'one' });
        e.fields.set('PIN', K.ProtectedValue.fromString('4321'));
        e.binaries.set('f.bin', await db.createBinary(new Uint8Array([1, 2, 3]).buffer));
        V.update(db, e, { Password: 'two' });
        expect(V.update(db, e, { Password: 'two' })).toBe(false);
        const r = V.items(await V.load(await V.serialize(db), cred()))[0].entry;
        expect(V.field(r, 'PIN')).toBe('4321');
        expect([...r.binaries.keys()]).toEqual(['f.bin']);
        expect(r.history.map((h) => V.field(h, 'Password'))).toEqual(['one']);
        expect(V.field(r, 'Password')).toBe('two');
    });

    it('moves to the bin, restores, then deletes for good', () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a' });
        V.trash(db, e);
        expect(V.items(db)[0].deleted).toBe(true);
        V.restore(db, e);
        expect(V.items(db)[0].deleted).toBe(false);
        V.trash(db, e);
        V.trash(db, e);
        expect(V.items(db)).toEqual([]);
        expect(db.deletedObjects.map((d) => d.uuid?.id)).toContain(e.uuid.id);
    });

    it('opens with a key file', async () => {
        const key = V.buf(await K.Credentials.createRandomKeyFile(2));
        const db = make();
        db.credentials = V.credentials('p', key);
        await db.credentials.ready;
        const data = await V.serialize(db);
        await V.load(data.slice(0), V.credentials('p', key));
        await expect(V.load(data.slice(0), V.credentials('p'))).rejects.toMatchObject({ code: 'wrong-key' });
    });

    it('searches without accents', () => {
        expect(V.fold('Ngân hàng Đông Á')).toBe('ngan hang dong a');
    });
});

describe('passwords', () => {
    it('contain every chosen kind and only allowed characters', () => {
        for (let i = 0; i < 200; i++) {
            const p = V.generate({ length: 8, digits: true, symbols: true });
            expect(p).toHaveLength(8);
            expect(p).toMatch(/\d/);
            expect(p).toMatch(/[^A-Za-z\d]/);
            expect(p).not.toMatch(/[IlO01]/);
        }
        expect(V.generate({ length: 40, digits: false, symbols: false })).toMatch(/^[A-Za-z]{40}$/);
    });

    it('are never shorter than the number of chosen kinds', () => {
        const p = V.generate({ length: 2, upper: true, lower: true, digits: true, symbols: true, brackets: true });
        expect(p).toHaveLength(5);
    });

    it('use only the chosen kinds', () => {
        for (let i = 0; i < 100; i++) {
            const p = V.generate({ length: 12, upper: false, lower: true, digits: true, symbols: false, brackets: true });
            expect(p).toMatch(/^[a-z2-9()[\]{}<>]{12}$/);
            expect(p).toMatch(/[a-z]/);
            expect(p).toMatch(/\d/);
            expect(p).toMatch(/[()[\]{}<>]/);
        }
        expect(V.generate({ length: 30, upper: false, lower: false, digits: true, symbols: false })).toMatch(/^[2-9]{30}$/);
        const alike = V.generate({ length: 4000, upper: true, lower: true, digits: true, symbols: false, similar: true });
        for (const c of 'IOl01') expect(alike).toContain(c);
    });

    it('are drawn evenly', () => {
        const n: Record<string, number> = {};
        const all = V.generate({ length: 98000, digits: false, symbols: false });
        for (const c of all) n[c] = (n[c] ?? 0) + 1;
        expect(Object.keys(n)).toHaveLength(49);
        // 2000 expected each; 6 standard deviations is about 270.
        Object.values(n).forEach((x) => expect(Math.abs(x - 2000)).toBeLessThan(270));
    });

    it('are rated', () => {
        expect(V.strength('summer2019').level).toBe('weak');
        expect(V.strength('aaaaaaaaaaaaaaaaaaaaaaaa').level).toBe('weak');
        expect(V.strength('1234567890123456').level).toBe('weak');
        expect(V.strength('Password123!').level).toBe('weak');
        expect(V.strength('Matkhau@2024').level).toBe('weak');
        expect(V.strength('tien15081990').level).toBe('weak');
        expect(V.strength('ca-phe-mua-den-tao-xe').level).toBe('strong');
        expect(V.strength(V.generate({ length: 20, digits: true, symbols: true })).level).toBe('strong');
    });
});

describe('one-time codes', () => {
    it('match RFC 6238', async () => {
        const of = (s: string) => V.buf(new TextEncoder().encode(s));
        const o = { period: 30, digits: 8 };
        expect(await code({ ...o, secret: of('12345678901234567890'), hash: 'SHA-1' }, 59000)).toBe('94287082');
        expect(await code({ ...o, secret: of('12345678901234567890123456789012'), hash: 'SHA-256' }, 59000)).toBe('46119246');
        expect(await code({ ...o, secret: of('1234567890'.repeat(6) + '1234'), hash: 'SHA-512' }, 1111111109000)).toBe('25091201');
    });

    it('read every field format', () => {
        expect(new TextDecoder().decode(base32('GEZD GNBV GY3T QOJQ')!)).toBe('1234567890');
        expect(parse('otpauth://totp/A:b%40c?secret=GEZDGNBVGY3TQOJQ&period=60&digits=8&algorithm=SHA256')).toMatchObject({
            period: 60, digits: 8, hash: 'SHA-256'
        });
        expect(parse('not a secret!')).toBeNull();
        expect(parse('otpauth://hotp/a?secret=GEZDGNBV&counter=1')).toBeNull();
        const e = V.add(make(), undefined, { Title: 'x' });
        e.fields.set('TOTP Seed', 'GEZDGNBV');
        e.fields.set('TOTP Settings', '60;7');
        expect(ofEntry(e)).toMatchObject({ period: 60, digits: 7 });
    });
});

describe('session', () => {
    it('merges changes from two devices', async () => {
        const db = make();
        past(V.add(db, undefined, { Title: 'shared', Password: 'old' }), 100);
        const f = await start(db);
        const a = await Session.open(f, 'v', cred());
        const b = await Session.open(f, 'v', cred());
        V.add(a.db, undefined, { Title: 'from a' });
        await a.save();
        V.add(b.db, undefined, { Title: 'from b' });
        V.update(b.db, V.items(b.db).find((i) => i.title === 'shared')!.entry, { Password: 'new' });
        await b.save();
        expect(b.status).toBe('saved');
        await a.refresh();
        for (const s of [a, b]) expect(titles(s.db)).toEqual(['from a', 'from b', 'shared']);
        expect(V.field(V.items(a.db)[2].entry, 'Password')).toBe('new');
    });

    it('carries deletions across devices', async () => {
        const db = make();
        past(V.add(db, undefined, { Title: 'gone' }), 100);
        const f = await start(db);
        const a = await Session.open(f, 'v', cred());
        const b = await Session.open(f, 'v', cred());
        V.trash(a.db, V.items(a.db)[0].entry);
        await a.save();
        V.add(b.db, undefined, { Title: 'kept' });
        await b.save();
        expect(titles(b.db)).toEqual(['kept']);
    });

    it('keeps offline changes and merges them later, even after a restart', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        f.online = false;
        V.add(a.db, undefined, { Title: 'offline' });
        await a.save();
        expect(a.status).toBe('offline');
        expect(f.stashed).not.toBeNull();

        const offline = await Session.open(f, 'v', cred());
        expect(titles(offline.db)).toEqual(['offline']);

        f.online = true;
        const other = await Session.open(new Fake(f.data), 'v', cred());
        V.add(other.db, undefined, { Title: 'other' });
        f.data = V.toB64(await V.serialize(other.db));
        f.n++;
        await offline.refresh();
        expect(offline.status).toBe('saved');
        expect(f.stashed).toBeNull();
        expect(titles(await V.load(V.fromB64(f.data), cred()))).toEqual(['offline', 'other']);
    });

    it('keeps a change when the app is ended in the middle of an upload', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const { write } = f;
        const uploading = new Promise<void>((started) => {
            f.write = () => (started(), new Promise(() => {}));
        });
        V.add(a.db, undefined, { Title: 'just typed' });
        a.save();
        await uploading;
        f.write = write;
        const b = await Session.open(f, 'v', cred());
        expect(titles(b.db)).toEqual(['just typed']);
        expect(b.status).toBe('saved');
        expect(f.stashed).toBeNull();
    });

    it('does not overwrite a vault whose password changed elsewhere', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const other = make();
        other.credentials = cred('khác');
        f.data = V.toB64(await V.serialize(other));
        f.n++;
        const before = f.data;
        V.add(a.db, undefined, { Title: 'x' });
        await a.save();
        expect(a).toMatchObject({ status: 'failed', error: 'key-changed' });
        expect(f.data).toBe(before);
        expect(f.stashed).not.toBeNull();
        await expect(Session.open(f, 'v', cred('khác'))).rejects.toMatchObject({ code: 'stash-unreadable' });
    });

    it('keeps the history of offline edits after a restart', async () => {
        const db = make();
        past(V.add(db, undefined, { Title: 'a', Password: 'one' }), 100);
        const f = await start(db);
        const a = await Session.open(f, 'v', cred());
        f.online = false;
        V.update(a.db, V.items(a.db)[0].entry, { Password: 'two' });
        await a.save();
        f.online = true;
        const b = await Session.open(f, 'v', cred());
        expect(b.status).toBe('saved');
        const e = V.items(await V.load(V.fromB64(f.data), cred()))[0].entry;
        expect(V.field(e, 'Password')).toBe('two');
        expect(e.history.map((h) => V.field(h, 'Password'))).toEqual(['one']);
    });

    it('changes the password together with changes from another device', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const b = await Session.open(f, 'v', cred());
        V.add(b.db, undefined, { Title: 'from b' });
        await b.save();
        await a.changePassword('mới');
        expect(titles(await V.load(V.fromB64(f.data), cred('mới')))).toEqual(['from b']);
        await expect(Session.open(f, 'v', cred())).rejects.toMatchObject({ code: 'wrong-key' });
    });

    it('adds and removes a key file, keeping the password', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const file = await V.newKeyFile();
        expect(new TextDecoder().decode(file)).toContain('<Version>2.0</Version>');
        await a.setKeyFile(file);
        expect(a.hasKeyFile).toBe(true);
        await expect(Session.open(f, 'v', cred())).rejects.toMatchObject({ code: 'wrong-key' });
        await expect(Session.open(f, 'v', V.credentials('', V.buf(file)))).rejects.toMatchObject({ code: 'wrong-key' });
        const b = await Session.open(f, 'v', V.credentials('mật khẩu chính', V.buf(file)));
        await b.setKeyFile(null);
        expect(b.hasKeyFile).toBe(false);
        await Session.open(f, 'v', cred());
    });

    it('will not remove the key file of a vault without a password', async () => {
        const file = await V.newKeyFile();
        await expect(V.withKeyFile(V.credentials('', V.buf(file)), null)).rejects.toMatchObject({ code: 'no-password' });
    });

    it('keeps the old password when a change cannot reach the vault', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        f.online = false;
        await expect(a.changePassword('mới')).rejects.toBe('offline');
        V.add(a.db, undefined, { Title: 'x' });
        await a.save();
        f.online = true;
        await a.refresh();
        expect(a.status).toBe('saved');
        expect(titles(await V.load(V.fromB64(f.data), cred()))).toEqual(['x']);
    });

    it('asks for a new sign-in instead of calling it offline', async () => {
        const f = await start();
        f.read = async () => ({ data: f.data, rev: '1', offline: 'auth', stash: null });
        expect(await Session.open(f, 'v', cred())).toMatchObject({ status: 'failed', error: 'auth' });
    });

    it('saves edits made while another save runs', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        V.add(a.db, undefined, { Title: '1' });
        const first = a.save();
        V.add(a.db, undefined, { Title: '2' });
        await Promise.all([first, a.save()]);
        expect(titles(await V.load(V.fromB64(f.data), cred()))).toEqual(['1', '2']);
    });

    it('knows when it was last in sync', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const at = (a.synced = new Date(0));
        f.online = false;
        await a.refresh();
        await expect(a.changePassword('mới')).rejects.toBe('offline');
        V.add(a.db, undefined, { Title: 'x' });
        await a.save();
        expect(a.synced).toBe(at);
        expect((await Session.open(f, 'v', cred())).synced).toBeNull();
        f.online = true;
        await a.refresh();
        expect(a.synced!.getTime()).toBeGreaterThan(0);
        a.synced = at;
        await a.refresh();
        expect(a.synced).not.toBe(at);
    });

    it('never looks finished while an edit is still waiting', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        // What the app would leave behind if it closed at the first moment it is allowed to.
        let closed: string | null = null;
        a.onChange = () => {
            if (a.status !== 'saving') closed ??= f.data;
        };
        V.add(a.db, undefined, { Title: '1' });
        const first = a.save();
        const write = f.write.bind(f);
        f.write = async (...args) => {
            f.write = write;
            V.add(a.db, undefined, { Title: '2' });
            second = a.save();
            return write(...args);
        };
        let second: Promise<void> | undefined;
        await first;
        await second;
        expect(titles(await V.load(V.fromB64(closed!), cred()))).toEqual(['1', '2']);
    });

    it('shows an edit as unsaved while a slow check holds up the queue', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        let answer = (_: string) => {};
        f.rev = () => new Promise((r) => (answer = r));
        a.refresh();
        await Promise.resolve();
        V.add(a.db, undefined, { Title: '1' });
        const saved = a.save();
        expect(a.status).toBe('saving');
        answer('1');
        await saved;
        expect(a.status).toBe('saved');
    });

    it('keeps trying when changes could not be kept anywhere', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const stash = f.stash;
        f.online = false;
        f.stash = async () => {
            throw 'disk full';
        };
        V.add(a.db, undefined, { Title: '1' });
        await a.save();
        expect(a).toMatchObject({ status: 'failed', error: 'not-kept' });
        f.stash = stash;
        await a.refresh();
        expect(a.status).toBe('offline');
        expect(f.stashed).not.toBeNull();
    });

    it('raises weak key derivation together with the password', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        await a.changePassword('mới');
        const p = (await V.load(V.fromB64(f.data), cred('mới'))).header.kdfParameters!;
        expect([p.get('M')!.valueOf(), p.get('I')!.valueOf()]).toEqual([64 * 1024 * 1024, 10]);
    });

    it('leaves the key derivation alone if the password could not be changed', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        f.online = false;
        await expect(a.changePassword('mới')).rejects.toBe('offline');
        expect(a.status).toBe('saved');
        expect(a.db.header.kdfParameters!.get('M')!.valueOf()).toBe(1024 * 1024);
    });

    it('notices a password change that worked although the answer was lost', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const write = f.write.bind(f);
        f.write = async (...args) => {
            await write(...args);
            f.write = write;
            throw 'offline';
        };
        await a.changePassword('mới');
        V.add(a.db, undefined, { Title: 'x' });
        await a.save();
        expect(a.status).toBe('saved');
        expect(titles(await V.load(V.fromB64(f.data), cred('mới')))).toEqual(['x']);
    });
});

describe('merge', () => {
    const copy = async (db: V.Db) => V.load(await V.serialize(db), cred());
    /** Two devices with the same vault: a group with one old login. */
    async function two() {
        const db = make();
        const group = db.createGroup(db.getDefaultGroup(), 'G').uuid.id;
        past(V.add(db, group, { Title: 'old', Password: 'one' }), 1000);
        return { a: await copy(db), b: await copy(db), group };
    }
    const old = (db: V.Db) => V.items(db).find((i) => i.title === 'old')!.entry;

    it('keeps a new login whose group was deleted elsewhere', async () => {
        const { a, b, group } = await two();
        const e = V.add(a, group, { Title: 'new', Password: 'p' });
        e.binaries.set('f.txt', await a.createBinary(V.buf(new TextEncoder().encode('attached'))));
        b.move(b.getGroup(group)!, null);
        expect(V.merge(a, await copy(b))).toBe(true);
        const again = await copy(a);
        expect(titles(again)).toEqual(['new']);
        const file = V.items(again)[0].entry.binaries.get('f.txt') as { value: ArrayBuffer };
        expect(new TextDecoder().decode(file.value)).toBe('attached');
    });

    it('keeps a login edited after it was deleted elsewhere, from either side', async () => {
        for (const ours of [true, false]) {
            const { a, b } = await two();
            b.move(old(b), null);
            b.deletedObjects.forEach((d) => (d.deletionTime = new Date(Date.now() - 500_000)));
            V.update(a, old(a), { Password: 'two' });
            const [into, from] = ours ? [a, b] : [b, a];
            V.merge(into, await copy(from));
            const e = old(await copy(into));
            expect(V.field(e, 'Password')).toBe('two');
            expect(e.history.map((h) => V.field(h, 'Password'))).toEqual(['one']);
            // Merging the side that deleted it once more changes nothing.
            V.merge(into, await copy(b));
            expect(titles(into)).toEqual(['old']);
        }
    });

    it('still carries deletions', async () => {
        const { a, b, group } = await two();
        b.move(b.getGroup(group)!, null);
        expect(V.merge(a, await copy(b))).toBe(false);
        expect(titles(a)).toEqual([]);
        expect(V.groups(a).map((g) => g.name)).not.toContain('G');
    });

    it('does not undo a newer format or stronger key derivation', async () => {
        const { a, b } = await two();
        a.setVersion(3);
        b.header.kdfParameters!.set('M', K.VarDictionary.ValueType.UInt64, K.Int64.from(2 * 1024 * 1024));
        V.merge(a, await copy(b));
        const again = await copy(a);
        expect(again.versionMajor).toBe(4);
        expect(again.header.kdfParameters!.get('M')!.valueOf()).toBe(2 * 1024 * 1024);
        expect(titles(again)).toEqual(['old']);
    });

    it('survives a damaged date', async () => {
        const { a, b } = await two();
        old(b).times.locationChanged = new Date(NaN);
        V.merge(a, b);
        expect(titles(a)).toEqual(['old']);
    });

    it('keeps what other apps store with logins and groups', async () => {
        const { a, b, group } = await two();
        const data = () => new Map([['plugin', { value: 'x' }]]);
        V.update(b, old(b), { Password: 'two' });
        b.header.versionMinor = 1;
        old(b).customData = data();
        old(b).qualityCheck = false;
        const g = b.createGroup(b.getGroup(group)!, 'H');
        g.customData = data();
        g.tags = ['t'];
        V.merge(a, await copy(b));
        const again = await copy(a);
        expect(old(again).customData?.get('plugin')?.value).toBe('x');
        expect(old(again).qualityCheck).toBe(false);
        const h = again.getGroup(g.uuid)!;
        expect([h.customData?.get('plugin')?.value, h.tags]).toEqual(['x', ['t']]);
    });
});

describe('hostile files', () => {
    it('cannot demand endless key derivation', async () => {
        const db = make();
        db.setKdf(K.Consts.KdfId.Aes);
        db.header.kdfParameters!.set('R', K.VarDictionary.ValueType.UInt64, K.Int64.from(6e8));
        const header = new K.BinaryStream();
        db.header.generateSalts();
        db.header.write(header);
        await expect(V.load(header.getWrittenBytes(), cred())).rejects.toMatchObject({ code: 'kdf-too-large' });
    });

    it('are read in a time that grows evenly', () => {
        const start = performance.now();
        K.XmlUtils.parse(`<a>${'>'.repeat(200_000)}\t</a>`);
        expect(performance.now() - start).toBeLessThan(2000);
    });
});

describe('extra fields and attachments', () => {
    it('are added, changed and removed, with the old version kept', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'bank' }, { extras: [{ name: ' PIN ', value: '4321', secret: true }, { name: 'Question', value: 'cat', secret: false }] });
        const pdf = await V.newAttachment(db, new TextEncoder().encode('%PDF'));
        expect(V.update(db, e, {}, false, { files: new Map([['scan.pdf', pdf]]) })).toBe(true);
        expect(V.update(db, e, {}, false, { extras: V.extras(e), files: new Map(e.binaries) })).toBe(false);
        let r = V.items(await V.load(await V.serialize(db), cred()))[0].entry;
        expect(V.extras(r)).toEqual([{ name: 'PIN', value: '4321', secret: true }, { name: 'Question', value: 'cat', secret: false }]);
        expect(new TextDecoder().decode(V.attachmentData(r.binaries.get('scan.pdf')!))).toBe('%PDF');
        expect(V.attachmentSize(r.binaries.get('scan.pdf')!)).toBe(4);
        V.update(db, e, {}, false, { extras: [{ name: 'PIN', value: '9999', secret: true }], files: new Map() });
        r = V.items(await V.load(await V.serialize(db), cred()))[0].entry;
        expect(V.extras(r)).toEqual([{ name: 'PIN', value: '9999', secret: true }]);
        expect(r.binaries.size).toBe(0);
        // Both versions were saved within the same millisecond, so their order is not checked.
        expect(r.history.some((h) => V.extras(h).length === 2 && h.binaries.size === 1)).toBe(true);
    });

    it('need names of their own', () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a' });
        for (const extras of [[{ name: '', value: 'x', secret: false }], [{ name: 'Password', value: 'x', secret: false }], [{ name: 'A', value: '1', secret: false }, { name: 'A ', value: '2', secret: false }]]) {
            expect(() => V.update(db, e, {}, false, { extras })).toThrow('field-name');
        }
    });

    it('survive a save or merge that ran while the form was open, and leave nothing behind when removed', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a' });
        const kept = await V.newAttachment(db, new TextEncoder().encode('kept'));
        const dropped = await V.newAttachment(db, new TextEncoder().encode('dropped'));
        // A save in the meantime clears both from the store, as neither is used yet.
        await V.serialize(db);
        V.update(db, e, {}, false, { files: new Map([['kept.txt', kept]]) });
        const r = await V.load(await V.serialize(db), cred());
        const x = V.items(r)[0].entry;
        expect(new TextDecoder().decode(V.attachmentData(x.binaries.get('kept.txt')!))).toBe('kept');
        expect(r.binaries.getAll()).toHaveLength(1);
        expect(dropped).toBeTruthy();
    });

    it('keep an attachment added on another device', async () => {
        const f = await start();
        const a = await Session.open(f, 'v', cred());
        const b = await Session.open(f, 'v', cred());
        V.add(b.db, undefined, { Title: 'from b' }, { files: new Map([['note.txt', await V.newAttachment(b.db, new TextEncoder().encode('hello'))]]) });
        await b.save();
        V.add(a.db, undefined, { Title: 'from a' });
        await a.save();
        const r = V.items(await V.load(V.fromB64(f.data), cred())).find((i) => i.title === 'from b')!.entry;
        expect(new TextDecoder().decode(V.attachmentData(r.binaries.get('note.txt')!))).toBe('hello');
    });
});

describe('crypto wallets', () => {
    const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const w = (keys: V.WalletKey[]): V.Wallet => ({ app: ' Ledger ', phrase: `  ${phrase.replace(/ /g, '  ')} `, passphrase: 'p25', keys });
    const btc = { coin: 'BTC', label: 'SegWit', address: 'bc1qxy2', key: 'Kx-secret' };
    const sui = { coin: 'SUI', label: '', address: '0x02a2', key: '' };

    it('keep their phrase, passphrase and keys in KeePass fields', async () => {
        const db = make();
        V.add(db, undefined, { Title: 'Cold' }, { wallet: w([btc, sui, { coin: 'ETH', label: ' ', address: '', key: '' }]), extras: [{ name: 'PIN', value: '1', secret: true }] });
        const r = V.items(await V.load(await V.serialize(db), cred()))[0];
        expect(r.wallet).toBe(true);
        expect(V.wallet(r.entry)).toEqual({ app: 'Ledger', phrase, passphrase: 'p25', keys: [btc, sui] });
        expect(r.entry.fields.get('Recovery phrase')).toBeInstanceOf(K.ProtectedValue);
        expect(r.entry.fields.get('Key 1 private key')).toBeInstanceOf(K.ProtectedValue);
        expect(r.entry.fields.get('Key 2 address')).toBe('0x02a2');
        // The wallet's own fields are not extra fields, and its coins stand in for the user name.
        expect(V.extras(r.entry)).toEqual([{ name: 'PIN', value: '1', secret: true }]);
        expect(r.user).toBe('BTC · SUI');
        expect(r.search).toContain('bc1qxy2');
        expect(r.search).toContain('bitcoin');
        expect(r.search).not.toContain('abandon');
        expect(r.search).not.toContain('kx-secret');
        expect(V.ownCoins(db)).toEqual(['SUI']);
    });

    it('change keys with the old version kept, and leave extra fields alone', () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'Cold' }, { wallet: w([btc, sui]) });
        expect(V.update(db, e, {}, false, { wallet: V.wallet(e) })).toBe(false);
        expect(V.update(db, e, {}, false, { wallet: { ...V.wallet(e), keys: [sui] } })).toBe(true);
        expect(V.wallet(e).keys).toEqual([sui]);
        expect(e.fields.has('Key 2 coin')).toBe(false);
        expect(V.wallet(e.history[0]).keys).toHaveLength(2);
        V.update(db, e, {}, false, { extras: [{ name: 'Note', value: 'x', secret: false }] });
        expect(V.wallet(e).keys).toEqual([sui]);
        expect(() => V.update(db, e, {}, false, { extras: [{ name: 'Key 1 coin', value: 'x', secret: false }] })).toThrow('field-name');
    });

    it('are told apart from logins that have a field of the same name', () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'Mail', UserName: 'me', Password: 'pw' }, { extras: [{ name: 'Recovery phrase', value: 'x y', secret: true }] });
        expect(V.isWallet(e)).toBe(false);
        expect(V.extras(e).map((x) => x.name)).toEqual(['Recovery phrase']);
    });
});

describe('recovery phrases', () => {
    it('are checked against the BIP39 list', () => {
        expect(checkPhrase('  ')).toBeNull();
        expect(checkPhrase('Abandon '.repeat(11) + ' about')).toEqual({ kind: 'ok', count: 12, bad: [] });
        expect(checkPhrase('abandon '.repeat(12))).toMatchObject({ kind: 'checksum', count: 12 });
        expect(checkPhrase('abandon '.repeat(13))).toMatchObject({ kind: 'count', count: 13 });
        expect(checkPhrase('abandon abandonn zoo bitcoinx')).toEqual({ kind: 'words', count: 4, bad: [2, 4] });
    });
});

describe('the list', () => {
    it('finds notes and shown extra fields, but not hidden ones', () => {
        const db = make();
        V.add(db, undefined, { Title: 'bank', Notes: 'Account 123-456' }, { extras: [{ name: 'Branch', value: 'Hà Nội', secret: false }, { name: 'PIN', value: '9876', secret: true }] });
        const [i] = V.items(db);
        expect(i.search).toContain('123-456');
        expect(i.search).toContain('ha noi');
        expect(i.search).not.toContain('9876');
    });

    it('marks reused and expired passwords, ignoring the bin', () => {
        const db = make();
        V.add(db, undefined, { Title: 'a', Password: 'same-pass-Word-9!' });
        V.add(db, undefined, { Title: 'b', Password: 'same-pass-Word-9!' });
        const c = V.add(db, undefined, { Title: 'c', Password: 'other-pass-Word-9!' }, { expires: new Date(Date.now() - 1000) });
        V.add(db, undefined, { Title: 'd', Password: 'other-pass-Word-9!' });
        db.meta.recycleBinEnabled = true;
        V.trash(db, V.items(db).find((i) => i.title === 'd')!.entry);
        const by = (title: string) => V.items(db).find((i) => i.title === title)!;
        expect([by('a').reused, by('b').reused, by('c').reused]).toEqual([true, true, false]);
        expect(by('c').expired && V.atRisk(by('c'))).toBe(true);
        V.update(db, c, {}, false, { expires: null });
        expect(by('c').expired).toBe(false);
    });

    it('keeps tags and colour, and duplicates a login without its history', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'mail', Password: 'one' }, { tags: [' work ', 'work', '', 'home'], color: V.COLORS[1] });
        V.update(db, e, { Password: 'two' });
        expect(V.update(db, e, {}, false, { tags: ['work', 'home'], color: V.COLORS[1] })).toBe(false);
        const copy = V.duplicate(db, e, 'mail (copy)');
        expect(copy.uuid.id).not.toBe(e.uuid.id);
        const r = V.items(await V.load(await V.serialize(db), cred()));
        const [a, b] = ['mail', 'mail (copy)'].map((x) => r.find((i) => i.title === x)!);
        expect([a.tags, a.color]).toEqual([['work', 'home'], V.COLORS[1]]);
        expect([b.tags, b.color, V.field(b.entry, 'Password'), b.entry.history.length]).toEqual([['work', 'home'], V.COLORS[1], 'two', 0]);
        expect(a.entry.history.length).toBe(1);
    });
});

describe('CSV import', () => {
    it('reads quoted fields with commas, quotes and line breaks', () => {
        expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi""\nthere"\n\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"\nthere']]);
    });

    it('understands Chrome, Firefox and Bitwarden exports', () => {
        const chrome = importRows(parseCsv('name,url,username,password,note\nMail,https://mail.example,me,p@ss, keep spaces \n'));
        expect(chrome[0].values).toEqual({ Title: 'Mail', URL: 'https://mail.example', UserName: 'me', Password: 'p@ss', Notes: ' keep spaces ' });
        const firefox = importRows(parseCsv('"url","username","password","httpRealm","formActionOrigin","guid","timeCreated"\n"https://www.shop.example","a","b","","","{1}","123"\n'));
        expect(firefox[0]).toEqual({ values: { Title: 'shop.example', URL: 'https://www.shop.example', UserName: 'a', Password: 'b' }, group: '', extras: [] });
        const bw = importRows(parseCsv('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,1,login,VPN,,,0,vpn.example,u,pw,JBSWY3DPEHPK3PXP\n'));
        expect(bw[0].group).toBe('Work');
        expect(bw[0].values.otp).toBe('JBSWY3DPEHPK3PXP');
        expect(() => importRows(parseCsv('a,b\n1,2'))).toThrow('csv-unknown');
    });

    it('adds the logins under a new group', () => {
        const db = make();
        const rows = importRows(parseCsv('title,username,password,group,PIN,Branch\nA,u1,p1,,1234,Hanoi\nB,u2,p2,Bank,,\n'));
        expect(V.importLogins(db, 'Imported', rows)).toBe(2);
        const list = V.items(db);
        expect(list.map((i) => [i.title, i.groupName])).toEqual([['A', 'Imported'], ['B', 'Bank']]);
        // A column whose name sounds secret stays hidden and out of search.
        expect(V.extras(list[0].entry)).toEqual([{ name: 'PIN', value: '1234', secret: true }, { name: 'Branch', value: 'Hanoi', secret: false }]);
        expect(list[0].search).not.toContain('1234');
    });
});

describe('passphrases', () => {
    it('join random words from the list', () => {
        const list = ['alpha', 'bravo', 'charlie'];
        const p = V.passphrase(5, list);
        expect(p.split('-')).toHaveLength(5);
        expect(p.split('-').every((w) => list.includes(w))).toBe(true);
        expect(V.strength(V.passphrase(5, ['abacus', 'cobalt', 'dwindle', 'gizmo', 'lantern', 'sprout'])).level).toBe('strong');
    });
});

describe('the bin', () => {
    it('is made when it is first needed', () => {
        const db = make();
        db.move(db.getGroup(db.meta.recycleBinUuid!)!, null);
        db.meta.recycleBinUuid = undefined;
        V.trash(db, V.add(db, undefined, { Title: 'a' }));
        expect(V.items(db).map((i) => [i.title, i.deleted])).toEqual([['a', true]]);
    });

    it('keeps a login that another device put there while the question was open', () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a' });
        V.trash(db, e, false);
        V.trash(db, e, false);
        expect(V.items(db).map((i) => [i.title, i.deleted])).toEqual([['a', true]]);
        V.trash(db, e, true);
        expect(V.items(db)).toEqual([]);
    });

    it('is skipped when the vault has it turned off, and that is known beforehand', () => {
        const db = make();
        db.meta.recycleBinEnabled = false;
        V.add(db, undefined, { Title: 'a' });
        const [item] = V.items(db);
        expect(V.isFinal(db, item)).toBe(true);
        V.trash(db, item.entry);
        expect(V.items(db)).toEqual([]);
    });
});

describe('groups', () => {
    it('are made, nested, renamed and kept', async () => {
        const db = make();
        const work = V.addGroup(db, 'Work');
        const inner = V.addGroup(db, 'Servers', work);
        V.renameGroup(db, work, 'Office');
        V.add(db, inner, { Title: 'a' });
        const again = await V.load(await V.serialize(db), cred());
        expect(V.groups(again).map((g) => [g.name, g.depth])).toEqual([['Office', 0], ['Servers', 1]]);
        expect(V.items(again)[0].groupName).toBe('Servers');
    });

    it('go to the bin with their logins, which can be restored', () => {
        const db = make();
        const g = V.addGroup(db, 'G');
        const e = V.add(db, g, { Title: 'a' });
        V.trash(db, V.add(db, g, { Title: 'b' }));
        V.trashGroup(db, g);
        expect(V.groups(db)).toEqual([]);
        expect(V.items(db).map((i) => i.deleted)).toEqual([true, true]);
        for (const i of V.items(db)) V.restore(db, i.entry);
        expect(titles(db)).toEqual(['a', 'b']);
        expect(e.parentGroup).toBe(db.getDefaultGroup());
        expect(() => V.renameGroup(db, g, 'x')).toThrow('group-gone');
    });

    it('leave nothing behind when empty', () => {
        const db = make();
        const g = V.addGroup(db, 'G');
        V.trashGroup(db, g);
        expect(db.getGroup(g)).toBeUndefined();
    });
});

describe('earlier versions', () => {
    it('can be compared and brought back, and that can be undone', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a', Password: 'one', Notes: 'n' });
        past(e, 300);
        V.update(db, e, { Password: 'two' });
        e.times.lastModTime = new Date(Date.now() - 100_000);
        V.update(db, e, { Password: 'three', Notes: '' });
        const [two, one] = V.versions(e);
        expect(V.differences(two, e)).toEqual(['Password', 'Notes']);
        expect(V.differences(one, two)).toEqual(['Password']);
        V.revert(e, one);
        const again = V.items(await V.load(await V.serialize(db), cred()))[0].entry;
        expect([V.field(again, 'Password'), V.field(again, 'Notes')]).toEqual(['one', 'n']);
        expect(V.versions(again).map((h) => V.field(h, 'Password'))).toEqual(['three', 'two', 'one']);
    });

    it('are limited to the ten newest', async () => {
        const db = make();
        const e = V.add(db, undefined, { Title: 'a' });
        for (let i = 0; i < 15; i++) {
            e.times.lastModTime = new Date(Date.now() - (20 - i) * 60_000);
            V.update(db, e, { Password: `p${i}` });
        }
        const again = V.items(await V.load(await V.serialize(db), cred()))[0].entry;
        expect(V.versions(again).map((h) => V.field(h, 'Password'))).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4].map((i) => `p${i}`));
    });
});

// An open vault, and the rules for saving and merging it.
import type { KdbxCredentials } from 'kdbxweb';
import { fromB64, load, merge, serialize, strengthen, toB64, VaultError, withKeyFile, withPassword, type Db } from './vault';

export interface ReadResult {
    data: string;
    rev: string;
    /** Why this is only the cached copy, or null if it is current. */
    offline: string | null;
    stash: string | null;
}

export interface Backend {
    read(id: string): Promise<ReadResult>;
    rev(id: string): Promise<string>;
    /** Rejects with "conflict" if the vault is no longer at `rev`. Clears the stash on success. */
    write(id: string, data: string, rev: string): Promise<string>;
    stash(id: string, data: string): Promise<void>;
}

/**
 * saved: the vault holds everything. offline: changes wait in the stash for a connection.
 * failed: changes are in the stash, and the user should know why they were not saved.
 */
export type Status = 'saved' | 'saving' | 'offline' | 'failed';

export const codeOf = (e: unknown): string =>
    e instanceof VaultError ? e.code : typeof e === 'string' ? e : e instanceof Error ? e.message : String(e);

const MAX_MERGES = 3;

export class Session {
    status: Status = 'saved';
    error = '';
    /** When this copy and the vault were last known to be the same. */
    synced: Date | null = null;
    onChange = () => {};
    private queue: Promise<unknown> = Promise.resolve();
    /** Saves that are queued but have not started. */
    private waiting = 0;

    private constructor(
        readonly id: string,
        private backend: Backend,
        public db: Db,
        private rev: string
    ) {}

    static async open(backend: Backend, id: string, cred: KdbxCredentials): Promise<Session> {
        const r = await backend.read(id);
        const s = new Session(id, backend, await load(fromB64(r.data), cred), r.rev);
        if (r.offline) s.fail(r.offline);
        else s.synced = new Date();
        if (r.stash) {
            try {
                merge(s.db, await load(fromB64(r.stash), cred));
            } catch {
                // Saving now would discard the waiting changes, so the user decides first.
                throw new VaultError('stash-unreadable');
            }
            await s.save();
        }
        return s;
    }

    private set(status: Status, error = '') {
        // Closing the app relies on this: nothing counts as finished while another save is queued.
        this.status = this.waiting ? 'saving' : status;
        this.error = error;
        if (status === 'saved') this.synced = new Date();
        this.onChange();
    }

    private fail(e: unknown) {
        this.set(codeOf(e) === 'offline' ? 'offline' : 'failed', codeOf(e));
    }

    private run<T>(f: () => Promise<T>): Promise<T> {
        const p = this.queue.then(f);
        this.queue = p.catch(() => {});
        return p;
    }

    /** Resolves once queued saves are done. */
    idle(): Promise<unknown> {
        return this.queue;
    }

    /** Never rejects: if the vault cannot be written, the changes go to the stash and `status` says so. */
    save(): Promise<void> {
        this.waiting++;
        // At once, as the queue may be held up by a slow connection.
        this.set('saving');
        return this.run(() => {
            this.waiting--;
            return this.doSave();
        });
    }

    private async doSave() {
        this.set('saving');
        let data: ArrayBuffer | undefined;
        try {
            for (let i = 0; ; i++) {
                data = await serialize(this.db);
                // Kept first: Android ends the app at once when it is swiped away, even in the middle of an upload.
                await this.backend.stash(this.id, toB64(data)).catch(() => {});
                try {
                    this.rev = await this.backend.write(this.id, toB64(data), this.rev);
                    break;
                } catch (e) {
                    if (codeOf(e) !== 'conflict' || i >= MAX_MERGES) throw e;
                    await this.mergeRemote();
                }
            }
            // Edits made during this save are followed by another save, which still needs the state.
            if (!this.waiting) this.db.removeLocalEditState();
            this.set('saved');
        } catch (e) {
            try {
                data = await serialize(this.db);
                await this.backend.stash(this.id, toB64(data));
                this.fail(e);
            } catch {
                this.set('failed', 'not-kept');
            }
        }
    }

    /** Returns true if the result has logins the vault lacks, so that it must be saved. */
    private async mergeRemote(): Promise<boolean> {
        const r = await this.backend.read(this.id);
        if (r.offline) throw r.offline;
        let remote: Db;
        try {
            remote = await load(fromB64(r.data), this.db.credentials);
        } catch (e) {
            throw codeOf(e) === 'wrong-key' ? 'key-changed' : e;
        }
        const revived = merge(this.db, remote);
        this.rev = r.rev;
        return revived;
    }

    /** Picks up changes made elsewhere, and retries changes that are still waiting. */
    refresh(): Promise<void> {
        return this.run(async () => {
            if (this.status === 'failed' || this.status === 'offline') {
                // Changes that are not even in the stash come first.
                if (this.error === 'not-kept') return this.doSave();
                try {
                    await this.mergeRemote();
                } catch (e) {
                    return this.fail(e);
                }
                return this.doSave();
            }
            try {
                if ((await this.backend.rev(this.id)) === this.rev) return this.set('saved');
                if (await this.mergeRemote()) return await this.doSave();
                this.set('saved');
            } catch (e) {
                this.fail(e);
            }
        });
    }

    /**
     * Rejects and keeps the old password unless the vault itself was rewritten: a stash could not be merged later.
     * Also raises weak key derivation, which a better password alone does not make up for.
     */
    changePassword(password: string): Promise<void> {
        return this.rekey((old) => withPassword(old, password));
    }

    /** Adds a key file, or removes it with null. Fails like changePassword. */
    setKeyFile(keyFile: Uint8Array | null): Promise<void> {
        return this.rekey((old) => withKeyFile(old, keyFile));
    }

    get hasKeyFile() {
        return !!this.db.credentials.keyFileHash;
    }

    private rekey(make: (old: Db['credentials']) => Promise<Db['credentials']>): Promise<void> {
        return this.run(async () => {
            const { db, status, error } = this;
            const old = db.credentials;
            const changed = db.meta.keyChanged;
            const kdf = db.header.kdfParameters;
            const fresh = await make(old);
            this.set('saving');
            for (let i = 0; ; i++) {
                let data = '';
                try {
                    db.credentials = fresh;
                    db.meta.keyChanged = new Date();
                    strengthen(db);
                    data = toB64(await serialize(db));
                    this.rev = await this.backend.write(this.id, data, this.rev);
                    return this.set('saved');
                } catch (e) {
                    // The vault may have been written although the answer got lost.
                    const now = data && (await this.backend.read(this.id).catch(() => null));
                    if (now && !now.offline && now.data === data) {
                        this.rev = now.rev;
                        return this.set('saved');
                    }
                    db.credentials = old;
                    db.meta.keyChanged = changed;
                    db.header.kdfParameters = kdf;
                    try {
                        if (codeOf(e) !== 'conflict' || i >= MAX_MERGES) throw e;
                        await this.mergeRemote();
                    } catch (e) {
                        const { synced } = this;
                        this.set(status, error);
                        this.synced = synced;
                        throw e;
                    }
                }
            }
        });
    }
}

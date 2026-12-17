import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { api, type Settings, type VaultInfo } from '../api';
import logo from '../assets/logo.svg';
import { codeOf, type Session } from '../core/session';
import * as V from '../core/vault';
import { errorText, setLanguage, t, time } from '../i18n';
import { Detail, type Draft } from './detail';
import { GroupDialog } from './group';
import { Bar, Generator, Icon, IconButton, QuickFind, Row, WindowButtons, type IconName } from './parts';
import { SettingsPage } from './settings';
import { Unlock } from './unlock';

const REFRESH_MS = 60_000;

export function App({ initial }: { initial: Settings }) {
    const [settings, setSettings] = useState(initial);
    const [open, setOpen] = useState<{ session: Session; info: VaultInfo } | null>(null);
    const [toast, setToast] = useState<{ text: string; until: number; counts: boolean } | null>(null);
    const [, tick] = useReducer((n: number) => n + 1, 0);
    const commit = useRef<(() => void) | null>(null);
    const lastUse = useRef(Date.now());
    const last = useRef<Session | null>(null);

    setLanguage(settings.language);
    document.documentElement.dataset.theme = settings.theme;

    const say = (text: string, seconds = 3, counts = false) => setToast({ text, until: Date.now() + seconds * 1000, counts });
    useEffect(() => {
        if (!toast) return;
        const timer = setInterval(() => (Date.now() >= toast.until ? setToast(null) : tick(0)), 500);
        return () => clearInterval(timer);
    }, [toast]);

    const lock = () => {
        // Keeps what was being typed; the session finishes saving by itself.
        commit.current?.();
        setOpen(null);
        // Then the open vault leaves memory, unless it holds changes that could not be kept anywhere else.
        const s = last.current;
        s?.idle().then(() => {
            if (last.current === s && s.error !== 'not-kept') last.current = null;
        });
    };
    const lockRef = useRef(lock);
    lockRef.current = lock;

    useEffect(() => {
        const used = () => {
            lastUse.current = Date.now();
        };
        const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
        events.forEach((e) => addEventListener(e, used, { passive: true }));
        const stop = api.onLock(() => lockRef.current());
        return () => {
            events.forEach((e) => removeEventListener(e, used));
            stop.then((f) => f());
        };
    }, []);

    useEffect(() => {
        if (!open || !settings.lockMinutes) return;
        // Compares clock times, so time spent asleep counts too.
        const timer = setInterval(() => Date.now() - lastUse.current > settings.lockMinutes * 60_000 && lockRef.current(), 5000);
        return () => clearInterval(timer);
    }, [open, settings.lockMinutes]);

    const copy = async (value: string, secret: boolean) => {
        try {
            const s = await api.copy(value, secret);
            s ? say('', s, true) : say(t('copied'));
        } catch (e) {
            say(errorText(codeOf(e)));
        }
    };

    return (
        <>
            <WindowButtons />
            {open ? (
                <Main
                    key={open.info.id} session={open.session} info={open.info} settings={settings} commit={commit} copy={copy} say={say} onLock={lock}
                    onSettings={(s) => {
                        setSettings(s);
                        api.saveSettings(s).catch((e) => say(errorText(codeOf(e))));
                    }}
                />
            ) : (
                <Unlock
                    settled={async () => {
                        const s = last.current;
                        await s?.idle();
                        if (s?.error !== 'not-kept') return;
                        await s.refresh();
                        if (s.error === 'not-kept') throw new V.VaultError('not-kept');
                    }}
                    onOpen={(session, info) => {
                        lastUse.current = Date.now();
                        last.current = session;
                        setOpen({ session, info });
                    }}
                />
            )}
            {toast && (
                <div class="toast" role="status">
                    {toast.counts ? t('copiedFor', Math.max(0, Math.ceil((toast.until - Date.now()) / 1000))) : toast.text}
                </div>
            )}
        </>
    );
}

interface MainProps {
    session: Session;
    info: VaultInfo;
    settings: Settings;
    commit: { current: (() => void) | null };
    copy: (value: string, secret: boolean) => void;
    say: (m: string) => void;
    onLock: () => void;
    onSettings: (s: Settings) => void;
}

const NEW = 'new';

function Main({ session, info, settings, commit, copy, say, onLock, onSettings }: MainProps) {
    const [page, setPage] = useState<'vault' | 'settings'>('vault');
    const [filter, setFilter] = useState('all');
    const [query, setQuery] = useState('');
    const [selected, select] = useState<string | null>(null);
    const [opened, setOpened] = useState(false);
    const [editing, setEditing] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [dialog, setDialog] = useState<'find' | 'generator' | 'newGroup' | 'editGroup' | null>(null);
    const [version, changed] = useReducer((n: number) => n + 1, 0);
    const search = useRef<HTMLInputElement>(null);
    const { db } = session;

    useEffect(() => {
        const report = () => api.busy(session.status === 'saving', session.error === 'not-kept');
        session.onChange = () => {
            report();
            changed(0);
        };
        const refresh = () => document.visibilityState === 'visible' && session.refresh();
        const timer = setInterval(refresh, REFRESH_MS);
        addEventListener('focus', refresh);
        return () => {
            // After locking, a running save must still clear the busy flag.
            session.onChange = report;
            clearInterval(timer);
            removeEventListener('focus', refresh);
        };
    }, [session]);

    const all = useMemo(() => V.items(db), [db, version]);
    const groups = useMemo(() => V.groups(db), [db, version]);
    const inFilter = (i: V.Item, f: string) =>
        f === 'bin' ? i.deleted : !i.deleted && (f === 'all' || (f === 'weak' ? i.weak : !!groups.find((g) => g.id === f)?.ids.has(i.groupId)));
    const words = V.fold(query).split(/\s+/).filter(Boolean);
    const shown = all.filter((i) => inFilter(i, filter) && words.every((w) => i.search.includes(w)));
    const blank = useMemo(() => (selected === NEW ? blankItem(db, filter) : null), [selected]);
    const held = useRef<V.Item | null>(null);
    // A form stays open even if its login was deleted on another device meanwhile.
    const item = blank ?? all.find((i) => i.id === selected) ?? (editing && held.current?.id === selected ? held.current : null);
    held.current = item;

    const leave = () => setEditing(false);
    const show = (id: string | null, edit = false) => {
        select(id);
        setEditing(edit);
        setOpened(id !== null);
        setPage('vault');
    };
    const add = () => {
        setDialog(null);
        show(NEW, true);
    };

    const change = (f: () => void, done?: string) => {
        try {
            f();
        } catch (e) {
            return say(errorText(codeOf(e)));
        }
        changed(0);
        session.save().then(() => done && session.status === 'saved' && say(done));
    };

    const saveDraft = ({ values, groupId }: Draft) => {
        setEditing(false);
        change(() => {
            if (selected === NEW) {
                const e = V.add(db, groupId, { ...values, Title: values.Title?.trim() || t('untitled') });
                select(e.uuid.id);
            } else {
                const e = item!.entry;
                V.update(db, e, values);
                if (!all.some((i) => i.id === e.uuid.id)) V.revive(db, e);
                if (groupId) V.moveTo(db, e, groupId);
            }
        }, t('saved'));
    };

    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            const run = { k: () => setDialog('find'), l: onLock, n: add, f: () => { setPage('vault'); search.current?.focus(); } }[e.key.toLowerCase()];
            if (run) {
                e.preventDefault();
                run();
            }
        };
        addEventListener('keydown', key);
        return () => removeEventListener('keydown', key);
    });

    const count = (id: string) => all.filter((i) => inFilter(i, id)).length;
    const go = (id: string) => {
        leave();
        setPage('vault');
        setFilter(id);
        setOpened(false);
        if (selected === NEW) select(null);
    };
    const tile = (id: string, n: IconName, color: string, short: string, label: string) => (
        <button type="button" style={{ '--t': color }} title={label} aria-label={`${label}, ${count(id)}`} aria-current={page === 'vault' && filter === id} onClick={() => go(id)}>
            <em style={{ '--c': color }}><Icon n={n} /></em><span>{count(id)}</span><b>{short}</b>
        </button>
    );
    const group = groups.find((g) => g.id === filter);
    const titles: Record<string, string> = { all: t('allItems'), weak: t('weakPasswords'), bin: t('bin') };
    const cloud = info.kind !== 'file';
    const status = {
        saved: cloud ? t('stSynced', time(session.synced)) : t('stSaved'),
        saving: t(cloud ? 'stSyncing' : 'stSaving'),
        offline: t('stOffline'),
        failed: t(cloud ? 'stFailed' : 'stNotSaved')
    }[session.status];
    const sync = async () => {
        setSyncing(true);
        await session.refresh();
        setSyncing(false);
        say(session.status === 'saved' ? t('syncedWith', info.place) : errorText(session.error));
    };

    return (
        <div class="shell">
            <nav class="side">
                <Bar />
                <div class="who">
                    <img src={logo} alt="" />
                    <div><b title={info.place}>{info.name}</b><div class={`status ${session.status}`} role="status" title={info.place}>{status}</div></div>
                    {cloud && (
                        <button type="button" class={`ib ${syncing ? 'spin' : ''}`} disabled={syncing} aria-label={t('syncNow')} title={t('syncNow')} onClick={sync}>
                            <Icon n="sync" />
                        </button>
                    )}
                </div>
                <div class="tiles">
                    {tile('all', 'key', '#0a66e8', t('all'), t('allItems'))}
                    {tile('weak', 'alert', '#d93a30', t('weak'), t('weakPasswords'))}
                    {tile('bin', 'trash', '#74747d', t('binShort'), t('bin'))}
                    <button type="button" title={t('generator')} aria-label={t('generator')} onClick={() => setDialog('generator')}>
                        <em style={{ '--c': '#1f8f43' }}><Icon n="dice" /></em><span /><b>{t('genShort')}</b>
                    </button>
                </div>
                <h3>{t('groups')}<IconButton n="plus" label={t('newGroup')} onClick={() => setDialog('newGroup')} /></h3>
                {groups.map((g) => (
                    <button type="button" key={g.id} class={g.depth ? `d${Math.min(g.depth, 3)}` : ''} aria-current={page === 'vault' && filter === g.id} onClick={() => go(g.id)}>
                        <Icon n="folder" /><b>{g.name}</b><span>{count(g.id) || ''}</span>
                    </button>
                ))}
                <div class="gap" />
                <button type="button" aria-current={page === 'settings'} onClick={() => { leave(); setPage('settings'); }}><Icon n="gear" /><b>{t('settings')}</b></button>
                <button type="button" onClick={onLock}><Icon n="lock" /><b>{t('lock')}</b><span>Ctrl L</span></button>
            </nav>
            <main>
                {page === 'settings' ? (
                    <SettingsPage value={settings} session={session} onChange={onSettings} toast={say} />
                ) : (
                    <section class={`vault ${opened ? 'opened' : ''}`}>
                        <div class="list">
                            <Bar>
                                <div>
                                    <b>{titles[filter] ?? group?.name}</b>
                                    <small>{shown.length === 1 ? t('item1') : t('items', shown.length)}<span class={`status ${session.status}`}>{status}</span></small>
                                </div>
                                {group && <IconButton n="edit" label={t('editGroup')} onClick={() => setDialog('editGroup')} />}
                                <IconButton n="plus" label={t('newLogin')} onClick={add} />
                            </Bar>
                            <label class="srch">
                                <Icon n="search" />
                                <input ref={search} value={query} placeholder={t('search')} aria-label={t('search')} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
                                <kbd>Ctrl K</kbd>
                            </label>
                            {session.status === 'failed' && (
                                <div class="alert" role="alert">
                                    <p>{errorText(session.error)}</p>
                                    <button type="button" class="sec" onClick={() => session.refresh()}>{t('retry')}</button>
                                </div>
                            )}
                            <div class="rows">
                                {shown.map((i) => <Row key={i.id} item={i} current={i.id === selected} onClick={() => show(i.id)} />)}
                                {!shown.length && <p class="none">{t(all.length ? 'noMatch' : 'empty')}</p>}
                            </div>
                        </div>
                        <article class="detail">
                            {item ? (
                                <Detail
                                    key={item.id + editing} db={db} item={item} isNew={selected === NEW} editing={editing} commit={commit} copy={copy}
                                    openUrl={(u) => api.openUrl(u).catch((e) => say(errorText(codeOf(e))))}
                                    onEdit={(on) => (on || selected !== NEW ? setEditing(on) : show(null))}
                                    onSave={saveDraft}
                                    onTrash={() => { const { id } = item; const final = V.isFinal(db, item); show(null); change(() => V.trash(db, V.findEntry(db, id)), final ? undefined : t('movedToBin')); }}
                                    onRestore={() => change(() => V.restore(db, V.findEntry(db, item.id)))}
                                    onRevert={(v) => change(() => V.revert(V.findEntry(db, item.id), v), t('restored'))}
                                    onBack={() => setOpened(false)}
                                />
                            ) : <><Bar /><p class="none">{t('selectOne')}</p></>}
                        </article>
                    </section>
                )}
            </main>
            <nav class="nav">
                <button type="button" aria-current={page === 'vault'} onClick={() => go(filter)}><Icon n="grid" />{t('vault')}</button>
                <button type="button" onClick={() => setDialog('generator')}><Icon n="dice" />{t('generate')}</button>
                <button type="button" aria-current={page === 'settings'} onClick={() => { leave(); setPage('settings'); }}><Icon n="gear" />{t('settings')}</button>
                <button type="button" onClick={onLock}><Icon n="lock" />{t('lock')}</button>
            </nav>
            {dialog === 'find' && (
                <QuickFind
                    items={all} onClose={() => setDialog(null)}
                    onPick={(i) => { setDialog(null); setFilter('all'); setQuery(''); show(i.id); copy(V.field(i.entry, 'Password'), true); }}
                />
            )}
            {(dialog === 'newGroup' || (dialog === 'editGroup' && group)) && (
                <GroupDialog
                    db={db} groups={groups} group={dialog === 'editGroup' ? group : undefined} inside={group?.id} onClose={() => setDialog(null)}
                    onSave={(name, parentId) => {
                        setDialog(null);
                        if (dialog === 'editGroup') change(() => V.renameGroup(db, filter, name), t('saved'));
                        else change(() => go(V.addGroup(db, name, parentId)), t('saved'));
                    }}
                    onTrash={(final) => {
                        setDialog(null);
                        go('all');
                        change(() => V.trashGroup(db, filter), final ? undefined : t('movedToBin'));
                    }}
                />
            )}
            {dialog === 'generator' && <Generator onClose={() => setDialog(null)} onCopy={(p) => { setDialog(null); copy(p, true); }} />}
        </div>
    );
}

/** A login that only exists in the form until it is saved. */
function blankItem(db: V.Db, filter: string): V.Item {
    const scratch = V.create(V.credentials(''), '');
    const entry = V.add(scratch, undefined, { Password: V.generate({ length: 20, digits: true, symbols: true }) });
    const groupId = (['all', 'weak', 'bin'].includes(filter) ? undefined : db.getGroup(filter)?.uuid.id) ?? db.getDefaultGroup().uuid.id;
    return { id: NEW, title: '', user: '', url: '', groupId, groupName: '', deleted: false, weak: false, search: '', entry };
}

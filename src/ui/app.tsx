import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { api, type Settings, type VaultInfo } from '../api';
import logo from '../assets/logo.svg';
import { codeOf, type Session } from '../core/session';
import * as V from '../core/vault';
import { errorText, setLanguage, t, time } from '../i18n';
import { phone, useBack } from '../phone';
import { Detail, type Draft } from './detail';
import { GroupDialog } from './group';
import { ask, Bar, DRAG, Generator, Icon, IconButton, Questions, QuickFind, Row, stopAsking, WindowButtons, type IconName } from './parts';
import { SettingsPage } from './settings';
import { Unlock } from './unlock';

const REFRESH_MS = 60_000;

export function App({ initial }: { initial: Settings }) {
    const [settings, setSettings] = useState(initial);
    /** Unlocked vaults. All of them lock together. */
    const [opened, setOpened] = useState<{ session: Session; info: VaultInfo }[]>([]);
    const [current, setCurrent] = useState('');
    /** The lock screen is shown to open one more vault. */
    const [adding, setAdding] = useState(false);
    const open = adding ? null : opened.find((o) => o.info.id === current) ?? null;
    const [toast, setToast] = useState<{ text: string; until: number; counts: boolean } | null>(null);
    const [, tick] = useReducer((n: number) => n + 1, 0);
    const commit = useRef<(() => void) | null>(null);
    const lastUse = useRef(Date.now());
    /** Open vaults, and locked ones that are still saving. */
    const last = useRef<Session[]>([]);
    /** Locked with the button, so the lock screen does not ask for a fingerprint right away. */
    const quiet = useRef(false);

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
        stopAsking();
        setOpened([]);
        setAdding(false);
        // Then the open vaults leave memory, unless they hold changes that could not be kept anywhere else.
        for (const s of last.current) {
            s.idle().then(() => {
                if (s.error !== 'not-kept') last.current = last.current.filter((x) => x !== s);
            });
        }
    };
    const lockRef = useRef(lock);
    lockRef.current = lock;

    const check = () => settings.lockMinutes && Date.now() - lastUse.current > settings.lockMinutes * 60_000 && lockRef.current();
    const checkRef = useRef(check);
    checkRef.current = check;

    useEffect(() => {
        const used = () => {
            // First, as this may be the first sign of life after the computer slept.
            checkRef.current();
            lastUse.current = Date.now();
        };
        const back = () => checkRef.current();
        const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
        events.forEach((e) => addEventListener(e, used, { passive: true }));
        const stop = api.onLock(() => lockRef.current());
        // Timers stand still while the app is in the background, so a long absence is noticed on the way back.
        document.addEventListener('visibilitychange', back);
        return () => {
            document.removeEventListener('visibilitychange', back);
            events.forEach((e) => removeEventListener(e, used));
            stop.then((f) => f());
        };
    }, []);

    useEffect(() => {
        if (!open || !settings.lockMinutes) return;
        // Compares clock times, so time spent asleep counts too.
        const timer = setInterval(() => checkRef.current(), 5000);
        return () => clearInterval(timer);
    }, [open, settings.lockMinutes]);

    useEffect(() => {
        if (!phone) return;
        const dark = matchMedia('(prefers-color-scheme: dark)');
        const paint = () => api.bars(!open || (settings.theme === 'system' ? dark.matches : settings.theme === 'dark'));
        paint();
        dark.addEventListener('change', paint);
        return () => dark.removeEventListener('change', paint);
    }, [!open, settings.theme]);
    const others = opened.map((o) => o.info);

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
            {!phone && <WindowButtons />}
            {open ? (
                <Main
                    key={open.info.id} session={open.session} info={open.info} settings={settings} commit={commit} copy={copy} say={say}
                    vaults={others} onSwitch={setCurrent} onAddVault={() => setAdding(true)}
                    onLock={() => { quiet.current = true; lock(); }}
                    onSettings={(s) => {
                        setSettings(s);
                        api.saveSettings(s).catch((e) => say(errorText(codeOf(e))));
                    }}
                />
            ) : (
                <Unlock
                    quiet={quiet.current || adding}
                    open={opened.map((o) => o.info.id)}
                    onSwitch={(id) => { setCurrent(id); setAdding(false); }}
                    onCancel={adding ? () => setAdding(false) : undefined}
                    settled={async () => {
                        for (const s of last.current) {
                            await s.idle();
                            if (s.error !== 'not-kept') continue;
                            await s.refresh();
                            if (s.error === 'not-kept') throw new V.VaultError('not-kept');
                        }
                    }}
                    onOpen={(session, info) => {
                        lastUse.current = Date.now();
                        // A vault that is still saving after a lock is replaced by the one just opened.
                        last.current = [...last.current.filter((s) => s.id !== info.id), session];
                        quiet.current = false;
                        setOpened((list) => [...list.filter((o) => o.info.id !== info.id), { session, info }]);
                        setCurrent(info.id);
                        setAdding(false);
                    }}
                />
            )}
            <Questions />
            {toast && (
                <div class="toast">
                    {/* Screen readers get this once, not every second. */}
                    <span class={toast.counts ? 'unseen' : ''} role="status">{toast.counts ? t('copied') : toast.text}</span>
                    {toast.counts && <span aria-hidden="true">{t('copiedFor', Math.max(0, Math.ceil((toast.until - Date.now()) / 1000)))}</span>}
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
    /** All open vaults, this one included. */
    vaults: VaultInfo[];
    onSwitch: (id: string) => void;
    onAddVault: () => void;
    onLock: () => void;
    onSettings: (s: Settings) => void;
}

const NEW = 'new';

function Main({ session, info, settings, commit, copy, say, vaults, onSwitch, onAddVault, onLock, onSettings }: MainProps) {
    const [page, setPage] = useState<'vault' | 'settings'>('vault');
    const [filter, setFilter] = useState('all');
    const [query, setQuery] = useState('');
    const [selected, select] = useState<string | null>(null);
    const [opened, setOpened] = useState(false);
    /** The sidebar, where the window is too narrow to always show it. */
    const [menu, setMenu] = useState(false);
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
        // Coming back to a vault that stayed open in the background.
        if (Date.now() - (session.synced?.getTime() ?? 0) > REFRESH_MS) refresh();
        return () => {
            // After locking, a running save must still clear the busy flag.
            session.onChange = report;
            clearInterval(timer);
            removeEventListener('focus', refresh);
        };
    }, [session]);

    const all = useMemo(() => V.items(db), [db, version]);
    const groups = useMemo(() => V.groups(db), [db, version]);
    const tags = useMemo(() => [...new Set(all.filter((i) => !i.deleted).flatMap((i) => i.tags))].sort((x, y) => x.localeCompare(y)), [all]);
    const inFilter = (i: V.Item, f: string) =>
        f === 'bin'
            ? i.deleted
            : !i.deleted &&
              (f === 'all' || (f === 'weak' ? V.atRisk(i) : f.startsWith('tag:') ? i.tags.includes(f.slice(4)) : !!groups.find((g) => g.id === f)?.ids.has(i.groupId)));
    const words = V.fold(query).split(/\s+/).filter(Boolean);
    const pinned = new Set(settings.pinned);
    const byDate = settings.sort === 'name' ? null : settings.sort;
    const shown = all
        .filter((i) => inFilter(i, filter) && words.every((w) => i.search.includes(w)))
        // Pinned first, then by the chosen order. Items come sorted by name already.
        .sort((x, y) => +pinned.has(y.id) - +pinned.has(x.id) || (byDate ? y[byDate] - x[byDate] : 0));
    const pin = (id: string) =>
        onSettings({ ...settings, pinned: pinned.has(id) ? settings.pinned.filter((x) => x !== id) : [...settings.pinned, id] });
    const blank = useMemo(() => (selected === NEW ? blankItem(db, filter) : null), [selected]);
    const held = useRef<V.Item | null>(null);
    // A form stays open even if its login was deleted on another device meanwhile.
    const item = blank ?? all.find((i) => i.id === selected) ?? (editing && held.current?.id === selected ? held.current : null);
    held.current = item;

    const dirty = useRef(false);
    /** Does something that closes an open form, once its changes are saved or given up. */
    const closing = async (f: () => void) => {
        if (!dirty.current || (await ask(t('askDiscard'), t('askDiscardText'), t('discard')))) f();
    };
    const leave = () => setEditing(false);
    const show = (id: string | null, edit = false) => {
        select(id);
        setEditing(edit);
        setOpened(id !== null);
        setPage('vault');
    };
    const add = () => {
        setDialog(null);
        if (!editing || selected !== NEW) closing(() => show(NEW, true));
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

    // A login dragged from the list onto a group in the sidebar.
    const [dropOn, setDropOn] = useState<string | null>(null);
    const dropInto = (id: string, g: { id: string; name: string }) => {
        const i = all.find((x) => x.id === id);
        if (!i || i.groupId === g.id) return;
        if (editing && selected === id) return say(t('saveFirst'));
        change(() => V.moveTo(db, i.entry, g.id), t('movedTo', g.name));
    };

    const saveDraft = ({ values, groupId, ...more }: Draft) => {
        setEditing(false);
        change(() => {
            if (selected === NEW) {
                const e = V.add(db, groupId, { ...values, Title: values.Title?.trim() || t('untitled') }, more);
                select(e.uuid.id);
            } else {
                const e = item!.entry;
                V.update(db, e, values, false, more);
                if (!all.some((i) => i.id === e.uuid.id)) V.revive(db, e);
                if (groupId) V.moveTo(db, e, groupId);
            }
        }, t('saved'));
    };

    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            // Copying with Ctrl+C and Ctrl+B, as in KeeWeb, but never instead of copying selected text or a field.
            // Nor while a dialog is open, where the login behind it is not what the person is looking at.
            const free =
                item && !editing && !dialog && !document.querySelector('dialog[open]') &&
                !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && !getSelection()?.toString();
            const copyField = (name: string, secret: boolean) => () => {
                const value = V.field(item!.entry, name);
                if (value) copy(value, secret);
            };
            const run = {
                k: () => setDialog('find'),
                l: onLock,
                n: add,
                f: () => { setPage('vault'); search.current?.focus(); },
                ...(free && page === 'vault' ? { c: copyField('Password', true), b: copyField('UserName', false) } : {})
            }[e.key.toLowerCase()];
            if (run) {
                e.preventDefault();
                run();
            }
        };
        addEventListener('keydown', key);
        return () => removeEventListener('keydown', key);
    });

    const openSettings = () =>
        closing(() => {
            leave();
            setMenu(false);
            setPage('settings');
        });
    useBack(filter !== 'all', () => go('all'));
    useBack(page === 'settings', () => setPage('vault'));
    useBack(menu, () => setMenu(false));
    useBack(opened, () => setOpened(false));
    useBack(editing, () => closing(() => (selected === NEW ? show(null) : setEditing(false))));

    const count = (id: string) => all.filter((i) => inFilter(i, id)).length;
    const go = (id: string) =>
        closing(() => {
            leave();
            setPage('vault');
            setFilter(id);
            setOpened(false);
            setMenu(false);
            if (selected === NEW) select(null);
        });
    const tile = (id: string, n: IconName, color: string, short: string, label: string) => (
        <button type="button" style={{ '--t': color }} title={label} aria-label={`${label}, ${count(id)}`} aria-current={page === 'vault' && filter === id} onClick={() => go(id)}>
            <em style={{ '--c': color }}><Icon n={n} /></em><span>{count(id)}</span><b>{short}</b>
        </button>
    );
    const group = groups.find((g) => g.id === filter);
    const titles: Record<string, string> = { all: t('allItems'), weak: t('atRiskTitle'), bin: t('bin') };
    const cloud = info.kind !== 'file';
    const status = {
        saved: cloud ? t('stSynced', time(session.synced)) : t('stSaved'),
        saving: t(cloud ? 'stSyncing' : 'stSaving'),
        offline: t('stOffline'),
        failed: t(cloud ? 'stFailed' : 'stNotSaved')
    }[session.status];
    const saveCopy = async () => {
        try {
            if (await api.exportVault(`${info.name.split('.kdbx')[0]}-copy.kdbx`, V.toB64(await V.serialize(db)))) say(t('copySaved'));
        } catch (e) {
            say(errorText(codeOf(e)));
        }
    };
    const sync = async () => {
        setSyncing(true);
        await session.refresh();
        setSyncing(false);
        say(session.status === 'saved' ? t('syncedWith', info.place) : errorText(session.error));
    };

    return (
        <div class={`shell ${menu ? 'menu-open' : ''}`}>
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
                {vaults.filter((v) => v.id !== info.id).map((v) => (
                    <button type="button" key={v.id} class="vault-other" title={`${t('openVaults')}: ${v.place}`} onClick={() => closing(() => onSwitch(v.id))}>
                        <Icon n={v.kind === 'file' ? 'file' : 'cloud'} /><b>{v.name}</b>
                    </button>
                ))}
                <button type="button" class="another" onClick={() => closing(onAddVault)}><Icon n="plus" /><b>{t('openAnother')}</b></button>
                <div class="tiles">
                    {tile('all', 'key', '#0a66e8', t('all'), t('allItems'))}
                    {tile('weak', 'alert', '#d93a30', t('atRisk'), t('atRiskTitle'))}
                    {tile('bin', 'trash', '#74747d', t('binShort'), t('bin'))}
                    <button type="button" title={t('generator')} aria-label={t('generator')} onClick={() => setDialog('generator')}>
                        <em style={{ '--c': '#1f8f43' }}><Icon n="dice" /></em><span /><b>{t('genShort')}</b>
                    </button>
                </div>
                <h3>{t('groups')}<IconButton n="plus" label={t('newGroup')} onClick={() => setDialog('newGroup')} /></h3>
                {groups.map((g) => (
                    <button
                        type="button" key={g.id} class={(g.depth ? `d${Math.min(g.depth, 3)}` : '') + (dropOn === g.id ? ' drop' : '')}
                        aria-current={page === 'vault' && filter === g.id} onClick={() => go(g.id)}
                        onDragOver={(e) => { if (e.dataTransfer?.types.includes(DRAG)) { e.preventDefault(); setDropOn(g.id); } }}
                        onDragLeave={() => setDropOn(null)}
                        onDrop={(e) => { e.preventDefault(); setDropOn(null); dropInto(e.dataTransfer!.getData(DRAG), g); }}
                    >
                        <Icon n="folder" /><b>{g.name}</b><span>{count(g.id) || ''}</span>
                    </button>
                ))}
                {tags.length > 0 && <h3>{t('tags')}</h3>}
                {tags.map((x) => (
                    <button type="button" key={x} aria-current={page === 'vault' && filter === `tag:${x}`} onClick={() => go(`tag:${x}`)}>
                        <Icon n="tag" /><b>{x}</b><span>{count(`tag:${x}`) || ''}</span>
                    </button>
                ))}
                <div class="gap" />
                <button type="button" aria-current={page === 'settings'} onClick={openSettings}><Icon n="gear" /><b>{t('settings')}</b></button>
                <button type="button" onClick={onLock}><Icon n="lock" /><b>{t('lock')}</b><span class="keys">Ctrl L</span></button>
            </nav>
            <main>
                {page === 'settings' ? (
                    <SettingsPage value={settings} session={session} onChange={onSettings} toast={say} name={info.name} onCopy={saveCopy} />
                ) : (
                    <section class={`vault ${opened ? 'opened' : ''}`}>
                        <div class="list">
                            <Bar>
                                <IconButton n="menu" label={t('groups')} onClick={() => setMenu(true)} cls="to-side" />
                                <div>
                                    <b>{titles[filter] ?? group?.name ?? filter.slice(4)}</b>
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
                            <select class="sort" aria-label={t('sortBy')} value={settings.sort} onChange={(e) => onSettings({ ...settings, sort: e.currentTarget.value as typeof settings.sort })}>
                                {(['name', 'modified', 'created'] as const).map((s) => (
                                    <option key={s} value={s}>{`${t('sortBy')}: ${t(({ name: 'sortName', modified: 'sortModified', created: 'sortCreated' } as const)[s])}`}</option>
                                ))}
                            </select>
                            {session.status === 'failed' && (
                                <div class="alert" role="alert">
                                    <p>{errorText(session.error)}</p>
                                    <button type="button" class="sec" onClick={() => session.refresh()}>{t('retry')}</button>
                                    <button type="button" class="sec" onClick={saveCopy}>{t('saveCopy')}</button>
                                </div>
                            )}
                            <div class="rows">
                                {shown.map((i) => <Row key={i.id} item={i} current={i.id === selected} pinned={pinned.has(i.id)} onClick={() => closing(() => show(i.id))} />)}
                                {!shown.length && <p class="none">{t(all.length ? 'noMatch' : 'empty')}</p>}
                            </div>
                        </div>
                        <article class="detail">
                            {item ? (
                                <Detail
                                    key={item.id + editing} db={db} item={item} isNew={selected === NEW} editing={editing} commit={commit} dirty={dirty} copy={copy}
                                    reuses={all.filter((i) => i.reused && i.id !== item.id && !i.deleted && V.field(i.entry, 'Password') === V.field(item.entry, 'Password')).length}
                                    pinned={pinned.has(item.id)} onPin={() => pin(item.id)}
                                    onDuplicate={() => {
                                        let id = '';
                                        change(() => { id = V.duplicate(db, V.findEntry(db, item.id), t('copyName', item.title || t('untitled'))).uuid.id; }, t('duplicated'));
                                        if (id) show(id);
                                    }}
                                    openUrl={(u) => api.openUrl(u).catch((e) => say(errorText(codeOf(e))))}
                                    saveFile={(name, a) => api.saveFile(name, V.toB64(V.attachmentData(a))).then((done) => done && say(t('fileSaved')), (e) => say(errorText(codeOf(e))))}
                                    onEdit={(on) => (on ? setEditing(true) : closing(() => (selected === NEW ? show(null) : setEditing(false))))}
                                    onSave={saveDraft}
                                    onTrash={() => { const { id } = item; const final = V.isFinal(db, item); show(null); change(() => V.trash(db, V.findEntry(db, id), final), final ? undefined : t('movedToBin')); }}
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
                <button type="button" onClick={() => setDialog('generator')}><Icon n="dice" />{t('genShort')}</button>
                <button type="button" aria-current={page === 'settings'} onClick={openSettings}><Icon n="gear" />{t('settings')}</button>
                <button type="button" onClick={onLock}><Icon n="lock" />{t('lock')}</button>
            </nav>
            {dialog === 'find' && (
                <QuickFind
                    items={all} onClose={() => setDialog(null)}
                    onPick={(i) => { setDialog(null); closing(() => { setFilter('all'); setQuery(''); show(i.id); }); copy(V.field(i.entry, 'Password'), true); }}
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
                        setFilter('all');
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
    const groupId = (['all', 'weak', 'bin'].includes(filter) || filter.startsWith('tag:') ? undefined : db.getGroup(filter)?.uuid.id) ?? db.getDefaultGroup().uuid.id;
    const tags = filter.startsWith('tag:') ? [filter.slice(4)] : [];
    entry.tags = tags;
    return { id: NEW, title: '', user: '', url: '', groupId, groupName: '', deleted: false, weak: false, reused: false, expired: false, wallet: false, tags, created: 0, modified: 0, search: '', entry };
}

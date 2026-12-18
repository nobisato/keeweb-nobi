import { useEffect, useRef, useState } from 'preact/hooks';
import { api, backend, type CloudItem, type CloudStatus, type Provider, type VaultInfo } from '../api';
import logo from '../assets/logo.svg';
import wallpaper from '../assets/wallpaper.jpg';
import { codeOf, Session } from '../core/session';
import * as V from '../core/vault';
import { clock, errorText, t } from '../i18n';
import { phone, useBack } from '../phone';
import { ask, Bar, Dialog, Icon, IconButton, Strength } from './parts';

function Clock() {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 1000);
        return () => clearInterval(timer);
    }, []);
    const { date, time } = clock(now);
    return <div class="clock"><p>{date}</p><time>{time}</time></div>;
}

interface Props {
    /** Resolves when the vault that was just locked has finished saving. */
    settled: () => Promise<unknown>;
    onOpen: (s: Session, v: VaultInfo) => void;
    /** Do not ask for a fingerprint until the app is opened again. */
    quiet: boolean;
    /** Vaults that are open already: choosing one goes back to it without unlocking. */
    open?: string[];
    onSwitch?: (id: string) => void;
    /** Goes back to the open vaults, when there are any. */
    onCancel?: () => void;
}

export function Unlock({ settled, onOpen, quiet, open = [], onSwitch, onCancel }: Props) {
    const [vaults, setVaults] = useState<VaultInfo[] | null>(null);
    const [chosen, choose] = useState<VaultInfo | null>(null);
    const [cloud, setCloud] = useState<CloudStatus[]>([]);
    const [password, setPassword] = useState('');
    const [shown, show] = useState(false);
    const [keyFile, setKeyFile] = useState<{ name: string; data: string } | null>(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    /** The vault cannot be opened, but this device may hold a copy. */
    const [stuck, setStuck] = useState<'' | 'setAside' | 'openBackup'>('');
    const [menu, setMenu] = useState(false);
    const [failures, setFailures] = useState(0);
    const field = useRef<HTMLInputElement>(null);
    const [dialog, setDialog] = useState<'create' | 'onedrive' | null>(null);

    const reload = async (pick?: VaultInfo) => {
        const list = await api.vaults();
        setVaults(list);
        choose(pick ?? list.find((v) => !open.includes(v.id)) ?? list[0] ?? null);
    };
    const locks = useRef(0);
    useEffect(() => {
        const stop = api.onLock(() => {
            locks.current++;
            setPassword('');
        });
        return () => void stop.then((f) => f());
    }, []);
    useEffect(() => {
        reload();
        api.cloudStatus().then(setCloud, () => {});
    }, []);

    /** Something runs or another app's file picker is open, which `busy` does not always say. */
    const working = useRef(false);
    const attempt = async (label: string, f: () => Promise<void>) => {
        working.current = true;
        setBusy(label);
        setError('');
        setStuck('');
        try {
            await f();
        } catch (e) {
            setStuck(codeOf(e) === 'stash-unreadable' ? 'setAside' : label === t('unlocking') && ['not-found', 'damaged'].includes(codeOf(e)) ? 'openBackup' : '');
            if (codeOf(e) === 'wrong-key') {
                setPassword('');
                setFailures((n) => n + 1);
            }
            setError(errorText(codeOf(e)));
        }
        working.current = false;
        setBusy('');
    };

    const openWith = async (v: VaultInfo, cred: ReturnType<typeof V.credentials>) => {
        const before = locks.current;
        await settled();
        const s = await Session.open(backend, v.id, cred);
        setPassword('');
        // The screen was locked while this was running, so the vault stays locked too.
        if (locks.current === before) onOpen(s, v);
    };
    const unlock = () =>
        attempt(t('unlocking'), () => openWith(chosen!, V.credentials(password, keyFile ? V.fromB64(keyFile.data) : undefined)));

    /** Whether the chosen vault opens with a fingerprint. Null while that is not known yet. */
    const [finger, setFinger] = useState<boolean | null>(phone ? null : false);
    const asking = useRef(false);
    const askFinger = async (v: VaultInfo) => {
        if (asking.current || working.current || dialog) return;
        asking.current = true;
        setError('');
        try {
            const key = await api.fingerLoad(v.id, t('fingerOpen', v.name), t('usePassword'));
            await attempt(t('unlocking'), async () => {
                try {
                    await openWith(v, await V.credentialsOf(key));
                } catch (e) {
                    if (codeOf(e) !== 'wrong-key') throw e;
                    setFinger(false);
                    await api.fingerForget(v.id);
                    throw 'finger-old';
                }
            });
        } catch (e) {
            if (codeOf(e) === 'finger-gone') setFinger(false);
            if (codeOf(e) !== 'cancelled') setError(errorText(codeOf(e)));
        }
        asking.current = false;
    };
    const askRef = useRef(askFinger);
    askRef.current = askFinger;
    useEffect(() => {
        if (!phone || !chosen) return;
        let live = true;
        setFinger(null);
        api.finger(chosen.id).then((f) => f.can === 'ready' && f.saved, () => false).then((on) => {
            if (!live) return;
            setFinger(on);
            if (on && !quiet) askRef.current(chosen);
        });
        return () => { live = false; };
    }, [chosen?.id]);
    useEffect(() => {
        if (!finger || !chosen) return;
        const seen = () => document.visibilityState === 'visible' && askRef.current(chosen);
        document.addEventListener('visibilitychange', seen);
        return () => document.removeEventListener('visibilitychange', seen);
    }, [finger, chosen?.id]);

    const added = async (v: VaultInfo | null | undefined) => {
        setDialog(null);
        if (v) await reload(v);
    };

    const connect = (p: Provider) =>
        attempt(t('browser'), async () => {
            // There is room for one account each.
            const there = vaults!.find((v) => v.kind === p);
            if (p === 'gdrive' && there && !(await ask(t('askAccount'), t('askAccountText', there.name), t('next')))) return;
            const status = cloud.find((c) => c.provider === p);
            if (p === 'gdrive') {
                const files = await api.connect(p);
                if (!files.length) setError(t('noneChosen'));
                return added(files[0]);
            }
            if (!status?.connected) await api.connect(p);
            setCloud(await api.cloudStatus());
            setDialog('onedrive');
        });

    useBack(menu, () => setMenu(false));

    // Ready to type at once, and again after a wrong password.
    useEffect(() => {
        if (finger === false) field.current?.focus();
    }, [chosen?.id, failures, busy, finger]);

    if (!vaults) return null;
    const usable = cloud.filter((c) => c.configured);

    const pick = (v: VaultInfo) => {
        if (open.includes(v.id) && onSwitch) return onSwitch(v.id);
        choose(v);
        setError('');
        setStuck('');
        setPassword('');
        setKeyFile(null);
    };
    const forget = (v: VaultInfo) =>
        attempt('', async () => {
            if (!(await ask(t('askForget', v.name), t(v.own ? 'askForgetOwn' : 'askForgetText'), t(v.own ? 'deleteForever' : 'remove')))) return;
            await api.forgetVault(v.id);
            await reload(v.id === chosen?.id ? undefined : chosen!);
        });
    const act = (f: () => void) => () => {
        setMenu(false);
        f();
    };
    const add = (
        <>
            <button type="button" disabled={!!busy} onClick={act(() => attempt('', async () => added(await api.pickVault())))}><Icon n="folder" />{t('openFile')}</button>
            {usable.map((c) => (
                <button type="button" key={c.provider} disabled={!!busy} onClick={act(() => connect(c.provider))}>
                    <Icon n="cloud" />{t(c.provider === 'onedrive' ? 'fromOneDrive' : 'fromGDrive')}
                </button>
            ))}
            <button type="button" disabled={!!busy} onClick={act(() => setDialog('create'))}><Icon n="plus" />{t('createVault')}</button>
        </>
    );

    return (
        <div class="lock">
            <img class="wall" src={wallpaper} alt="" />
            <Bar>
                {onCancel ? <button type="button" class="vaults" onClick={onCancel}>{t('back')}</button> : <div />}
                {chosen && <button type="button" class="vaults" aria-expanded={menu} onClick={() => setMenu(!menu)}>{t('vaults')}</button>}
            </Bar>
            {menu && chosen && (
                <>
                    <div class="away" onClick={() => setMenu(false)} />
                    <div class="menu" onKeyDown={(e) => e.key === 'Escape' && setMenu(false)}>
                        {vaults.map((v) => (
                            <div class="pair" key={v.id}>
                                <button type="button" aria-current={v.id === chosen.id} title={v.place} onClick={act(() => pick(v))}>
                                    <Icon n={open.includes(v.id) ? 'key' : v.kind === 'file' ? 'file' : 'cloud'} /><span>{v.name}</span>{open.includes(v.id) && <small>{t('isOpen')}</small>}
                                </button>
                                <IconButton n="close" label={`${t('forget')}: ${v.name}`} onClick={() => forget(v)} />
                            </div>
                        ))}
                        <hr />
                        {add}
                    </div>
                </>
            )}
            <Clock />
            <div class="user">
                <img src={logo} alt="" />
                <h1>{chosen ? chosen.name : 'KeeWeb Nobi'}</h1>
                {chosen ? (
                    <form key={chosen.id} onSubmit={(e) => { e.preventDefault(); if (!busy && (password || keyFile)) unlock(); }}>
                        <div class="pass" key={`${failures}`} data-wrong={failures > 0 && !!error}>
                            <input
                                ref={field} type={(shown ? 'text' : 'password') as 'text'} value={password} placeholder={t('enterPassword')} autocomplete="off" autocapitalize="none"
                                aria-label={t('masterPassword')} disabled={busy === t('unlocking')} onInput={(e) => setPassword(e.currentTarget.value)} spellcheck={false}
                            />
                            {password && <IconButton n={shown ? 'hide' : 'eye'} label={t(shown ? 'hide' : 'show')} onClick={() => show(!shown)} />}
                            {(password || keyFile) && <button class="enter" disabled={!!busy} aria-label={t('unlock')} title={t('unlock')}><Icon n="next" /></button>}
                        </div>
                    </form>
                ) : <div class="start">{add}</div>}
                {finger && chosen && !busy && <IconButton n="finger" label={t('finger')} cls="finger" onClick={() => askFinger(chosen)} />}
                <div class="note">
                    {busy ? <p role="status">{busy}</p> : error ? <p role="alert">{error}</p> : !chosen && <p>{t('welcomeText')}</p>}
                    {busy === t('browser') && <button type="button" onClick={() => api.cancelSignIn()}>{t('cancel')}</button>}
                    {stuck && (
                        <button type="button" onClick={() => attempt('', async () => { const copy = await api.setAside(chosen!.id); await reload(stuck === 'openBackup' ? copy : chosen!); })}>{t(stuck)}</button>
                    )}
                    {chosen && !busy && !stuck && (
                        <button type="button" onClick={() => (keyFile ? setKeyFile(null) : attempt('', async () => setKeyFile(await api.pickKeyFile())))}>
                            {keyFile ? `${t('keyFile', keyFile.name)} (${t('removeKeyFile')})` : t('addKeyFile')}
                        </button>
                    )}
                </div>
            </div>
            {dialog === 'create' && <Create onClose={() => setDialog(null)} onDone={added} />}
            {dialog === 'onedrive' && <OneDrive onClose={() => setDialog(null)} onDone={added} />}
        </div>
    );
}

/** Two matching password fields. Used for new vaults and for changing the password. */
export function NewPassword(p: { submit: string; onSubmit: (password: string) => Promise<void>; onClose: () => void }) {
    const [a, setA] = useState('');
    const [b, setB] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    return (
        <form
            onSubmit={async (e) => {
                e.preventDefault();
                if (a !== b) return setError(t('mismatch'));
                if (V.strength(a).level === 'weak' && !(await ask(t('askWeak'), t('askWeakText'), t('useAnyway')))) return;
                setBusy(true);
                setError('');
                await p.onSubmit(a).catch((x) => setError(errorText(codeOf(x))));
                setBusy(false);
            }}
        >
            <div class="pass"><input type="password" autofocus value={a} placeholder={t('newPassword')} aria-label={t('newPassword')} onInput={(e) => setA(e.currentTarget.value)} /></div>
            <div class="pass"><input type="password" value={b} placeholder={t('repeatPassword')} aria-label={t('repeatPassword')} onInput={(e) => setB(e.currentTarget.value)} /></div>
            {a && <Strength value={a} />}
            {a && V.strength(a).level !== 'strong' && <p class="soft">{t('masterHint')}</p>}
            {error && <p class="err" role="alert">{error}</p>}
            <div class="btns">
                <button type="button" class="sec" onClick={p.onClose}>{t('cancel')}</button>
                <button class="pri" disabled={!a || !b || busy}>{p.submit}</button>
            </div>
        </form>
    );
}

function Create(p: { onClose: () => void; onDone: (v: VaultInfo | null) => void }) {
    return (
        <Dialog label={t('createTitle')} onClose={p.onClose}>
            <h2>{t('createTitle')}</h2>
            <p class="soft">{t('createText')}</p>
            <NewPassword
                submit={t('chooseFile')}
                onClose={p.onClose}
                onSubmit={async (password) => {
                    const v = await api.createVault(V.toB64(await V.serialize(V.create(V.credentials(password), 'Passwords'))));
                    if (v) p.onDone(v);
                }}
            />
        </Dialog>
    );
}

function OneDrive(p: { onClose: () => void; onDone: (v: VaultInfo) => void }) {
    const [path, setPath] = useState<CloudItem[]>([]);
    const [list, setList] = useState<CloudItem[] | null>(null);
    const [error, setError] = useState('');
    const fail = (e: unknown) => setError(errorText(codeOf(e)));
    useEffect(() => {
        let live = true;
        setList(null);
        setError('');
        api.oneDriveList(path.at(-1)?.id ?? null).then((l) => live && setList(l), (e) => live && fail(e));
        return () => { live = false; };
    }, [path]);
    return (
        <Dialog label={t('chooseOneDrive')} onClose={p.onClose}>
            <h2>{path.at(-1)?.name ?? t('chooseOneDrive')}</h2>
            {path.length > 0 && <button type="button" class="link" onClick={() => setPath(path.slice(0, -1))}>{t('back')}</button>}
            {error ? <p class="err" role="alert">{error}</p> : !list ? <p class="none">{t('loading')}</p> : (
                <div class="others">
                    {list.map((i) => (
                        <button type="button" class="sec" key={i.id} onClick={() => (i.folder ? setPath([...path, i]) : api.oneDriveAdd(i.id).then(p.onDone, fail))}>
                            <Icon n={i.folder ? 'folder' : 'lock'} />{i.name}
                        </button>
                    ))}
                    {!list.length && <p class="none">{t('noVaultsHere')}</p>}
                </div>
            )}
            <div class="btns"><button type="button" class="sec" onClick={p.onClose}>{t('cancel')}</button></div>
        </Dialog>
    );
}

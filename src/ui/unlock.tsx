import { useEffect, useRef, useState } from 'preact/hooks';
import { api, backend, type CloudItem, type CloudStatus, type Provider, type VaultInfo } from '../api';
import logo from '../assets/logo.svg';
import wallpaper from '../assets/wallpaper.jpg';
import { codeOf, Session } from '../core/session';
import * as V from '../core/vault';
import { clock, errorText, t } from '../i18n';
import { Bar, Dialog, Icon, IconButton, Strength } from './parts';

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
}

export function Unlock({ settled, onOpen }: Props) {
    const [vaults, setVaults] = useState<VaultInfo[] | null>(null);
    const [chosen, choose] = useState<VaultInfo | null>(null);
    const [cloud, setCloud] = useState<CloudStatus[]>([]);
    const [password, setPassword] = useState('');
    const [shown, show] = useState(false);
    const [keyFile, setKeyFile] = useState<{ name: string; data: string } | null>(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [stuck, setStuck] = useState(false);
    const [menu, setMenu] = useState(false);
    const [failures, setFailures] = useState(0);
    const field = useRef<HTMLInputElement>(null);
    const [dialog, setDialog] = useState<'create' | 'onedrive' | null>(null);

    const reload = async (pick?: VaultInfo) => {
        const list = await api.vaults();
        setVaults(list);
        choose(pick ?? list[0] ?? null);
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

    const attempt = async (label: string, f: () => Promise<void>) => {
        setBusy(label);
        setError('');
        setStuck(false);
        try {
            await f();
        } catch (e) {
            setStuck(codeOf(e) === 'stash-unreadable');
            if (codeOf(e) === 'wrong-key') {
                setPassword('');
                setFailures((n) => n + 1);
            }
            setError(errorText(codeOf(e)));
        }
        setBusy('');
    };

    const unlock = () =>
        attempt(t('unlocking'), async () => {
            const before = locks.current;
            const cred = V.credentials(password, keyFile ? V.fromB64(keyFile.data) : undefined);
            await settled();
            const s = await Session.open(backend, chosen!.id, cred);
            setPassword('');
            // The screen was locked while this was running, so the vault stays locked too.
            if (locks.current === before) onOpen(s, chosen!);
        });

    const added = async (v: VaultInfo | null | undefined) => {
        setDialog(null);
        if (v) await reload(v);
    };

    const connect = (p: Provider) =>
        attempt(t('browser'), async () => {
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

    // Ready to type at once, and again after a wrong password.
    useEffect(() => field.current?.focus(), [chosen?.id, failures, busy]);

    if (!vaults) return null;
    const usable = cloud.filter((c) => c.configured);

    const pick = (v: VaultInfo) => {
        choose(v);
        setError('');
        setStuck(false);
        setPassword('');
        setKeyFile(null);
    };
    const forget = (v: VaultInfo) =>
        attempt('', async () => {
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
                <div />
                {chosen && <button type="button" class="vaults" aria-expanded={menu} onClick={() => setMenu(!menu)}>{t('vaults')}</button>}
            </Bar>
            {menu && chosen && (
                <>
                    <div class="away" onClick={() => setMenu(false)} />
                    <div class="menu" onKeyDown={(e) => e.key === 'Escape' && setMenu(false)}>
                        {vaults.map((v) => (
                            <div class="pair" key={v.id}>
                                <button type="button" aria-current={v.id === chosen.id} title={v.place} onClick={act(() => pick(v))}>
                                    <Icon n={v.kind === 'file' ? 'file' : 'cloud'} /><span>{v.name}</span>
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
                                ref={field} type={(shown ? 'text' : 'password') as 'text'} value={password} placeholder={t('enterPassword')}
                                aria-label={t('masterPassword')} disabled={busy === t('unlocking')} onInput={(e) => setPassword(e.currentTarget.value)} spellcheck={false}
                            />
                            {password && <IconButton n={shown ? 'hide' : 'eye'} label={t(shown ? 'hide' : 'show')} onClick={() => show(!shown)} />}
                            {(password || keyFile) && <button class="enter" disabled={!!busy} aria-label={t('unlock')} title={t('unlock')}><Icon n="next" /></button>}
                        </div>
                    </form>
                ) : <div class="start">{add}</div>}
                <div class="note">
                    {busy ? <p role="status">{busy}</p> : error ? <p role="alert">{error}</p> : !chosen && <p>{t('welcomeText')}</p>}
                    {stuck && (
                        <button type="button" onClick={() => attempt('', async () => { await api.setAside(chosen!.id); await reload(chosen!); })}>{t('setAside')}</button>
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
                setBusy(true);
                setError('');
                await p.onSubmit(a).catch((x) => setError(errorText(codeOf(x))));
                setBusy(false);
            }}
        >
            <div class="pass"><input type="password" autofocus value={a} placeholder={t('newPassword')} aria-label={t('newPassword')} onInput={(e) => setA(e.currentTarget.value)} /></div>
            <div class="pass"><input type="password" value={b} placeholder={t('repeatPassword')} aria-label={t('repeatPassword')} onInput={(e) => setB(e.currentTarget.value)} /></div>
            {a && <Strength value={a} />}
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

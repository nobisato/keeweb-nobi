import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api';
import * as O from '../core/otp';
import { codeOf } from '../core/session';
import * as V from '../core/vault';
import { date, dateTime, errorText, t, type Key } from '../i18n';
import { phone } from '../phone';
import { ask, Bar, Dialog, Generator, Icon, IconButton, Password, Strength, Tile } from './parts';
import type { PhraseCheck } from '../core/seed';
import { readQr, readQrPixels } from './qr';
import { Scanner } from './scan';

/** Every attachment makes each save and sync of the vault bigger. The app's file picker has the same limit. */
const MAX_FILE = 10 * 1024 * 1024;

/** A date as yyyy-mm-dd in local time, for date fields. */
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

type Copy = (value: string, secret: boolean) => void;

const Line = (p: { label: string; stack?: boolean; children: ComponentChildren; actions?: ComponentChildren }) => (
    <div class={p.stack ? 'f stack' : 'f'}>
        <div>
            <span class="l">{p.label}</span>
            <div class="v">{p.children}</div>
        </div>
        {p.actions}
    </div>
);

function Secret({ label, value, copy, rated }: { label: string; value: string; copy: Copy; rated?: boolean }) {
    const [shown, show] = useState(false);
    return (
        <Line
            label={label}
            actions={
                <>
                    <IconButton n={shown ? 'hide' : 'eye'} label={t(shown ? 'hide' : 'show')} onClick={() => show(!shown)} />
                    <IconButton n="copy" label={`${t('copy')}: ${label}`} onClick={() => copy(value, true)} />
                </>
            }
        >
            {shown ? <Password value={value} /> : <span class="mono">••••••••••••</span>}
            {rated && <Strength value={value} />}
        </Line>
    );
}

function OtpLine({ otp, copy }: { otp: O.Otp; copy: Copy }) {
    const [now, setNow] = useState(Date.now());
    const [code, setCode] = useState('');
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
    }, []);
    const step = Math.floor(now / 1000 / otp.period);
    useEffect(() => {
        let live = true;
        O.code(otp).then((c) => live && setCode(c));
        return () => {
            live = false;
        };
    }, [otp, step]);
    const half = Math.ceil(code.length / 2);
    return (
        <Line
            label={t('otp')}
            actions={
                <>
                    <svg class="ring" viewBox="0 0 30 30" aria-hidden="true">
                        <circle cx="15" cy="15" r="12" />
                        <circle cx="15" cy="15" r="12" pathLength={otp.period} stroke-dasharray={`${O.secondsLeft(otp, now)} ${otp.period}`} />
                    </svg>
                    <IconButton n="copy" label={`${t('copy')}: ${t('otp')}`} onClick={() => copy(code, true)} />
                </>
            }
        >
            <span class="mono otp">{code.slice(0, half)} {code.slice(half)}</span>
        </Line>
    );
}

const Chip = ({ coin }: { coin: string }) => <span class="chip" style={{ '--c': V.coinColor(coin) }}>{coin || '?'}</span>;
const keyTitle = (k: V.WalletKey) => [V.coinName(k.coin), k.label].filter(Boolean).join(' · ');

function Phrase({ phrase, copy }: { phrase: string; copy: Copy }) {
    const [shown, show] = useState(false);
    const words = phrase.split(/\s+/).filter(Boolean);
    return (
        <div class="card">
            <Line
                label={t('wPhrase', words.length)}
                actions={
                    <>
                        <IconButton n={shown ? 'hide' : 'eye'} label={t(shown ? 'hide' : 'show')} onClick={() => show(!shown)} />
                        <IconButton n="copy" label={`${t('copy')}: ${t('wPhraseShort')}`} onClick={() => copy(phrase, true)} />
                    </>
                }
            >
                {''}
            </Line>
            <ol class="words">{words.map((w, i) => <li key={i}><small>{i + 1}</small><span class="mono">{shown ? w : '•••••'}</span></li>)}</ol>
            <p class="warn"><Icon n="alert" />{t('wPhraseWarn')}</p>
        </div>
    );
}

function AddressQr({ k, onClose }: { k: V.WalletKey; onClose: () => void }) {
    const [dots, setDots] = useState<boolean[][] | null>(null);
    useEffect(() => void import('uqr').then((m) => setDots(m.encode(k.address, { border: 2 }).data)), []);
    const n = dots?.length ?? 0;
    return (
        <Dialog label={t('wShowQr')} cls="qr-dlg" onClose={onClose}>
            <h2>{keyTitle(k)}</h2>
            {dots && (
                <svg class="qr" viewBox={`0 0 ${n} ${n}`} shape-rendering="crispEdges" role="img" aria-label={t('wShowQr')}>
                    <rect width={n} height={n} fill="#fff" />
                    <path fill="#000" d={dots.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('')} />
                </svg>
            )}
            <p class="mono addr">{k.address}</p>
            <div class="btns"><button type="button" class="pri" onClick={onClose}>{t('close')}</button></div>
        </Dialog>
    );
}

function WalletCards({ w, copy }: { w: V.Wallet; copy: Copy }) {
    const [qr, setQr] = useState<V.WalletKey | null>(null);
    return (
        <>
            {w.phrase && <Phrase phrase={w.phrase} copy={copy} />}
            {(w.passphrase || w.app) && (
                <div class="card">
                    {w.passphrase && <Secret label={t('wPassphrase')} value={w.passphrase} copy={copy} />}
                    {w.app && <Line label={t('wApp')}>{w.app}</Line>}
                </div>
            )}
            {w.keys.length > 0 && (
                <>
                    <h3 class="sub">{t('wKeys')}<span>{w.keys.length}</span></h3>
                    <div class="card">
                        {w.keys.map((k, i) => (
                            <div class="key" key={i}>
                                <div class="kh"><Chip coin={k.coin} /><b>{keyTitle(k)}</b></div>
                                {k.address && (
                                    <Line
                                        label={t('wAddress')}
                                        actions={
                                            <>
                                                <IconButton n="qr" label={t('wShowQr')} onClick={() => setQr(k)} />
                                                <IconButton n="copy" label={`${t('copy')}: ${t('wAddress')}`} onClick={() => copy(k.address, false)} />
                                            </>
                                        }
                                    >
                                        <span class="mono addr">{k.address}</span>
                                    </Line>
                                )}
                                {k.key && <Secret label={t('wPrivateKey')} value={k.key} copy={copy} />}
                            </div>
                        ))}
                    </div>
                </>
            )}
            {qr && <AddressQr k={qr} onClose={() => setQr(null)} />}
        </>
    );
}

const OTHER = '\u0000other';
const blankKey = (): V.WalletKey => ({ coin: 'BTC', label: '', address: '', key: '' });

/** The wallet's own part of the edit form. Secrets use password fields, so that keyboards neither suggest nor learn them. */
function WalletFields({ db, w, onChange }: { db: V.Db; w: V.Wallet; onChange: (w: V.Wallet) => void }) {
    const [shown, show] = useState<Record<string, boolean>>({});
    const [check, setCheck] = useState<PhraseCheck | null>(null);
    useEffect(() => {
        let live = true;
        import('../core/seed').then((m) => live && setCheck(m.checkPhrase(w.phrase)));
        return () => {
            live = false;
        };
    }, [w.phrase]);
    const [coins] = useState(() => [...V.COINS.map(([c]) => c), ...V.ownCoins(db)]);
    const setKey = (i: number, x: Partial<V.WalletKey>) => onChange({ ...w, keys: w.keys.map((k, j) => (j === i ? { ...k, ...x } : k)) });
    const eye = (id: string) => <IconButton n={shown[id] ? 'hide' : 'eye'} label={t(shown[id] ? 'hide' : 'show')} onClick={() => show({ ...shown, [id]: !shown[id] })} />;
    const secret = (id: string, value: string, set: (v: string) => void, placeholder?: string) => (
        <input
            id={id} type={(shown[id] ? 'text' : 'password') as 'text'} autocomplete="off" autocapitalize="none" spellcheck={false}
            class="mono" value={value} placeholder={placeholder} onInput={(e) => set(e.currentTarget.value)}
        />
    );
    const plain = (id: string, value: string, set: (v: string) => void, mono = false) => (
        <input id={id} autocomplete="off" autocapitalize="none" spellcheck={false} class={mono ? 'mono' : ''} value={value} onInput={(e) => set(e.currentTarget.value)} />
    );
    return (
        <>
            <div class="card">
                <div class="f"><div><label class="l" for="w-app">{t('wApp')}</label>{plain('w-app', w.app, (app) => onChange({ ...w, app }))}</div></div>
                <div class="f">
                    <div><label class="l" for="w-phrase">{t('wPhraseShort')}</label>{secret('w-phrase', w.phrase, (phrase) => onChange({ ...w, phrase }))}</div>
                    {eye('w-phrase')}
                </div>
                {check && (
                    <p class={check.kind === 'ok' ? 'good' : 'warn'} role="status">
                        <Icon n={check.kind === 'ok' ? 'check' : 'alert'} />
                        {check.kind === 'ok'
                            ? t('wPhraseOk', check.count)
                            : `${check.kind === 'words' ? t('wPhraseWords', check.bad.join(', ')) : check.kind === 'count' ? t('wPhraseCount', check.count) : t('wPhraseSum')} ${t('wPhraseOther')}`}
                    </p>
                )}
                <div class="f">
                    <div><label class="l" for="w-pass">{t('wPassphrase')}</label>{secret('w-pass', w.passphrase, (passphrase) => onChange({ ...w, passphrase }), t('wOptional'))}</div>
                    {eye('w-pass')}
                </div>
            </div>
            <h3 class="sub">{t('wKeys')}<span>{w.keys.length || ''}</span></h3>
            <div class="card">
                {w.keys.map((k, i) => (
                    <div class="key" key={i}>
                        <div class="kh">
                            <Chip coin={k.coin} />
                            <select aria-label={t('wCoin')} value={coins.includes(k.coin) ? k.coin : OTHER} onChange={(e) => setKey(i, { coin: e.currentTarget.value === OTHER ? '' : e.currentTarget.value })}>
                                {coins.map((c) => <option value={c} key={c}>{V.coinName(c) === c ? c : `${V.coinName(c)} (${c})`}</option>)}
                                <option value={OTHER}>{t('wOther')}</option>
                            </select>
                            {!coins.includes(k.coin) && (
                                <input class="other" aria-label={t('wCoinName')} placeholder={t('wCoinName')} value={k.coin} autocapitalize="characters" spellcheck={false} onInput={(e) => setKey(i, { coin: e.currentTarget.value })} />
                            )}
                            <IconButton n="close" label={t('wRemoveKey')} onClick={() => onChange({ ...w, keys: w.keys.filter((_, j) => j !== i) })} />
                        </div>
                        <div class="f"><div><label class="l" for={`k${i}-label`}>{t('wLabel')}</label>{plain(`k${i}-label`, k.label, (label) => setKey(i, { label }))}</div></div>
                        <div class="f"><div><label class="l" for={`k${i}-address`}>{t('wAddress')}</label>{plain(`k${i}-address`, k.address, (address) => setKey(i, { address }), true)}</div></div>
                        <div class="f">
                            <div><label class="l" for={`k${i}-key`}>{t('wPrivateKey')}</label>{secret(`k${i}-key`, k.key, (key) => setKey(i, { key }), t('wOptional'))}</div>
                            {eye(`k${i}-key`)}
                        </div>
                    </div>
                ))}
                <div class="f"><button type="button" class="link" onClick={() => onChange({ ...w, keys: [...w.keys, blankKey()] })}><Icon n="plus" />{t('wAddKey')}</button></div>
                <p class="soft f">{t('wCoinHint')}</p>
            </div>
        </>
    );
}

/** Only what the user changed, so that a save cannot undo changes merged in from another device. */
export interface Draft extends V.More {
    values: Partial<V.Fields>;
    groupId?: string;
}

export interface DetailProps {
    db: V.Db;
    item: V.Item;
    /** True for a login that is not in the vault yet. */
    isNew: boolean;
    editing: boolean;
    copy: Copy;
    openUrl: (u: string) => void;
    saveFile: (name: string, a: V.Attachment) => void;
    /** How many other logins use the same password. */
    reuses: number;
    pinned: boolean;
    onPin: () => void;
    onDuplicate: () => void;
    onEdit: (on: boolean) => void;
    onSave: (d: Draft) => void;
    onTrash: () => void;
    onRevert: (version: V.Entry) => void;
    onRestore: () => void;
    onBack: () => void;
    /** Whether the open form has changes that are not saved. */
    dirty: { current: boolean };
    /** Lets the app save an open form before it locks. */
    commit: { current: (() => void) | null };
}

export const Detail = (p: DetailProps) => (p.editing ? <Form {...p} /> : <View {...p} />);

function View({ db, item, copy, openUrl, saveFile, reuses, pinned, onPin, onDuplicate, onEdit, onTrash, onRevert, onRestore, onBack }: DetailProps) {
    const e = item.entry;
    const password = V.field(e, 'Password');
    const notes = V.field(e, 'Notes');
    const modified = e.times.lastModTime?.getTime();
    const [otp, setOtp] = useState<O.Otp | null>(null);
    const [history, showHistory] = useState(false);
    const forever = V.isFinal(db, item);
    useEffect(() => setOtp(O.ofEntry(e)), [e, modified]);
    const custom = [...e.fields].filter(([k]) => V.isExtra(k, item.wallet));
    const w = item.wallet ? V.wallet(e) : null;
    const address = /^https?:\/\//i.test(item.url) ? item.url : item.url.includes('://') ? '' : `https://${item.url}`;
    const plain = (label: string, value: string) => (
        <Line label={label} actions={<IconButton n="copy" label={`${t('copy')}: ${label}`} onClick={() => copy(value, false)} />}>
            {value}
        </Line>
    );
    return (
        <div class="pane">
            <Bar>
                <IconButton n="back" label={t('back')} onClick={onBack} cls="back" />
                <div />
                {!item.deleted && <IconButton n="pin" label={t(pinned ? 'unpin' : 'pin')} onClick={onPin} cls={pinned ? 'on' : ''} />}
                {item.deleted
                    ? <button type="button" class="sec" onClick={onRestore}>{t('restore')}</button>
                    : <button type="button" class="sec" onClick={() => onEdit(true)}>{t('edit')}</button>}
            </Bar>
            <div class="scroll"><div class="in">
            <header class="hd">
                <Tile title={item.title} color={item.color} wallet={item.wallet} />
                <div>
                    <h2>{item.title || t('untitled')}</h2>
                    <p class="soft">{w ? [item.groupName, t('wKeyCount', w.keys.length)].filter(Boolean).join(' · ') : item.groupName}</p>
                    {item.tags.length > 0 && <p class="tags">{item.tags.map((x) => <span key={x}>{x}</span>)}</p>}
                </div>
            </header>
            {V.atRisk(item) && (
                <div class="alert">
                    <Icon n="alert" />
                    <p>
                        {[
                            item.expired && t('expiredNote', date(e.times.expiryTime)),
                            item.weak && t('weakNote'),
                            item.reused && reuses > 0 && (reuses === 1 ? t('reusedNote1') : t('reusedNote', reuses))
                        ].filter(Boolean).join(' ')}
                    </p>
                    {!item.deleted && <button type="button" class="sec" onClick={() => onEdit(true)}>{t('changeIt')}</button>}
                </div>
            )}
            {w && <WalletCards w={w} copy={copy} />}
            {!w && (item.user || password || otp) && (
                <div class="card">
                    {item.user && plain(t('username'), item.user)}
                    {password && <Secret label={t('password')} value={password} copy={copy} rated />}
                    {otp && <OtpLine otp={otp} copy={copy} />}
                </div>
            )}
            {(item.url || notes || (e.times.expires && e.times.expiryTime)) && (
                <div class="card">
                    {item.url && (
                        <Line
                            label={t('website')}
                            actions={
                                <>
                                    {address && <IconButton n="globe" label={t('open')} onClick={() => openUrl(address)} />}
                                    <IconButton n="copy" label={`${t('copy')}: ${t('website')}`} onClick={() => copy(item.url, false)} />
                                </>
                            }
                        >
                            {item.url}
                        </Line>
                    )}
                    {notes && <Line label={t('notes')} stack>{notes}</Line>}
                    {e.times.expires && e.times.expiryTime && <Line label={t('expires')}>{date(e.times.expiryTime)}</Line>}
                </div>
            )}
            {custom.length > 0 && (
                <div class="card">
                    {custom.map(([k, v]) =>
                        typeof v === 'string' ? plain(k, v) : <Secret key={k} label={k} value={V.text(v)} copy={copy} />
                    )}
                </div>
            )}
            {e.binaries.size > 0 && (
                <div class="card">
                    {[...e.binaries].map(([name, a]) => (
                        <Line key={name} label={name} actions={<IconButton n="file" label={`${t('saveFile')}: ${name}`} onClick={() => saveFile(name, a)} />}>
                            {sizeText(V.attachmentSize(a))}
                        </Line>
                    ))}
                </div>
            )}
            <div class="foot">
                <p class="soft">{t('changed', date(e.times.lastModTime))}</p>
                {e.history.length > 0 && <button type="button" class="link" onClick={() => showHistory(true)}>{t('versions', e.history.length)}</button>}
                {!item.deleted && <button type="button" class="link" onClick={onDuplicate}>{t('duplicate')}</button>}
                <button
                    type="button" class="link err"
                    onClick={async () => (await ask(t('askDelete', item.title || t('untitled')), t(forever ? 'askFinal' : 'askBin'), t('delete'))) && onTrash()}
                >
                    {t(forever ? 'deleteForever' : 'delete')}
                </button>
            </div>
            </div></div>
            {history && (
                <History
                    entry={e} copy={copy} onClose={() => showHistory(false)}
                    onRevert={item.deleted ? undefined : async (v) => { if (await ask(t('askVersion'), t('askVersionText'), t('restore'))) { showHistory(false); onRevert(v); } }}
                />
            )}
        </div>
    );
}

const LABELS: Record<string, Key> = { Title: 'name', UserName: 'username', Password: 'password', URL: 'website', Notes: 'notes', otp: 'otp', attachments: 'attachments' };

function History({ entry, copy, onClose, onRevert }: { entry: V.Entry; copy: Copy; onClose: () => void; onRevert?: (v: V.Entry) => void }) {
    const [all] = useState(() => V.versions(entry));
    const [at, setAt] = useState(0);
    const label = (name: string) => (LABELS[name] ? t(LABELS[name]) : name);
    const v = all[at];
    return (
        <Dialog label={t('versionsTitle')} cls="hist" onClose={onClose}>
            <h2>{t('versionsTitle')}</h2>
            <div class="rows">
                {all.map((h, n) => {
                    // What the next change replaced.
                    const changed = V.differences(h, all[n - 1] ?? entry).map(label).join(', ');
                    return (
                        <button type="button" class="row" key={n} aria-current={n === at} onClick={() => setAt(n)}>
                            <Icon n="clock" />
                            <div><b>{dateTime(h.times.lastModTime)}</b><small>{changed ? t('changedLater', changed) : t('sameAsLater')}</small></div>
                        </button>
                    );
                })}
            </div>
            <div class="card" key={at}>
                {[...v.fields].filter(([, x]) => V.text(x)).map(([k, x]) =>
                    typeof x !== 'string' || k === 'otp' || k === 'Password'
                        ? <Secret key={k} label={label(k)} value={V.text(x)} copy={copy} />
                        : <Line key={k} label={label(k)} stack={k === 'Notes'} actions={<IconButton n="copy" label={`${t('copy')}: ${label(k)}`} onClick={() => copy(x, false)} />}>{x}</Line>
                )}
                {v.binaries.size > 0 && <Line label={t('attachments')} stack>{[...v.binaries.keys()].join('\n')}</Line>}
            </div>
            <div class="btns">
                <button type="button" class="sec" onClick={onClose}>{t('close')}</button>
                {onRevert && <button type="button" class="pri" onClick={() => onRevert(v)}>{t('useVersion')}</button>}
            </div>
        </Dialog>
    );
}

const FIELDS: [keyof V.Fields, Key][] = [['Title', 'name'], ['UserName', 'username'], ['Password', 'password']];
const LOGIN_ONLY = ['UserName', 'Password', 'URL', 'otp'];

function Form({ db, item, isNew, onEdit, onSave, commit, dirty }: DetailProps) {
    const [start] = useState(() => ({
        values: Object.fromEntries(
            ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'].map((f) => [f, V.field(item.entry, f)])
        ) as V.Fields,
        groupId: item.groupId,
        tags: item.entry.tags.join(', '),
        color: item.entry.bgColor ?? '',
        expires: item.entry.times.expires && item.entry.times.expiryTime ? day(item.entry.times.expiryTime) : ''
    }));
    const [draft, set] = useState(start);
    const [startExtras] = useState(() => V.extras(item.entry));
    const [extras, setExtras] = useState(startExtras);
    // A new entry can be made a wallet. An existing one keeps its kind.
    const [kind, setKind] = useState<'login' | 'wallet'>(() => (V.isWallet(item.entry) ? 'wallet' : 'login'));
    const isWallet = kind === 'wallet';
    const [startWallet] = useState(() => (V.isWallet(item.entry) ? V.wallet(item.entry) : { app: '', phrase: '', passphrase: '', keys: [blankKey()] }));
    const [wallet, setWallet] = useState(startWallet);
    const newWallet = isWallet && JSON.stringify(wallet) !== JSON.stringify(startWallet);
    const [startFiles] = useState(() => [...item.entry.binaries]);
    const [files, setFiles] = useState(startFiles);
    const first = useRef<HTMLInputElement>(null);
    const [shown, show] = useState({ Password: false, otp: false });
    const eye = (k: 'Password' | 'otp') => <IconButton n={shown[k] ? 'hide' : 'eye'} label={t(shown[k] ? 'hide' : 'show')} onClick={() => show({ ...shown, [k]: !shown[k] })} />;
    useEffect(() => first.current?.focus(), []);
    const v = draft.values;
    const change = (k: keyof V.Fields) => (e: { currentTarget: { value: string } }) =>
        set({ ...draft, values: { ...v, [k]: e.currentTarget.value } });
    const badOtp = v.otp !== '' && !O.parse(v.otp);
    const picker = useRef<HTMLInputElement>(null);
    const [noQr, setNoQr] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [generating, setGenerating] = useState(false);
    const qr = async (picture?: Blob | (() => Promise<string | null>)) => {
        if (!picture) return;
        const text = await (picture instanceof Blob ? readQr(picture) : picture()).catch(() => null);
        const ok = !!text && /^otpauth:/i.test(text) && !!O.parse(text);
        setNoQr(!ok);
        if (ok) set((d) => ({ ...d, values: { ...d.values, otp: text } }));
    };
    // When locking, a half-typed code secret must not cost the rest of the form.
    const badNames = V.badExtras(extras, isWallet);
    const newExtras = JSON.stringify(extras) !== JSON.stringify(startExtras);
    const newFiles = files.length !== startFiles.length || files.some(([n, a], i) => startFiles[i][0] !== n || startFiles[i][1] !== a);
    const setExtra = (i: number, x: Partial<V.Extra>) => setExtras(extras.map((y, j) => (j === i ? { ...y, ...x } : y)));
    const [fileError, setFileError] = useState('');
    const addFile = async (file: string, data: ArrayBuffer) => {
        if (data.byteLength > MAX_FILE) throw new V.VaultError('file-too-large');
        const a = await V.newAttachment(db, data);
        setFiles((list) => {
            // Two attachments cannot share a name.
            let name = file;
            for (let n = 2; list.some(([x]) => x === name); n++) name = file.replace(/(\.[^.]*)?$/, ` (${n})$1`);
            return [...list, [name, a]];
        });
    };
    const attach = async (pick: () => Promise<void>) => {
        setFileError('');
        try {
            await pick();
        } catch (e) {
            setFileError(errorText(codeOf(e)));
        }
    };
    // When locking, a half-typed code secret or a nameless field must not cost the rest of the form.
    const submit = (skip?: string, skipExtras = false) =>
        onSave({
            values: Object.fromEntries(
                Object.entries(v).filter(
                    // A wallet has no user name, password, website or code. A user name or password would make it a login.
                    ([k, x]) => k !== skip && !(isWallet && LOGIN_ONLY.includes(k)) && (isNew || x !== start.values[k as keyof V.Fields])
                )
            ),
            wallet: isWallet && (isNew || newWallet) ? wallet : undefined,
            groupId: isNew || draft.groupId !== start.groupId ? draft.groupId : undefined,
            tags: isNew || draft.tags !== start.tags ? draft.tags.split(',') : undefined,
            color: draft.color !== start.color ? draft.color : undefined,
            // The end of the chosen day, so a login expires after it rather than on it.
            expires: draft.expires !== start.expires ? (draft.expires ? new Date(`${draft.expires}T23:59:59`) : null) : undefined,
            extras: newExtras && !skipExtras ? extras : undefined,
            files: newFiles ? new Map(files) : undefined
        });
    dirty.current = JSON.stringify(draft) !== JSON.stringify(start) || newExtras || newFiles || newWallet;
    commit.current = dirty.current ? () => submit(badOtp ? 'otp' : undefined, badNames) : null;
    useEffect(() => () => { commit.current = null; dirty.current = false; }, []);
    const root = db.getDefaultGroup();

    return (
        <form
            class="pane"
            autocomplete="off"
            onSubmit={(e) => {
                e.preventDefault();
                if (!badOtp && !badNames) submit();
            }}
            // Escape in a dialog on top, such as the generator, closes only that dialog.
            onKeyDown={(e) => e.key === 'Escape' && !(e.target as Element).closest('dialog') && onEdit(false)}
            onDragOver={(e) => e.dataTransfer?.types.includes('Files') && e.preventDefault()}
            onDrop={(e) => {
                const dropped = [...(e.dataTransfer?.files ?? [])];
                if (!dropped.length) return;
                e.preventDefault();
                attach(async () => {
                    for (const f of dropped) {
                        // Checked before reading, so a huge file is never loaded.
                        if (f.size > MAX_FILE) throw new V.VaultError('file-too-large');
                        await addFile(f.name, await f.arrayBuffer());
                    }
                });
            }}
            onPaste={(e) => {
                // A pasted screenshot of a QR code fills in the code secret, as in KeeWeb.
                const picture = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
                if (picture) {
                    e.preventDefault();
                    qr(picture);
                } else if (!phone && !e.clipboardData?.types.length) {
                    // The Linux web view hands the page an empty paste for a picture: the app reads the clipboard itself.
                    e.preventDefault();
                    api.clipboardImage().then((p) => {
                        if (p) qr(() => readQrPixels(new Uint8ClampedArray(V.fromB64(p.data)), p.width, p.height));
                    }, () => undefined);
                }
            }}
        >
            <Bar>
                <div />
                <button type="button" class="sec" onClick={() => onEdit(false)}>{t('cancel')}</button>
                <button class="pri" disabled={badOtp || badNames}>{t('save')}</button>
            </Bar>
            <div class="scroll"><div class="in">
            <header class="hd">
                <Tile title={v.Title} color={draft.color || undefined} wallet={isWallet} />
                <div><h2>{v.Title || t(isNew ? (isWallet ? 'wNew' : 'newLogin') : 'untitled')}</h2></div>
            </header>
            {isNew && (
                <div class="seg" role="radiogroup" aria-label={t('kindLabel')}>
                    {(['login', 'wallet'] as const).map((k) => (
                        <button type="button" key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>{t(k === 'login' ? 'kLogin' : 'kWallet')}</button>
                    ))}
                </div>
            )}
            <div class="card">
                {(isWallet ? FIELDS.slice(0, 1) : FIELDS).map(([k, label]) => (
                    <div class="f" key={k}>
                        <div>
                            <label class="l" for={k}>{t(label)}</label>
                            <input id={k} type={(k === 'Password' && !shown.Password ? 'password' : 'text') as 'text'} autocomplete="off" autocapitalize={k === 'Title' ? undefined : 'none'} ref={k === 'Title' ? first : undefined} class={k === 'Password' ? 'mono' : ''} value={v[k]} onInput={change(k)} spellcheck={false} />
                            {k === 'Password' && v.Password && <Strength value={v.Password} />}
                        </div>
                        {k === 'Password' && eye(k)}
                        {k === 'Password' && (
                            <IconButton
                                n="dice" label={t('generate')}
                                onClick={() => setGenerating(true)}
                            />
                        )}
                    </div>
                ))}
            </div>
            {isWallet && <WalletFields db={db} w={wallet} onChange={setWallet} />}
            <div class="card">
                {!isWallet && <>
                <div class="f"><div><label class="l" for="URL">{t('website')}</label><input id="URL" autocapitalize="none" value={v.URL} onInput={change('URL')} spellcheck={false} /></div></div>
                <div class="f">
                    <div>
                        <label class="l" for="otp">{t('otpSecret')}</label>
                        <input id="otp" type={(shown.otp ? 'text' : 'password') as 'text'} autocomplete="off" autocapitalize="none" class="mono" value={v.otp} placeholder={t('otpHint')} onInput={change('otp')} spellcheck={false} />
                        {badOtp && <p class="err">{t('otpBad')}</p>}
                        {noQr && <p class="err" role="alert">{t('qrNone')}</p>}
                    </div>
                    {v.otp && eye('otp')}
                    {phone && <IconButton n="camera" label={t('scanCamera')} onClick={() => setScanning(true)} />}
                    <IconButton n="qr" label={t('scanQr')} onClick={() => picker.current?.click()} />
                    <input
                        ref={picker} type="file" accept="image/*" hidden
                        onChange={(e) => { qr(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }}
                    />
                </div>
                </>}
                <div class="f">
                    <div>
                        <label class="l" for="group">{t('group')}</label>
                        <select id="group" value={draft.groupId} onChange={(e) => set({ ...draft, groupId: e.currentTarget.value })}>
                            <option value={root.uuid.id}>{t('noGroup')}</option>
                            {V.groups(db).map((g) => <option value={g.id} key={g.id}>{'\u2003'.repeat(g.depth) + g.name}</option>)}
                        </select>
                    </div>
                </div>
                <div class="f stack"><div><label class="l" for="Notes">{t('notes')}</label><textarea id="Notes" value={v.Notes} onInput={change('Notes')} /></div></div>
            </div>
            {generating && (
                <Generator
                    onClose={() => setGenerating(false)}
                    onUse={(p) => { set((d) => ({ ...d, values: { ...d.values, Password: p } })); setGenerating(false); }}
                />
            )}
            {scanning && (
                <Scanner
                    onClose={() => setScanning(false)}
                    accept={(text) => {
                        if (!/^otpauth:/i.test(text) || !O.parse(text)) return false;
                        set((d) => ({ ...d, values: { ...d.values, otp: text } }));
                        setNoQr(false);
                        setScanning(false);
                        return true;
                    }}
                />
            )}
            <div class="card">
                <div class="f">
                    <div>
                        <label class="l" for="tags">{t('tags')}</label>
                        <input id="tags" value={draft.tags} placeholder={t('tagsHint')} onInput={(e) => set({ ...draft, tags: e.currentTarget.value })} spellcheck={false} />
                    </div>
                </div>
                <div class="f">
                    <div>
                        <span class="l" id="color">{t('color')}</span>
                        <div class="swatches" role="radiogroup" aria-labelledby="color">
                            {['', ...V.COLORS].map((c, n) => (
                                <button
                                    type="button" key={c} role="radio" aria-checked={draft.color.toLowerCase() === c} style={c ? { background: c } : undefined}
                                    aria-label={t((['noColor', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const)[n])}
                                    title={t((['noColor', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const)[n])}
                                    onClick={() => set({ ...draft, color: c })}
                                />
                            ))}
                        </div>
                    </div>
                </div>
                <div class="f">
                    <div>
                        <label class="l" for="expires">{t('expires')}</label>
                        <input id="expires" type="date" value={draft.expires} onInput={(e) => set({ ...draft, expires: e.currentTarget.value })} />
                    </div>
                    {draft.expires && <IconButton n="close" label={t('never')} onClick={() => set({ ...draft, expires: '' })} />}
                </div>
            </div>
            <div class="card">
                {extras.map((x, i) => (
                    <div class="f x" key={i}>
                        <div>
                            <input class="l" aria-label={t('fieldName')} placeholder={t('fieldName')} value={x.name} onInput={(e) => setExtra(i, { name: e.currentTarget.value })} spellcheck={false} />
                            <input
                                type={(x.secret ? 'password' : 'text') as 'text'} autocomplete="off" aria-label={x.name || t('fieldValue')} placeholder={t('fieldValue')}
                                value={x.value} onInput={(e) => setExtra(i, { value: e.currentTarget.value })} spellcheck={false}
                            />
                        </div>
                        <label class="chk"><input type="checkbox" checked={x.secret} onChange={(e) => setExtra(i, { secret: e.currentTarget.checked })} />{t('hidden')}</label>
                        <IconButton n="close" label={t('removeField')} onClick={() => setExtras(extras.filter((_, j) => j !== i))} />
                    </div>
                ))}
                {badNames && <p class="err f">{t('fieldNameBad')}</p>}
                <div class="f"><button type="button" class="link" onClick={() => setExtras([...extras, { name: '', value: '', secret: false }])}><Icon n="plus" />{t('addField')}</button></div>
            </div>
            <div class="card">
                {files.map(([name, a]) => (
                    <div class="f" key={name}>
                        <div><span class="l">{name}</span><span class="v">{sizeText(V.attachmentSize(a))}</span></div>
                        <IconButton n="close" label={t('removeFile', name)} onClick={() => setFiles(files.filter(([n]) => n !== name))} />
                    </div>
                ))}
                {fileError && <p class="err f" role="alert">{fileError}</p>}
                <div class="f">
                    <button
                        type="button" class="link"
                        onClick={() => attach(async () => { const f = await api.pickFile(); if (f) await addFile(f.name, V.fromB64(f.data)); })}
                    >
                        <Icon n="file" />{t('attachFile')}
                    </button>
                </div>
                <p class="soft f">{t('attachmentsNote')}{!phone && ` ${t('dropHint')}`}</p>
            </div>
            </div></div>
        </form>
    );
}

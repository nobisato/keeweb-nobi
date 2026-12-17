import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import * as O from '../core/otp';
import * as V from '../core/vault';
import { date, dateTime, t, type Key } from '../i18n';
import { ask, Bar, Dialog, Icon, IconButton, Password, Strength, Tile } from './parts';

const KNOWN = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp', 'TOTP Seed', 'TOTP Settings']);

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

/** Only what the user changed, so that a save cannot undo changes merged in from another device. */
export interface Draft {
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

function View({ db, item, copy, openUrl, onEdit, onTrash, onRevert, onRestore, onBack }: DetailProps) {
    const e = item.entry;
    const password = V.field(e, 'Password');
    const notes = V.field(e, 'Notes');
    const modified = e.times.lastModTime?.getTime();
    const [otp, setOtp] = useState<O.Otp | null>(null);
    const [history, showHistory] = useState(false);
    const forever = V.isFinal(db, item);
    useEffect(() => setOtp(O.ofEntry(e)), [e, modified]);
    const custom = [...e.fields].filter(([k]) => !KNOWN.has(k) && !k.startsWith('TimeOtp-'));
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
                {item.deleted
                    ? <button type="button" class="sec" onClick={onRestore}>{t('restore')}</button>
                    : <button type="button" class="sec" onClick={() => onEdit(true)}>{t('edit')}</button>}
            </Bar>
            <div class="scroll"><div class="in">
            <header class="hd">
                <Tile title={item.title} />
                <div>
                    <h2>{item.title || t('untitled')}</h2>
                    <p class="soft">{item.groupName}</p>
                </div>
            </header>
            {item.weak && (
                <div class="alert">
                    <Icon n="alert" />
                    <p>{t('weakNote')}</p>
                    <button type="button" class="sec" onClick={() => onEdit(true)}>{t('changeIt')}</button>
                </div>
            )}
            {(item.user || password || otp) && (
                <div class="card">
                    {item.user && plain(t('username'), item.user)}
                    {password && <Secret label={t('password')} value={password} copy={copy} rated />}
                    {otp && <OtpLine otp={otp} copy={copy} />}
                </div>
            )}
            {(item.url || notes) && (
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
                    <Line label={t('attachments')} stack>
                        {[...e.binaries.keys()].join('\n')}
                        <p class="soft">{t('attachmentsNote')}</p>
                    </Line>
                </div>
            )}
            <div class="foot">
                <p class="soft">{t('changed', date(e.times.lastModTime))}</p>
                {e.history.length > 0 && <button type="button" class="link" onClick={() => showHistory(true)}>{t('versions', e.history.length)}</button>}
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

function Form({ db, item, isNew, onEdit, onSave, commit, dirty }: DetailProps) {
    const [start] = useState(() => ({
        values: Object.fromEntries(
            ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'].map((f) => [f, V.field(item.entry, f)])
        ) as V.Fields,
        groupId: item.groupId
    }));
    const [draft, set] = useState(start);
    const first = useRef<HTMLInputElement>(null);
    const [shown, show] = useState({ Password: false, otp: false });
    const eye = (k: 'Password' | 'otp') => <IconButton n={shown[k] ? 'hide' : 'eye'} label={t(shown[k] ? 'hide' : 'show')} onClick={() => show({ ...shown, [k]: !shown[k] })} />;
    useEffect(() => first.current?.focus(), []);
    const v = draft.values;
    const change = (k: keyof V.Fields) => (e: { currentTarget: { value: string } }) =>
        set({ ...draft, values: { ...v, [k]: e.currentTarget.value } });
    const badOtp = v.otp !== '' && !O.parse(v.otp);
    // When locking, a half-typed code secret must not cost the rest of the form.
    const submit = (skip?: string) =>
        onSave({
            values: Object.fromEntries(
                Object.entries(v).filter(([k, x]) => k !== skip && (isNew || x !== start.values[k as keyof V.Fields]))
            ),
            groupId: isNew || draft.groupId !== start.groupId ? draft.groupId : undefined
        });
    dirty.current = JSON.stringify(draft) !== JSON.stringify(start);
    commit.current = dirty.current ? () => submit(badOtp ? 'otp' : undefined) : null;
    useEffect(() => () => { commit.current = null; dirty.current = false; }, []);
    const root = db.getDefaultGroup();

    return (
        <form
            class="pane"
            autocomplete="off"
            onSubmit={(e) => {
                e.preventDefault();
                if (!badOtp) submit();
            }}
            onKeyDown={(e) => e.key === 'Escape' && onEdit(false)}
        >
            <Bar>
                <div />
                <button type="button" class="sec" onClick={() => onEdit(false)}>{t('cancel')}</button>
                <button class="pri" disabled={badOtp}>{t('save')}</button>
            </Bar>
            <div class="scroll"><div class="in">
            <header class="hd">
                <Tile title={v.Title} />
                <div><h2>{v.Title || t(isNew ? 'newLogin' : 'untitled')}</h2></div>
            </header>
            <div class="card">
                {FIELDS.map(([k, label]) => (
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
                                onClick={() => set({ ...draft, values: { ...v, Password: V.generate({ length: 20, digits: true, symbols: true }) } })}
                            />
                        )}
                    </div>
                ))}
            </div>
            <div class="card">
                <div class="f"><div><label class="l" for="URL">{t('website')}</label><input id="URL" autocapitalize="none" value={v.URL} onInput={change('URL')} spellcheck={false} /></div></div>
                <div class="f">
                    <div>
                        <label class="l" for="otp">{t('otpSecret')}</label>
                        <input id="otp" type={(shown.otp ? 'text' : 'password') as 'text'} autocomplete="off" autocapitalize="none" class="mono" value={v.otp} placeholder={t('otpHint')} onInput={change('otp')} spellcheck={false} />
                        {badOtp && <p class="err">{t('otpBad')}</p>}
                    </div>
                    {v.otp && eye('otp')}
                </div>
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
            </div></div>
        </form>
    );
}

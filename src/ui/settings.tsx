import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, type CloudStatus, type Finger, type Provider, type Settings } from '../api';
import { codeOf, type Session } from '../core/session';
import { importRows, parseCsv } from '../core/csv';
import { fromB64, importLogins, keyOf, newKeyFile, toB64 } from '../core/vault';
import { date, errorText, t } from '../i18n';
import { phone } from '../phone';
import { ask, Bar, Dialog, Icon, Switch, type IconName } from './parts';
import { NewPassword } from './unlock';

const Line = (p: { n: IconName; color: string; title: string; note?: string; children?: ComponentChildren }) => (
    <div class="s">
        <em style={{ '--c': p.color }}><Icon n={p.n} /></em>
        <div>{p.title}{p.note && <small>{p.note}</small>}</div>
        {p.children}
    </div>
);

export function SettingsPage(p: { value: Settings; session: Session; onChange: (s: Settings) => void; toast: (m: string) => void; name: string; onCopy: () => void }) {
    const [cloud, setCloud] = useState<CloudStatus[]>([]);
    const [busy, setBusy] = useState(false);
    const [joining, setJoining] = useState<Provider | null>(null);
    const [changing, setChanging] = useState(false);
    useEffect(() => {
        api.cloudStatus().then(setCloud, () => {});
        loadFinger();
    }, []);

    const [finger, setFinger] = useState<Finger | null>(null);
    const loadFinger = async () => phone && setFinger(await api.finger(p.session.id));
    const useFinger = async (on: boolean) => {
        try {
            await (on ? api.fingerSave(p.session.id, keyOf(p.session.db.credentials), t('fingerOn', p.name), t('cancel')) : api.fingerForget(p.session.id));
        } catch (e) {
            if (codeOf(e) !== 'cancelled') p.toast(errorText(codeOf(e)));
        }
        await loadFinger();
    };

    // Dialogs of the system can stay open while the vault locks. After one, nothing must touch a locked vault.
    const live = useRef(true);
    useEffect(() => () => void (live.current = false), []);

    const [hasKeyFile, setHasKeyFile] = useState(p.session.hasKeyFile);
    const keyFile = async () => {
        const on = !hasKeyFile;
        if (!(await (on ? ask(t('askKeyFile'), t('askKeyFileText'), t('createKeyFile')) : ask(t('askNoKeyFile'), t('askNoKeyFileText'), t('remove'))))) return;
        setBusy(true);
        try {
            const file = on ? await newKeyFile() : null;
            // The file is saved first: a vault that needs a file nobody kept could never be opened again.
            if (file && !(await api.saveKeyFile(p.name.replace(/\.kdbx$/i, '') + '.keyx', toB64(file)))) return;
            if (!live.current) return;
            await p.session.setKeyFile(file);
            setHasKeyFile(on);
            p.toast(`${t(on ? 'keyFileAdded' : 'keyFileRemoved')} ${t('keyFileOld')}`);
            // What is stored opens the vault the old way only.
            if (finger?.saved) await useFinger(true);
        } catch (e) {
            p.toast(errorText(codeOf(e)));
        } finally {
            setBusy(false);
        }
    };

    const importCsv = async () => {
        try {
            const f = await api.pickFile();
            if (!f || !live.current) return;
            const list = importRows(parseCsv(new TextDecoder().decode(fromB64(f.data))));
            if (!list.length) return p.toast(t('csvEmpty'));
            if (!(await ask(t('askImport', list.length), t('askImportText'), t('import'))) || !live.current) return;
            importLogins(p.session.db, t('importedGroup', date(new Date())), list);
            await p.session.save();
            p.toast(t('imported', list.length));
        } catch (e) {
            p.toast(errorText(codeOf(e)));
        }
    };

    const account = async (c: CloudStatus, again = false) => {
        const leave = c.connected && !again;
        if (leave && !(await ask(t('askDisconnect', c.provider === 'onedrive' ? 'OneDrive' : 'Google Drive'), t('askDisconnectText'), t('disconnect')))) return;
        setBusy(true);
        if (!leave) {
            setJoining(c.provider);
            p.toast(t('browser'));
        }
        try {
            await (leave ? api.disconnect(c.provider) : api.connect(c.provider));
            setCloud(await api.cloudStatus());
            if (!leave) p.session.refresh();
        } catch (e) {
            p.toast(errorText(codeOf(e)));
        }
        setJoining(null);
        setBusy(false);
    };

    const select = <K extends keyof Settings>(k: K, options: [Settings[K], string][], label: string) => (
        <select
            aria-label={label}
            value={String(p.value[k])}
            onChange={(e) => p.onChange({ ...p.value, [k]: options.find(([v]) => String(v) === e.currentTarget.value)![0] })}
        >
            {options.map(([v, name]) => <option value={String(v)} key={String(v)}>{name}</option>)}
        </select>
    );

    return (
        <section class="set">
            <Bar><div><b>{t('settings')}</b></div></Bar>
            <div class="scroll"><div class="in">
                <h3>{t('sync')}</h3>
                <div class="card">
                    {cloud.map((c) => (
                        <Line
                            key={c.provider} n="cloud" color={c.provider === 'onedrive' ? '#0a7bdc' : '#1e8e3e'} title={c.provider === 'onedrive' ? 'OneDrive' : 'Google Drive'}
                            note={!c.configured ? t('notConfigured') : `${t(c.connected ? 'connected' : 'notConnected')}. ${t(c.provider === 'onedrive' ? 'oneDriveScope' : 'gDriveScope')}`}
                        >
                            {joining === c.provider ? (
                                <button type="button" class="sec" onClick={() => api.cancelSignIn()}>{t('cancel')}</button>
                            ) : c.configured && (
                                <>
                                    {c.connected && p.session.error === 'auth' && <button type="button" class="pri" disabled={busy} onClick={() => account(c, true)}>{t('signInAgain')}</button>}
                                    <button type="button" class="sec" disabled={busy} onClick={() => account(c)}>{t(c.connected ? 'disconnect' : 'connect')}</button>
                                </>
                            )}
                        </Line>
                    ))}
                    <Line n="file" color="#7c7c85" title={t('saveCopy')} note={t('backupNote')}>
                        <button type="button" class="sec" onClick={p.onCopy}>{t('save')}</button>
                    </Line>
                    <Line n="plus" color="#1f8f43" title={t('importCsv')} note={t('importNote')}>
                        <button type="button" class="sec" onClick={importCsv}>{t('import')}</button>
                    </Line>
                </div>
                <h3>{t('security')}</h3>
                <div class="card">
                    <Line n="clock" color="#e0533d" title={t('lockIdle')}>
                        {select('lockMinutes', [1, 5, 15, 30, 0].map((m) => [m, m ? t('minutes', m) : t('never')]), t('lockIdle'))}
                    </Line>
                    <Line n="copy" color="#c2700a" title={t('clearClipboard')}>
                        {select('clipboardSeconds', [10, 30, 60, 0].map((s) => [s, s ? t('seconds', s) : t('never')]), t('clearClipboard'))}
                    </Line>
                    <Line n="lock" color="#4b4ba8" title={t('lockScreen')}>
                        <Switch label={t('lockScreen')} on={p.value.lockWithScreen} onChange={(on) => p.onChange({ ...p.value, lockWithScreen: on })} />
                    </Line>
                    {finger && finger.can !== 'no' && (
                        <Line n="finger" color="#1e8e3e" title={t('finger')} note={t(finger.can === 'ready' ? 'fingerNote' : 'fingerNone')}>
                            {finger.can === 'ready' && <Switch label={t('finger')} on={finger.saved} onChange={useFinger} />}
                        </Line>
                    )}
                    <Line n="key" color="#7c7c85" title={t('changePassword')}>
                        <button type="button" class="sec" onClick={() => setChanging(true)}>{t('change')}</button>
                    </Line>
                    <Line n="file" color="#4b4ba8" title={t('keyFileTitle')} note={t(hasKeyFile ? 'keyFileOn' : 'keyFileOff')}>
                        <button type="button" class="sec" disabled={busy} onClick={keyFile}>{t(hasKeyFile ? 'remove' : 'add')}</button>
                    </Line>
                </div>
                <h3>{t('general')}</h3>
                <div class="card">
                    <Line n="globe" color="#0a66e8" title={t('language')}>{select('language', [['en', 'English'], ['vi', 'Tiếng Việt']], t('language'))}</Line>
                    <Line n="eye" color="#3c3c43" title={t('theme')}>
                        {select('theme', [['system', t('themeSystem')], ['light', t('themeLight')], ['dark', t('themeDark')]], t('theme'))}
                    </Line>
                </div>
                <p class="soft">{t('about')}</p>
            </div></div>
            {changing && (
                <Dialog label={t('changePassword')} onClose={() => setChanging(false)}>
                    <h2>{t('changePassword')}</h2>
                    <p class="soft">{t('createText')}</p>
                    <NewPassword
                        submit={t('change')}
                        onClose={() => setChanging(false)}
                        onSubmit={async (password) => {
                            await p.session.changePassword(password);
                            setChanging(false);
                            p.toast(t('passwordChanged'));
                            // What is stored opens the vault with the old password only.
                            if (finger?.saved) await useFinger(true);
                        }}
                    />
                </Dialog>
            )}
        </section>
    );
}

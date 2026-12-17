import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, type CloudStatus, type Settings } from '../api';
import { codeOf, type Session } from '../core/session';
import { errorText, t } from '../i18n';
import { Bar, Dialog, Icon, Switch, type IconName } from './parts';
import { NewPassword } from './unlock';

const Line = (p: { n: IconName; color: string; title: string; note?: string; children?: ComponentChildren }) => (
    <div class="s">
        <em style={{ '--c': p.color }}><Icon n={p.n} /></em>
        <div>{p.title}{p.note && <small>{p.note}</small>}</div>
        {p.children}
    </div>
);

export function SettingsPage(p: { value: Settings; session: Session; onChange: (s: Settings) => void; toast: (m: string) => void }) {
    const [cloud, setCloud] = useState<CloudStatus[]>([]);
    const [busy, setBusy] = useState(false);
    const [changing, setChanging] = useState(false);
    useEffect(() => {
        api.cloudStatus().then(setCloud, () => {});
    }, []);

    const account = async (c: CloudStatus) => {
        setBusy(true);
        if (!c.connected) p.toast(t('browser'));
        try {
            await (c.connected ? api.disconnect(c.provider) : api.connect(c.provider));
            setCloud(await api.cloudStatus());
            if (!c.connected) p.session.refresh();
        } catch (e) {
            p.toast(errorText(codeOf(e)));
        }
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
                            {c.configured && <button type="button" class="sec" disabled={busy} onClick={() => account(c)}>{t(c.connected ? 'disconnect' : 'connect')}</button>}
                        </Line>
                    ))}
                    <Line n="file" color="#7c7c85" title={t('backupNote')} />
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
                    <Line n="key" color="#7c7c85" title={t('changePassword')}>
                        <button type="button" class="sec" onClick={() => setChanging(true)}>{t('change')}</button>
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
                        }}
                    />
                </Dialog>
            )}
        </section>
    );
}

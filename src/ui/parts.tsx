import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { atRisk, fold, generate, KINDS, passphrase, strength, type Item } from '../core/vault';
import { t } from '../i18n';
import { useBack } from '../phone';

const eye = 'M2.5 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z';
const paths = {
    search: 'M4 11a7 7 0 1 0 14 0 7 7 0 1 0-14 0M20 20l-4-4',
    plus: 'M12 5v14M5 12h14',
    grid: 'M4 5.500A1.500 1.500 0 0 1 5.500 4H9v6H4zM15 4h3.500A1.500 1.500 0 0 1 20 5.500V10h-5zM4 15h5v5H5.500A1.500 1.500 0 0 1 4 18.500zM15 15h5v3.500a1.500 1.500 0 0 1-1.500 1.500H15z',
    folder: 'M3.500 7A2 2 0 0 1 5.500 5H9l2 2.500h7.500a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
    alert: 'M12 4 2.500 20h19zM12 10v4M12 17v.01',
    check: 'm5 12 5 5 9-10',
    gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    lock: 'M7.500 11h9A2.500 2.500 0 0 1 19 13.500V18a2.500 2.500 0 0 1-2.500 2.500h-9A2.500 2.500 0 0 1 5 18v-4.500A2.500 2.500 0 0 1 7.500 11zM8 11V8a4 4 0 0 1 8 0v3',
    copy: 'M11.500 9h6a2.500 2.500 0 0 1 2.500 2.500v6a2.500 2.500 0 0 1-2.500 2.500h-6A2.500 2.500 0 0 1 9 17.500v-6A2.500 2.500 0 0 1 11.500 9zM5 15V6.500A2.500 2.500 0 0 1 7.500 4H15',
    eye: eye + 'M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    hide: eye + 'M4 4l16 16',
    edit: 'M4 20l1-4L16 5l3 3L8 19z',
    back: 'm14 6-6 6 6 6',
    next: 'M5 12h14M13 6l6 6-6 6',
    cloud: 'M7 18.500a4.500 4.500 0 0 1-.5-9 6 6 0 0 1 11.500 1.500 3.800 3.800 0 0 1-.5 7.500z',
    clock: 'M3.500 12a8.500 8.500 0 1 0 17 0 8.500 8.500 0 1 0-17 0M12 7.500V12l3 2',
    sync: 'M19.500 10A8 8 0 0 0 5.300 7.500L3.500 9.500M3.500 4.500v5h5M4.500 14a8 8 0 0 0 14.200 2.500l1.800-2M20.500 19.500v-5h-5',
    dice: 'M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4zM9 9v.01M15 15v.01M15 9v.01M9 15v.01',
    globe: 'M3.500 12a8.500 8.500 0 1 0 17 0 8.500 8.500 0 1 0-17 0M3.500 12h17M12 3.500c5 5 5 12 0 17M12 3.500c-5 5-5 12 0 17',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
    key: 'M4 15a4 4 0 1 0 8 0 4 4 0 1 0-8 0M11 12l8-8M16 7l3 3',
    file: 'M6 3.500h8l4 4v13H6zM14 3.500v4h4',
    close: 'M6 6l12 12M18 6 6 18',
    finger: 'M6 18c.9-1.700 1.300-3.700 1.300-6a4.700 4.700 0 0 1 9.400 0c0 2.400-.2 4.400-.8 6.300M12 12c0 3.400-.6 6.200-2 8.600M4 15c.2-1 .3-1.900.3-3a7.700 7.700 0 0 1 11.500-6.700M18.300 7.600a7.700 7.700 0 0 1 1.400 4.400c0 1.500-.1 2.900-.3 4.200M13.600 20.500c.4-.8.6-1.500.8-2.300',
    menu: 'M4 7h16M4 12h16M4 17h16',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h2',
    pin: 'M9 4h6M10 4v5l-3 4h10l-3-4V4M12 13v7',
    tag: 'M4 4h7l9 9-7 7-9-9zM8 8v.01',
    dup: 'M8 8h11v11H8zM5 16V5h11',
    camera: 'M4 8.500A1.500 1.500 0 0 1 5.500 7H8l1.500-2h5L16 7h2.500A1.500 1.500 0 0 1 20 8.500v9a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500zM9 13a3 3 0 1 0 6 0 3 3 0 1 0-6 0'
};
export type IconName = keyof typeof paths;

export const Icon = ({ n }: { n: IconName }) => (
    <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
        <path d={paths[n]} />
    </svg>
);

export const IconButton = (p: { n: IconName; label: string; onClick: () => void; cls?: string }) => (
    <button type="button" class={`ib ${p.cls ?? ''}`} aria-label={p.label} title={p.label} onClick={p.onClick}>
        <Icon n={p.n} />
    </button>
);

/** Title bar that moves the window. Double-click zooms. */
export const Bar = ({ children }: { children?: ComponentChildren }) => <div class="bar" data-tauri-drag-region>{children}</div>;

/** The close, minimise and zoom buttons of our own window frame. */
export function WindowButtons() {
    useEffect(() => {
        const win = getCurrentWindow();
        const { dataset } = document.documentElement;
        const flag = (k: string, on: boolean) => (on ? (dataset[k] = '') : delete dataset[k]);
        const focus = () => flag('idle', !document.hasFocus());
        const size = () => win.isMaximized().then((m) => flag('full', m), () => {});
        focus();
        size();
        addEventListener('focus', focus);
        addEventListener('blur', focus);
        addEventListener('resize', size);
        return () => {
            removeEventListener('focus', focus);
            removeEventListener('blur', focus);
            removeEventListener('resize', size);
        };
    }, []);
    const button = (label: string, color: string, d: string, act: 'close' | 'minimize' | 'toggleMaximize') => (
        <button type="button" aria-label={label} title={label} onClick={() => getCurrentWindow()[act]()}>
            <i style={{ '--c': color }}><svg viewBox="0 0 10 10" aria-hidden="true"><path d={d} /></svg></i>
        </button>
    );
    return (
        <div class="lights">
            {button(t('close'), '#ff5f57', 'M2.500 2.500l5 5M7.500 2.500l-5 5', 'close')}
            {button(t('minimize'), '#febc2e', 'M1.800 5h6.400', 'minimize')}
            {button(t('zoom'), '#28c840', 'M5 1.800v6.400M1.800 5h6.400', 'toggleMaximize')}
        </div>
    );
}

export const Switch = (p: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) => (
    <button type="button" class="tg" role="switch" aria-checked={p.on} aria-label={p.label} disabled={p.disabled} onClick={() => p.onChange(!p.on)} />
);

export function Tile({ title, color, wallet }: { title: string; color?: string; wallet?: boolean }) {
    let h = 0;
    for (const c of title) h = (h * 31 + c.codePointAt(0)!) % 360;
    return (
        <div class={wallet && !color ? 'tile coin' : 'tile'} style={color ? { background: color } : { '--h': h }} aria-hidden="true">
            {wallet ? '₿' : ([...title.trim()][0] ?? '?').toUpperCase()}
        </div>
    );
}

/** A shown password, with digits and symbols coloured so look-alikes stand out. */
export const Password = ({ value }: { value: string }) => (
    <span class="mono pw">
        {[...value].map((c) => (/\d/.test(c) ? <i>{c}</i> : /[\p{L}\p{M}]/u.test(c) ? c : <u>{c}</u>))}
    </span>
);

export function Strength({ value }: { value: string }) {
    const s = strength(value);
    return (
        <div class="str">
            <progress class={s.level} max={100} value={s.percent} aria-hidden="true" />
            {t(s.level)}
        </div>
    );
}

/** The type a login carries when it is dragged onto a group. */
export const DRAG = 'application/x-keeweb-nobi-entry';

export function Row({ item, current, pinned, onClick }: { item: Item; current: boolean; pinned?: boolean; onClick: () => void }) {
    return (
        <button
            type="button" class="row" aria-current={current} onClick={onClick} draggable
            onDragStart={(e) => { e.dataTransfer!.setData(DRAG, item.id); e.dataTransfer!.effectAllowed = 'move'; }}
        >
            <Tile title={item.title} color={item.color} wallet={item.wallet} />
            <div>
                <b>{item.title || t('untitled')}</b>
                <small>{item.user || t('noUser')}</small>
            </div>
            {pinned && <span class="pinned" title={t('pin')}><Icon n="pin" /></span>}
            {atRisk(item) && <Icon n="alert" />}
        </button>
    );
}

export function Dialog(p: { label: string; cls?: string; onClose: () => void; children: ComponentChildren }) {
    const ref = useRef<HTMLDialogElement>(null);
    useBack(true, p.onClose);
    useEffect(() => {
        ref.current!.showModal();
    }, []);
    return (
        <dialog
            ref={ref}
            class={p.cls}
            aria-label={p.label}
            onClose={p.onClose}
            onMouseDown={(e) => e.target === ref.current && e.offsetX !== undefined && outside(ref.current!, e) && p.onClose()}
        >
            {p.children}
        </dialog>
    );
}

interface Question {
    title: string;
    text: string;
    action: string;
    answer: (yes: boolean) => void;
}
let question: Question | null = null;
let redraw = () => {};

/** Asks before something is deleted or lost. */
export const ask = (title: string, text: string, action: string): Promise<boolean> =>
    new Promise((resolve) => {
        question?.answer(false);
        question = {
            title, text, action,
            answer: (yes) => {
                question = null;
                redraw();
                resolve(yes);
            }
        };
        redraw();
    });

/** Locking counts as a no. */
export const stopAsking = () => question?.answer(false);

/** Shows what `ask` asks. Cancel comes first, so that it has the focus and Enter does no harm. */
export function Questions() {
    const [, draw] = useState({});
    redraw = () => draw({});
    const q = question;
    if (!q) return null;
    return (
        <Dialog key={q.title} label={q.title} cls="ask" onClose={() => q.answer(false)}>
            <h2>{q.title}</h2>
            <p class="soft">{q.text}</p>
            <div class="btns">
                <button type="button" class="sec" onClick={() => q.answer(false)}>{t('cancel')}</button>
                <button type="button" class="pri bad" onClick={() => q.answer(true)}>{q.action}</button>
            </div>
        </Dialog>
    );
}

function outside(el: HTMLElement, e: MouseEvent) {
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

let wordList: string[] | null = null;
// The last choices, kept until the app closes.
let lastGen = { length: 20, upper: true, lower: true, digits: true, symbols: true, brackets: false, similar: false, words: 0 };

/** With `onUse`, it fills in a password instead of copying one. */
export function Generator(p: { onClose: () => void; onCopy?: (password: string) => void; onUse?: (password: string) => void }) {
    const [o, setO] = useState(lastGen);
    const set = (v: typeof lastGen) => setO((lastGen = v));
    const kinds = KINDS.filter((k) => o[k]).length;
    const [round, again] = useState(0);
    const [, loaded] = useState(false);
    useEffect(() => {
        if (o.words && !wordList) import('../assets/words.txt?raw').then((m) => { wordList = m.default.trim().split('\n'); loaded(true); });
    }, [o.words]);
    const value = useMemo(() => (o.words ? (wordList ? passphrase(o.words, wordList) : '') : generate(o)), [o, round, wordList]);
    return (
        <Dialog label={t('generator')} onClose={p.onClose}>
            <h2>{t('generator')}</h2>
            <div class="seg" role="radiogroup" aria-label={t('generator')}>
                {([[0, 'password'], [5, 'passphrase']] as const).map(([w, k]) => (
                    <button type="button" key={k} role="radio" aria-checked={!o.words === !w} onClick={() => set({ ...o, words: w })}>{t(k)}</button>
                ))}
            </div>
            <div class="out">
                <Password value={value} />
            </div>
            <Strength value={value} />
            {o.words ? (
                <label class="opt">
                    {t('words')}
                    <input type="range" min={3} max={10} value={o.words} onInput={(e) => set({ ...o, words: +e.currentTarget.value })} />
                    <b>{o.words}</b>
                </label>
            ) : (
                <>
                    <label class="opt">
                        {t('length')}
                        <input type="range" min={8} max={64} value={o.length} onInput={(e) => set({ ...o, length: +e.currentTarget.value })} />
                        <b>{o.length}</b>
                    </label>
                    {[...KINDS, 'similar' as const].map((k) => (
                        <div class="opt" key={k}>
                            {t(k)}
                            {/* At least one kind of character stays on. */}
                            <Switch label={t(k)} on={o[k]} disabled={k !== 'similar' && o[k] && kinds === 1} onChange={(on) => set({ ...o, [k]: on })} />
                        </div>
                    ))}
                </>
            )}
            <div class="btns">
                <button type="button" class="sec" onClick={() => again(round + 1)}>{t('regenerate')}</button>
                {p.onUse ? (
                    <button type="button" class="pri" disabled={!value} onClick={() => p.onUse!(value)}>{t('useGenerated')}</button>
                ) : (
                    <button type="button" class="pri" onClick={() => p.onCopy?.(value)}>{t('copyPassword')}</button>
                )}
            </div>
        </Dialog>
    );
}

export function QuickFind(p: { items: Item[]; onClose: () => void; onPick: (item: Item) => void }) {
    const [q, setQ] = useState('');
    const [at, setAt] = useState(0);
    const found = p.items.filter((i) => !i.deleted && i.search.includes(fold(q.trim()))).slice(0, 6);
    const key = (e: KeyboardEvent) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) {
            e.preventDefault();
            setAt(Math.max(0, Math.min(found.length - 1, at + step)));
        } else if (e.key === 'Enter' && found[at]) {
            e.preventDefault();
            p.onPick(found[at]);
        }
    };
    return (
        <Dialog label={t('search')} cls="find-dlg" onClose={p.onClose}>
            <label class="srch">
                <Icon n="search" />
                <input
                    autofocus value={q} placeholder={t('search')} aria-label={t('search')} onKeyDown={key}
                    onInput={(e) => { setQ(e.currentTarget.value); setAt(0); }}
                />
            </label>
            <div class="rows">
                {found.map((i, n) => <Row key={i.id} item={i} current={n === at} onClick={() => p.onPick(i)} />)}
                {!found.length && <p class="none">{t('noMatch')}</p>}
            </div>
            <p class="soft">{t('quickHint')}</p>
        </Dialog>
    );
}

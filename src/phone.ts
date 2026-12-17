// What only the Android app needs: room for the system bars, and the back button.
import { useEffect, useRef } from 'preact/hooks';
import { api } from './api';

export const phone = /Android/.test(navigator.userAgent);

const steps: (() => void)[] = [];

/** While `on`, the back button runs `f`. The newest step goes first. */
export function useBack(on: boolean, f: () => void) {
    const latest = useRef(f);
    latest.current = f;
    useEffect(() => {
        if (!on) return;
        const step = () => latest.current();
        steps.push(step);
        return () => void steps.splice(steps.indexOf(step), 1);
    }, [on]);
}

export function startPhone() {
    const root = document.documentElement;
    root.dataset.phone = '';
    const fit = async () => {
        for (const [side, size] of Object.entries(await api.insets())) root.style.setProperty(`--${side}`, `${size}px`);
    };
    // Also runs when the keyboard opens or the phone turns.
    addEventListener('resize', fit);
    api.onBack(() => (steps.at(-1) ?? api.leave)());
    return fit();
}

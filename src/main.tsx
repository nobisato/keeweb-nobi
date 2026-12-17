import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { render } from 'preact';
import { api } from './api';
import { fromB64, setArgon2, toB64 } from './core/vault';
import { phone, startPhone } from './phone';
import { App } from './ui/app';

async function start() {
    setArgon2(async (password, salt, memory, iterations, length, parallelism, kind, version) =>
        fromB64(
            await api.argon2({ password: toB64(password), salt: toB64(salt), memory, iterations, length, parallelism, kind, version })
        )
    );
    if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) await (await import('./dev')).mockBackend();
    if (phone) await startPhone();
    render(<App initial={await api.settings()} />, document.getElementById('app')!);
}

start();

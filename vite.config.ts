import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
    clearScreen: false,
    server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
    // kdbxweb only needs this XML parser outside a browser.
    resolve: { alias: { '@xmldom/xmldom': fileURLToPath(new URL('src/empty.ts', import.meta.url)) } },
    // The CSP allows files from the app only, so nothing may be inlined as data:.
    build: { target: 'safari16', assetsInlineLimit: 0 }
});

import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Dialog } from './parts';

/** Reads QR codes from the live camera picture. Nothing is recorded or saved. */
export function Scanner(p: { accept: (text: string) => boolean; onClose: () => void }) {
    const video = useRef<HTMLVideoElement>(null);
    const [error, setError] = useState('');
    const accept = useRef(p.accept);
    accept.current = p.accept;
    const close = useRef(p.onClose);
    close.current = p.onClose;
    useEffect(() => {
        let stream: MediaStream | null = null;
        let timer = 0;
        let gone = false;
        (async () => {
            try {
                stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
                if (gone) return stream.getTracks().forEach((x) => x.stop());
                const v = video.current!;
                v.srcObject = stream;
                await v.play();
                const { default: jsQR } = await import('jsqr');
                // Closed while starting: the cleanup below has already run.
                if (gone) return;
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
                timer = window.setInterval(() => {
                    if (!v.videoWidth) return;
                    // A smaller picture is enough for a QR code and keeps older phones responsive.
                    const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
                    canvas.width = Math.round(v.videoWidth * scale);
                    canvas.height = Math.round(v.videoHeight * scale);
                    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                    const found = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
                    if (found && accept.current(found.data)) clearInterval(timer);
                }, 250);
            } catch {
                if (!gone) setError(t('noCamera'));
            }
        })();
        // The camera stays off while the app is in the background. Not before it runs: asking for it can hide the page.
        const hidden = () => document.hidden && stream && close.current();
        document.addEventListener('visibilitychange', hidden);
        return () => {
            document.removeEventListener('visibilitychange', hidden);
            gone = true;
            clearInterval(timer);
            stream?.getTracks().forEach((x) => x.stop());
        };
    }, []);
    return (
        <Dialog label={t('scanCamera')} cls="scan" onClose={p.onClose}>
            <h2>{t('scanCamera')}</h2>
            {error ? <p class="err" role="alert">{error}</p> : <video ref={video} muted playsInline />}
            <p class="soft">{t('scanHint')}</p>
            <div class="btns"><button type="button" class="sec" onClick={p.onClose}>{t('cancel')}</button></div>
        </Dialog>
    );
}

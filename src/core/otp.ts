// Time-based one-time codes (RFC 6238), in the field formats used by KeeWeb, KeePassXC, KeePass and KeeTrayTOTP.
import { buf, field, type Entry } from './vault';

export interface Otp {
    secret: ArrayBuffer;
    period: number;
    digits: number;
    hash: 'SHA-1' | 'SHA-256' | 'SHA-512';
}

export function base32(s: string): ArrayBuffer | null {
    const clean = s.replace(/[\s=-]/g, '').toUpperCase();
    if (!clean || /[^A-Z2-7]/.test(clean)) return null;
    const out = new Uint8Array(Math.floor((clean.length * 5) / 8));
    let bits = 0;
    let acc = 0;
    let n = 0;
    for (const c of clean) {
        acc = ((acc << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c)) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out[n++] = (acc >> bits) & 0xff;
        }
    }
    return out.length ? buf(out) : null;
}

function make(secret: string, period = 30, digits = 6, hash = 'SHA1'): Otp | null {
    const key = base32(secret);
    const bits = /^(?:HMAC-)?SHA-?(1|256|512)$/i.exec(hash)?.[1];
    if (!key || !bits || !(period >= 1 && period <= 3600) || !(digits >= 6 && digits <= 8)) return null;
    return { secret: key, period, digits, hash: `SHA-${bits}` as Otp['hash'] };
}

/** Accepts an otpauth:// address or a bare secret. */
export function parse(value: string): Otp | null {
    const v = value.trim();
    if (!/^otpauth:/i.test(v)) return make(v);
    try {
        const u = new URL(v);
        if (!/^otpauth:\/\/totp\b/i.test(v)) return null;
        const q = new Map([...u.searchParams].map(([k, x]) => [k.toLowerCase(), x]));
        return make(q.get('secret') ?? '', +(q.get('period') || 30), +(q.get('digits') || 6), q.get('algorithm') || 'SHA1');
    } catch {
        return null;
    }
}

export function ofEntry(e: Entry): Otp | null {
    const otp = field(e, 'otp');
    if (otp) return parse(otp);
    const native = field(e, 'TimeOtp-Secret-Base32');
    if (native) {
        return make(
            native,
            +(field(e, 'TimeOtp-Period') || 30),
            +(field(e, 'TimeOtp-Length') || 6),
            field(e, 'TimeOtp-Algorithm') || 'SHA1'
        );
    }
    const seed = field(e, 'TOTP Seed');
    if (seed) {
        const [period, digits] = field(e, 'TOTP Settings').split(';');
        return make(seed, +(period || 30), +(digits || 6));
    }
    return null;
}

export async function code(o: Otp, now = Date.now()): Promise<string> {
    const counter = new DataView(new ArrayBuffer(8));
    counter.setBigUint64(0, BigInt(Math.floor(now / 1000 / o.period)));
    const key = await crypto.subtle.importKey('raw', o.secret, { name: 'HMAC', hash: o.hash }, false, ['sign']);
    const mac = new DataView(await crypto.subtle.sign('HMAC', key, counter.buffer));
    const at = mac.getUint8(mac.byteLength - 1) & 15;
    return String((mac.getUint32(at) & 0x7fffffff) % 10 ** o.digits).padStart(o.digits, '0');
}

export const secondsLeft = (o: Otp, now = Date.now()) => o.period - (Math.floor(now / 1000) % o.period);

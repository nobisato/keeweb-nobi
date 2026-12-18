// Checks a wallet's recovery phrase against the English BIP39 word list. Loaded only by the wallet form.
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

export interface PhraseCheck {
    /** ok: a valid BIP39 phrase. Others are warnings only: wallets such as Electrum or Monero use other phrases. */
    kind: 'ok' | 'words' | 'count' | 'checksum';
    count: number;
    /** Positions, counted from 1, of words that are not in the list. */
    bad: number[];
}

const known = new Set(wordlist);

export function checkPhrase(phrase: string): PhraseCheck | null {
    const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const bad = words.flatMap((w, i) => (known.has(w) ? [] : [i + 1]));
    const count = words.length;
    if (bad.length) return { kind: 'words', count, bad };
    if (![12, 15, 18, 21, 24].includes(count)) return { kind: 'count', count, bad };
    return { kind: validateMnemonic(words.join(' '), wordlist) ? 'ok' : 'checksum', count, bad };
}

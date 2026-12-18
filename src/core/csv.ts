// Logins exported as CSV by browsers and other password managers.
import { VaultError, type Extra, type Fields } from './vault';

/** Splits CSV text (RFC 4180: quoted fields may hold commas, quotes and line breaks) into rows. */
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    const s = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c === '"' && s[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (c === '"') quoted = false;
            else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
            row.push(cell);
            cell = '';
        } else if (c === '\n' || c === '\r') {
            if (c === '\r' && s[i + 1] === '\n') i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else cell += c;
    }
    if (cell || row.length) rows.push([...row, cell]);
    return rows.filter((r) => r.some((x) => x.trim()));
}

export interface Imported {
    values: Partial<Fields>;
    group: string;
    extras: Extra[];
}

// Column names used by Chrome, Edge, Firefox, Safari, Bitwarden, KeePassXC, 1Password and LastPass.
const COLUMNS: Record<keyof Fields | 'group', string[]> = {
    Title: ['title', 'name', 'account', 'item name'],
    UserName: ['username', 'login_username', 'user name', 'login', 'user', 'email'],
    Password: ['password', 'login_password'],
    URL: ['url', 'login_uri', 'website', 'web site', 'uri'],
    Notes: ['notes', 'note', 'extra', 'comments'],
    otp: ['totp', 'login_totp', 'otpauth', 'one-time password', 'otp'],
    group: ['group', 'folder', 'grouping']
};

/** Turns rows with a header into logins. Throws if no column holds a password or user name. */
export function importRows(rows: string[][]): Imported[] {
    const [head = [], ...body] = rows;
    const names = head.map((h) => h.trim().toLowerCase());
    const at = Object.fromEntries(
        Object.entries(COLUMNS).map(([k, list]) => [k, names.findIndex((n) => list.includes(n))])
    ) as Record<keyof typeof COLUMNS, number>;
    if (at.Password < 0 && at.UserName < 0) throw new VaultError('csv-unknown');
    const known = new Set(Object.values(at));
    return body.map((r) => {
        const get = (k: keyof typeof COLUMNS) => (at[k] >= 0 ? (r[at[k]] ?? '').trim() : '');
        const values: Partial<Fields> = {};
        for (const k of ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'] as const) {
            const v = k === 'Password' || k === 'Notes' ? (at[k] >= 0 ? r[at[k]] ?? '' : '') : get(k);
            if (v) values[k] = v;
        }
        // Firefox gives no name: the site's address stands in.
        if (!values.Title && values.URL) values.Title = hostOf(values.URL);
        // Other columns that hold something are kept as extra fields, except times and IDs that mean nothing here.
        const extras = names
            .map((n, i) => ({ name: head[i].trim(), value: (r[i] ?? '').trim(), i, n }))
            .filter((x) => !known.has(x.i) && x.value && x.name && !SKIP.test(x.n))
            .map(({ name, value }) => ({ name, value, secret: SECRET.test(name) }));
        return { values, group: get('group'), extras };
    });
}

// Columns whose name sounds secret are kept hidden and encrypted in memory, and stay out of search.
const SECRET = /pass|pin|secret|seed|phrase|mnemonic|key|cvv|cvc|otp|totp|token|answer|recovery/i;

const SKIP = /^(guid|id|uuid|time\w*|created|modified|last\w*|httprealm|formactionorigin|favorite|fav|reprompt|type|fields|password_changed)$/;

function hostOf(url: string): string {
    try {
        return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '');
    } catch {
        return url;
    }
}

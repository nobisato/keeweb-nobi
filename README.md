<img src="docs/img/logo.svg" width="80" alt="">

# KeeWeb Nobi

A small password manager for Linux. It opens and saves KeePass `.kdbx` vaults and syncs them with OneDrive and Google Drive, so the same vault also works with Keepass2Android and KeePass apps on iOS.

> **Beta.** Nobody outside the project has audited this app yet. OneDrive sync has not been tested with a real account yet. Keep a separate copy of your vault.
>
> **Unofficial.** This project is not affiliated with or endorsed by [KeeWeb](https://keeweb.info). It shares the `kdbxweb` library, not the app's code or logo.

![Main window](docs/img/main.webp)

## Install

Download the `.deb` (Ubuntu, Debian, Mint) or `.rpm` (Fedora, openSUSE) from [Releases](https://github.com/nobisato/keeweb-nobi/releases), then:

```sh
sudo apt install ./keeweb-nobi_*_amd64.deb      # Ubuntu 22.04 or newer, Debian 12 or newer
sudo dnf install ./keeweb-nobi-*.x86_64.rpm     # Fedora
```

To check a download, compare it with `SHA256SUMS` from the same release: `sha256sum -c --ignore-missing SHA256SUMS`.

## What it does

- Opens and saves `.kdbx` files (KDBX 3 and 4), with a password, a key file or both
- Syncs with OneDrive and Google Drive, works offline and merges changes from several devices
- Groups, search, one-time codes, password generator, weak password warnings and earlier versions of every login
- Locks when idle, when the screen locks and when the computer sleeps
- English and Vietnamese, light and dark

Not there yet: browser extension, auto-type and opening attachments (they are kept in the vault).

## How your data is protected

- The interface cannot run programs, load anything from the network or open files on your computer by itself. It can only ask the Rust side for a short list of actions, such as "save this vault" or "open this web address in the browser", and cloud access is limited to `.kdbx` files.
- Every save is opened again and checked before it replaces anything. The last 10 versions, and one a day for a week, are kept in `~/.local/share/io.github.keewebnobi.app/backups`. They are ordinary vaults: to go back, open one. They keep the master password they were saved with, so delete them if an old password leaked.
- A vault that asks for an absurd amount of work to unlock is refused, and changing the master password also raises weak key derivation in KDBX 4 vaults.
- If a vault changed on another device, both sets of changes are merged.
- Google sign-in only gives access to the files you pick. Microsoft has no such option, so OneDrive sign-in covers all your OneDrive files.
- Sign-ins are stored in your system keyring. Copied passwords are cleared after 30 seconds. Open vaults are kept out of crash reports.

Like every desktop password manager, it cannot protect you from malware already running under your account.

## Build

You need Node.js 24.7+, Rust, and the [Tauri packages for Linux](https://tauri.app/start/prerequisites/#linux).

```sh
npm ci
npm test && (cd src-tauri && cargo test)
npx tauri build        # .deb and .rpm in src-tauri/target/release/bundle
npm run dev            # interface only, in a browser, with a sample vault (password: demo)
```

The Android app: [docs/android.md](docs/android.md) (Vietnamese). Cloud sign-in needs app IDs: see [docs/cloud-setup.md](docs/cloud-setup.md) (Vietnamese). How to publish a release: [docs/release.md](docs/release.md) (Vietnamese).

Found a security problem? Please read [SECURITY.md](SECURITY.md) first. What the app does with your data is in the [privacy policy](https://nobisato.github.io/keeweb-nobi/privacy.html).

## License

[MIT](LICENSE). Licences of the included software: [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).

# Changes

## 0.5.1 (beta)

- Fixed: on Linux, Ctrl+V with a QR code picture in the clipboard did nothing in the edit form. The app now reads the picture itself, as KeeWeb did.
- Fixed: an attachment added while the vault synced in the background could be left out of the saved file. Attachments removed from a login before saving are no longer kept in the vault.
- Fixed: Ctrl+C and Ctrl+B no longer copy the login behind an open dialog.
- Fixed: importing a CSV file or adding a key file no longer goes on if the vault locks while the system's file dialog is open.
- The camera scanner stops when the app goes to the background.
- CSV columns whose names sound secret, such as PIN or recovery phrase, are imported as hidden fields.
- Files too big to attach or to use as a key file are refused before they are read whole. Special files on Linux, such as pipes, are refused too.
- On Android, only vault files keep lasting access, and a vault removed from the list gives it back. Android keeps a limited number of these, so saved attachments could crowd out the access to a vault.

## 0.5.0 (beta)

- Crypto wallets: a new entry can be a wallet with a recovery phrase, a passphrase and any number of keys, each with a coin, label, address and private key. Bitcoin, Ethereum, Dogecoin, Solana, BNB Chain, Tron, Litecoin and TON are offered, and any other coin can be typed in. The phrase is checked against the BIP39 word list, addresses can be shown as QR codes, and everything is kept in plain KeePass fields that other KeePass apps can read.
- The password generator can use or leave out upper case, lower case, numbers, symbols, brackets and look-alike characters, as in KeeWeb, and remembers the choice until the app closes.
- The generate button in the edit form opens the generator, so its options can be set before the password is filled in.
- Logins can be dragged from the list onto a group in the sidebar to move them.
- Escape in a dialog over the edit form, such as the camera scanner, no longer closes the form.

## 0.4.0 (beta)

- Attachments can be saved to the device, added (up to 10 MB each) and removed.
- Extra fields, such as a PIN or a security question, can be added, changed, hidden and removed.
- Several vaults can be open at once. The sidebar switches between them, and locking locks all of them.
- Search also looks in notes and in extra fields that are not hidden.
- "At risk" lists weak, reused and expired passwords.
- Logins can have tags, a colour and an expiry date. Tags appear in the sidebar.
- Logins can be duplicated, pinned to the top (on this device) and sorted by name, last change or date added.
- Ctrl+C copies the password and Ctrl+B the user name of the open login, as in KeeWeb.
- The password generator also makes passphrases from the EFF word list.
- Logins can be imported from CSV files of Chrome, Edge, Firefox, Safari, Bitwarden, KeePassXC and others.
- Files can be dropped on the edit form to attach them. On Android, one-time code QR codes can be scanned with the camera.
- The one-time code secret can be filled in from a QR code picture: choose the picture, or paste a screenshot into the edit form.

- Settings can add a key file to a vault, or remove it. The vault then opens only with the password and the file.
- The password meter now rates common words, keyboard rows, years and dates as weak, and a weak master password is confirmed before use.

## 0.2.0 (beta)

- Android app, with the same features as on Linux, and unlocking with a fingerprint.
- Deleting, removing a vault from the list, disconnecting an account, restoring an earlier version and closing a form with unsaved changes now ask first.
- New look: glass over a soft dusk, with round controls and a floating tab bar on phones.
- In narrow windows, groups and the sync button can be reached through the new button at the top left.
- Passwords are dots from the first moment, also on phones set to show the last typed character, and in the edit form until you ask to see them. Keyboards are asked not to learn from what is typed.
- On Android, a copied password is cleared on time even if the app was closed meanwhile.
- A copy of a vault can be saved from Settings. A vault file that is missing or damaged can be replaced by the latest copy on the device, and a save that was cut off is finished at the next unlock.
- A sign-in can be cancelled, and repeated from Settings when it has expired.
- A cloud vault opens from its copy on the device whatever is wrong with the connection, the account or the keyring.
- Locking no longer saves a new login that nothing was typed into, and the vault locks at once when a computer wakes up after a long sleep.
- A change is kept on the device before it is uploaded, so closing the app during an upload no longer loses it.

## 0.1.0 (beta)

First version: `.kdbx` vaults on this computer, OneDrive and Google Drive; merging, offline changes and backups; groups, earlier versions, one-time codes, password generator; English and Vietnamese.

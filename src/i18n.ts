const en = {
    minimize: 'Minimize', zoom: 'Zoom', items: '{} items', item1: '1 item', all: 'All', binShort: 'Deleted', genShort: 'Generator',
    search: 'Search', allItems: 'All items', groups: 'Groups', security: 'Security', weakPasswords: 'Weak passwords',
    generator: 'Password generator', bin: 'Recycle bin', settings: 'Settings', lock: 'Lock', vault: 'Vault',
    newLogin: 'New login', noMatch: 'No matching logins.', empty: 'This vault is empty. Add your first login.',
    selectOne: 'Select a login to see its details.', untitled: 'Untitled', noUser: 'No username',
    name: 'Name', username: 'Username', password: 'Password', website: 'Website', notes: 'Notes', group: 'Group',
    newGroup: 'New group', editGroup: 'Edit group', groupName: 'Group name', groupInside: 'Inside', deleteGroup: 'Delete group', binGroup: 'Move group to the bin',
    versions: 'Earlier versions ({})', versionsTitle: 'Earlier versions', changedLater: 'Changed after this: {}', sameAsLater: 'Same content as the next version',
    useVersion: 'Restore this version', restored: 'Earlier version restored',
    noGroup: 'No group', otp: 'One-time code', otpSecret: 'One-time code secret', otpHint: 'Paste the setup key or otpauth:// address',
    otpBad: 'This is not a valid setup key.', copy: 'Copy', show: 'Show', hide: 'Hide', open: 'Open', edit: 'Edit', cancel: 'Cancel',
    save: 'Save', delete: 'Delete', restore: 'Restore', deleteForever: 'Delete forever', back: 'Back', close: 'Close',
    askDelete: 'Delete “{}”?', askBin: 'It moves to the recycle bin, where you can restore it.', askGroupBin: 'The group and everything in it moves to the recycle bin.', askFinal: 'It is deleted for good. This cannot be undone.',
    askForget: 'Remove “{}” from the list?', askForgetText: 'The vault itself is not deleted. You can open it again later.', askForgetOwn: 'This copy exists only inside the app and is deleted for good. To keep it, open it and save a copy in Settings first.',
    askAccount: 'Use the same Google account', askAccountText: 'The app keeps one Google account. If you sign in with another one, “{}” stops syncing.', next: 'Continue', signInAgain: 'Sign in again',
    saveCopy: 'Save a copy', copySaved: 'Copy saved', openBackup: 'Open the latest copy on this device', remove: 'Remove',
    askDisconnect: 'Disconnect {}?', askDisconnectText: 'Vaults there will not sync on this device until you connect again.',
    askVersion: 'Restore this version?', askVersionText: 'It replaces the current content, which stays available as an earlier version.',
    askDiscard: 'Discard your changes?', askDiscardText: 'What you changed here has not been saved.', discard: 'Discard',
    changed: 'Last changed {}', attachments: 'Attachments', attachmentsNote: 'Kept in the vault, but cannot be opened here yet.',
    weakNote: 'This password is easy to guess.', changeIt: 'Change it', weak: 'Weak', fair: 'Fair', strong: 'Strong',
    copied: 'Copied', copiedFor: 'Copied. Clears in {}s', saved: 'Saved', movedToBin: 'Moved to the recycle bin',
    length: 'Length', digits: 'Numbers', symbols: 'Symbols', regenerate: 'Regenerate', copyPassword: 'Copy password',
    generate: 'Generate password', quickHint: 'Enter copies the password.',
    unlock: 'Unlock', enterPassword: 'Enter Password', masterPassword: 'Master password', unlocking: 'Unlocking…',
    addKeyFile: 'Use a key file', keyFile: 'Key file: {}', removeKeyFile: 'Remove key file', vaults: 'Vaults',
    welcomeText: 'Open a .kdbx file you already have, or create a new one.',
    openFile: 'Open a file', createVault: 'Create a vault', fromOneDrive: 'Open from OneDrive', fromGDrive: 'Open from Google Drive',
    forget: 'Remove from list', browser: 'Finish signing in with your browser…',
    createTitle: 'Create a vault', createText: 'Choose a long master password. Nobody can recover it for you.',
    repeatPassword: 'Repeat password', mismatch: 'The passwords do not match.', chooseFile: 'Choose where to save',
    chooseOneDrive: 'Choose a vault on OneDrive', noVaultsHere: 'No vaults in this folder.', loading: 'Loading…',
    noneChosen: 'No .kdbx file was chosen in Google Drive.',
    stSaved: 'Saved on this device', stSaving: 'Saving…', stNotSaved: 'Not saved', stSynced: 'Synced at {}', stSyncing: 'Syncing…', syncNow: 'Sync now', syncedWith: 'In sync with {}', stOffline: 'Offline. Changes will sync later', stFailed: 'Not synced', retry: 'Try again',
    setAside: 'Keep them as a separate vault', sync: 'Sync', connected: 'Connected', notConnected: 'Not connected', notConfigured: 'Not available in this build',
    connect: 'Connect', disconnect: 'Disconnect', oneDriveScope: 'Can read and write the files in your OneDrive', gDriveScope: 'Only sees the files you choose',
    backupNote: 'Before every save, a copy of the old vault is kept on this device: the last 10, and one a day for a week.',
    lockIdle: 'Lock when idle', minutes: '{} min', never: 'Never', clearClipboard: 'Clear clipboard after', seconds: '{} s', lockScreen: 'Lock with the screen',
    changePassword: 'Change master password', newPassword: 'New password', change: 'Change', passwordChanged: 'Master password changed',
    finger: 'Unlock with fingerprint', fingerNote: 'Adding a fingerprint to this phone turns this off.', fingerNone: 'First add a fingerprint in your phone\'s settings.',
    fingerOpen: 'Unlock {}', fingerOn: 'Turn on for {}', usePassword: 'Use password',
    general: 'General', language: 'Language', theme: 'Appearance', themeSystem: 'Match system', themeLight: 'Light', themeDark: 'Dark',
    about: 'KeeWeb Nobi is an unofficial, beta app and is not affiliated with the KeeWeb project. Keep a separate copy of your vault.',
    'err.wrong-key': 'Wrong password or key file.', 'err.damaged': 'This file is damaged or is not a KeePass vault.',
    'err.unsupported': 'This vault uses a format that is not supported.', 'err.not-found': 'The vault file could not be found.',
    'err.offline': 'No connection. Check your internet and try again.', 'err.auth': 'Sign in again in Settings to sync.',
    'err.denied': 'The cloud service refused access to this file.', 'err.locked': 'The file is locked by another app.',
    'err.conflict': 'The vault keeps changing elsewhere. Try again in a moment.', 'err.keyring': 'Your system keyring is not available, so sign-ins cannot be stored.',
    'err.exists': 'A file with that name already exists. Choose another name.', 'err.key-changed': 'The master password was changed on another device. Lock, then unlock with the new one.',
    'err.stash-unreadable': 'Unsynced changes on this device use an older master password.',
    'err.not-kept': 'Changes could not be saved anywhere. Keep the app open and try again.', 'err.verify-failed': 'The saved data did not pass its check, so nothing was overwritten.',
    'err.not-stored': 'The app that holds this file did not save it correctly. Your changes are kept on this device.', 'err.read-only': 'This file can only be read. Save a copy somewhere else.', 'err.no-backup': 'There is no copy of this vault on this device.',
    'err.unsynced': 'This vault has changes that are not synced yet.', 'err.entry-gone': 'This login was removed on another device.', 'err.group-gone': 'This group was removed on another device.',
    'err.not-configured': 'Sign-in is not set up in this build.', 'err.sign-in-timeout': 'Sign-in took too long. Try again.',
    'err.sign-in-cancelled': 'Sign-in was cancelled.', 'err.sign-in-failed': 'Sign-in failed. Try again.', 'err.kdf-too-large': 'This vault asks for too much memory or time to unlock. It may have been tampered with.', 'err.too-large': 'This file is too large to be a vault.',
    'err.bad-address': 'Only web addresses can be opened.', 'err.finger-gone': 'The fingerprints on this phone have changed. Enter your password, then turn fingerprint unlock on again in Settings.',
    'err.finger-old': 'The master password has changed. Enter the new one, then turn fingerprint unlock on again in Settings.', 'err.finger-lockout': 'Too many tries. Enter your password.', 'err.finger-failed': 'The fingerprint could not be used. Enter your password.',
    'err.other': 'Something went wrong: {}'
};

export type Key = keyof typeof en;

const vi: Record<Key, string> = {
    minimize: 'Thu nhỏ', zoom: 'Phóng to', items: '{} mục', item1: '1 mục', all: 'Tất cả', binShort: 'Đã xóa', genShort: 'Bộ tạo',
    search: 'Tìm kiếm', allItems: 'Tất cả', groups: 'Nhóm', security: 'Bảo mật', weakPasswords: 'Mật khẩu yếu',
    generator: 'Tạo mật khẩu', bin: 'Thùng rác', settings: 'Cài đặt', lock: 'Khóa', vault: 'Két',
    newLogin: 'Thêm mục', noMatch: 'Không có mục nào khớp.', empty: 'Két đang trống. Hãy thêm mục đầu tiên.',
    selectOne: 'Chọn một mục để xem chi tiết.', untitled: 'Chưa đặt tên', noUser: 'Không có tài khoản',
    name: 'Tên', username: 'Tài khoản', password: 'Mật khẩu', website: 'Trang web', notes: 'Ghi chú', group: 'Nhóm',
    newGroup: 'Tạo nhóm', editGroup: 'Sửa nhóm', groupName: 'Tên nhóm', groupInside: 'Nằm trong', deleteGroup: 'Xóa nhóm', binGroup: 'Chuyển nhóm vào thùng rác',
    versions: 'Bản trước đó ({})', versionsTitle: 'Các bản trước đó', changedLater: 'Sau đó đã đổi: {}', sameAsLater: 'Giống bản kế tiếp',
    useVersion: 'Khôi phục bản này', restored: 'Đã khôi phục bản cũ',
    noGroup: 'Không có nhóm', otp: 'Mã một lần', otpSecret: 'Khóa tạo mã một lần', otpHint: 'Dán khóa thiết lập hoặc địa chỉ otpauth://',
    otpBad: 'Khóa thiết lập không hợp lệ.', copy: 'Sao chép', show: 'Hiện', hide: 'Ẩn', open: 'Mở', edit: 'Sửa', cancel: 'Hủy',
    save: 'Lưu', delete: 'Xóa', restore: 'Khôi phục', deleteForever: 'Xóa vĩnh viễn', back: 'Quay lại', close: 'Đóng',
    askDelete: 'Xóa “{}”?', askBin: 'Mục này sẽ vào thùng rác, bạn có thể khôi phục lại từ đó.', askGroupBin: 'Nhóm này và mọi mục bên trong sẽ vào thùng rác.', askFinal: 'Sẽ bị xóa vĩnh viễn và không thể hoàn tác.',
    askForget: 'Bỏ “{}” khỏi danh sách?', askForgetText: 'Két không bị xóa. Bạn có thể mở lại sau.', askForgetOwn: 'Bản này chỉ nằm trong ứng dụng và sẽ bị xóa vĩnh viễn. Muốn giữ lại, hãy mở nó rồi lưu một bản sao trong Cài đặt trước.',
    askAccount: 'Dùng đúng tài khoản Google cũ', askAccountText: 'Ứng dụng chỉ giữ một tài khoản Google. Nếu đăng nhập tài khoản khác, “{}” sẽ ngừng đồng bộ.', next: 'Tiếp tục', signInAgain: 'Đăng nhập lại',
    saveCopy: 'Lưu một bản sao', copySaved: 'Đã lưu bản sao', openBackup: 'Mở bản mới nhất trên máy này', remove: 'Bỏ',
    askDisconnect: 'Ngắt kết nối {}?', askDisconnectText: 'Các két ở đó sẽ không đồng bộ trên máy này cho đến khi bạn kết nối lại.',
    askVersion: 'Khôi phục bản này?', askVersionText: 'Bản này thay cho nội dung hiện tại. Nội dung hiện tại vẫn được giữ trong các bản trước đó.',
    askDiscard: 'Bỏ các thay đổi?', askDiscardText: 'Những gì bạn vừa sửa chưa được lưu.', discard: 'Bỏ thay đổi',
    changed: 'Sửa lần cuối {}', attachments: 'Tệp đính kèm', attachmentsNote: 'Vẫn được giữ trong két, nhưng chưa mở được tại đây.',
    weakNote: 'Mật khẩu này dễ đoán.', changeIt: 'Đổi', weak: 'Yếu', fair: 'Trung bình', strong: 'Mạnh',
    copied: 'Đã sao chép', copiedFor: 'Đã sao chép. Tự xóa sau {} giây', saved: 'Đã lưu', movedToBin: 'Đã chuyển vào thùng rác',
    length: 'Độ dài', digits: 'Chữ số', symbols: 'Ký hiệu', regenerate: 'Tạo lại', copyPassword: 'Sao chép mật khẩu',
    generate: 'Tạo mật khẩu', quickHint: 'Enter để sao chép mật khẩu.',
    unlock: 'Mở khóa', enterPassword: 'Nhập mật khẩu', masterPassword: 'Mật khẩu chính', unlocking: 'Đang mở khóa…',
    addKeyFile: 'Dùng tệp khóa', keyFile: 'Tệp khóa: {}', removeKeyFile: 'Bỏ tệp khóa', vaults: 'Két',
    welcomeText: 'Mở tệp .kdbx bạn đã có, hoặc tạo két mới.',
    openFile: 'Mở tệp', createVault: 'Tạo két mới', fromOneDrive: 'Mở từ OneDrive', fromGDrive: 'Mở từ Google Drive',
    forget: 'Bỏ khỏi danh sách', browser: 'Hãy hoàn tất đăng nhập trong trình duyệt…',
    createTitle: 'Tạo két mới', createText: 'Chọn mật khẩu chính thật dài. Không ai khôi phục được giúp bạn.',
    repeatPassword: 'Nhập lại mật khẩu', mismatch: 'Hai mật khẩu không khớp.', chooseFile: 'Chọn nơi lưu',
    chooseOneDrive: 'Chọn két trên OneDrive', noVaultsHere: 'Không có két nào trong thư mục này.', loading: 'Đang tải…',
    noneChosen: 'Chưa chọn tệp .kdbx nào trong Google Drive.',
    stSaved: 'Đã lưu trên máy này', stSaving: 'Đang lưu…', stNotSaved: 'Chưa lưu được', stSynced: 'Đã đồng bộ {}', stSyncing: 'Đang đồng bộ…', syncNow: 'Đồng bộ ngay', syncedWith: 'Đã đồng bộ với {}', stOffline: 'Mất mạng. Sẽ đồng bộ sau', stFailed: 'Chưa đồng bộ', retry: 'Thử lại',
    setAside: 'Giữ chúng thành một két riêng', sync: 'Đồng bộ', connected: 'Đã kết nối', notConnected: 'Chưa kết nối', notConfigured: 'Bản dựng này chưa hỗ trợ',
    connect: 'Kết nối', disconnect: 'Ngắt kết nối', oneDriveScope: 'Có thể đọc và ghi các tệp trong OneDrive của bạn', gDriveScope: 'Chỉ thấy tệp bạn chọn',
    backupNote: 'Trước mỗi lần lưu, một bản két cũ được giữ trên máy này: 10 bản gần nhất, và mỗi ngày một bản trong một tuần.',
    lockIdle: 'Khóa khi không dùng', minutes: '{} phút', never: 'Không bao giờ', clearClipboard: 'Xóa bộ nhớ tạm sau', seconds: '{} giây', lockScreen: 'Khóa cùng màn hình',
    changePassword: 'Đổi mật khẩu chính', newPassword: 'Mật khẩu mới', change: 'Đổi', passwordChanged: 'Đã đổi mật khẩu chính',
    finger: 'Mở khóa bằng vân tay', fingerNote: 'Tự tắt khi có vân tay mới được thêm vào máy.', fingerNone: 'Hãy thêm vân tay trong phần cài đặt của điện thoại trước.',
    fingerOpen: 'Mở khóa {}', fingerOn: 'Bật cho {}', usePassword: 'Dùng mật khẩu',
    general: 'Chung', language: 'Ngôn ngữ', theme: 'Giao diện', themeSystem: 'Theo hệ thống', themeLight: 'Sáng', themeDark: 'Tối',
    about: 'KeeWeb Nobi là ứng dụng không chính thức, đang thử nghiệm và không thuộc dự án KeeWeb. Hãy giữ thêm một bản sao két của bạn.',
    'err.wrong-key': 'Sai mật khẩu hoặc tệp khóa.', 'err.damaged': 'Tệp bị hỏng hoặc không phải két KeePass.',
    'err.unsupported': 'Định dạng của két này chưa được hỗ trợ.', 'err.not-found': 'Không tìm thấy tệp két.',
    'err.offline': 'Không có kết nối. Hãy kiểm tra mạng rồi thử lại.', 'err.auth': 'Hãy đăng nhập lại trong Cài đặt để đồng bộ.',
    'err.denied': 'Dịch vụ đám mây từ chối truy cập tệp này.', 'err.locked': 'Tệp đang bị ứng dụng khác khóa.',
    'err.conflict': 'Két liên tục thay đổi ở nơi khác. Hãy thử lại sau giây lát.', 'err.keyring': 'Không dùng được kho khóa của hệ thống nên không lưu được đăng nhập.',
    'err.exists': 'Đã có tệp trùng tên. Hãy chọn tên khác.', 'err.key-changed': 'Mật khẩu chính đã đổi trên thiết bị khác. Hãy khóa rồi mở lại bằng mật khẩu mới.',
    'err.stash-unreadable': 'Các thay đổi chưa đồng bộ trên máy này dùng mật khẩu chính cũ.',
    'err.not-kept': 'Không lưu được thay đổi ở đâu cả. Hãy để ứng dụng mở và thử lại.', 'err.verify-failed': 'Dữ liệu vừa tạo không qua được bước kiểm tra nên chưa ghi đè gì.',
    'err.not-stored': 'Ứng dụng giữ tệp này đã không lưu đúng. Thay đổi của bạn vẫn được giữ trên máy này.', 'err.read-only': 'Tệp này chỉ đọc được. Hãy lưu một bản sao ở nơi khác.', 'err.no-backup': 'Không có bản nào của két này trên máy.',
    'err.unsynced': 'Két này còn thay đổi chưa đồng bộ.', 'err.entry-gone': 'Mục này đã bị xóa trên thiết bị khác.', 'err.group-gone': 'Nhóm này đã bị xóa trên thiết bị khác.',
    'err.not-configured': 'Bản dựng này chưa thiết lập đăng nhập.', 'err.sign-in-timeout': 'Đăng nhập quá lâu. Hãy thử lại.',
    'err.sign-in-cancelled': 'Đã hủy đăng nhập.', 'err.sign-in-failed': 'Đăng nhập không thành công. Hãy thử lại.', 'err.kdf-too-large': 'Két này đòi quá nhiều bộ nhớ hoặc thời gian để mở khóa. Có thể nó đã bị sửa đổi.', 'err.too-large': 'Tệp này quá lớn, không thể là két.',
    'err.bad-address': 'Chỉ mở được địa chỉ web.', 'err.finger-gone': 'Vân tay trên máy đã thay đổi. Hãy nhập mật khẩu, rồi bật lại mở khóa bằng vân tay trong Cài đặt.',
    'err.finger-old': 'Mật khẩu chính đã đổi. Hãy nhập mật khẩu mới, rồi bật lại mở khóa bằng vân tay trong Cài đặt.', 'err.finger-lockout': 'Thử quá nhiều lần. Hãy nhập mật khẩu.', 'err.finger-failed': 'Không dùng được vân tay. Hãy nhập mật khẩu.',
    'err.other': 'Có lỗi xảy ra: {}'
};

let lang: 'en' | 'vi' = 'en';

export function setLanguage(l: 'en' | 'vi') {
    lang = l;
    document.documentElement.lang = l;
}

export const t = (k: Key, value: string | number = '') => (lang === 'vi' ? vi : en)[k].replace('{}', () => String(value));
export const errorText = (code: string) => (`err.${code}` in en ? t(`err.${code}` as Key) : t('err.other', code));
/** Clock and date as the lock screen shows them: no AM or PM, 12 or 24 hours as the system prefers. */
export function clock(now: Date) {
    const { hourCycle } = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
    const parts = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit', hourCycle }).formatToParts(now);
    return {
        time: parts.filter((p) => ['hour', 'minute'].includes(p.type)).map((p) => p.value).join(':'),
        date: new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(now)
    };
}
export const date = (d: Date | undefined) => (d && !isNaN(+d) ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(d) : '');
export const dateTime = (d: Date | undefined) =>
    d && !isNaN(+d) ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(d) : '?';
export const time = (d: Date | null) => (d ? new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(d) : '');

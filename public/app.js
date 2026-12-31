'use strict';

/*
 * Room model
 * ----------
 * A share link points to a room: /?r=<roomId>#<key>
 *  - Whoever currently owns the PeerJS id `p2ps-<roomId>` is the room's source and
 *    serves files to everyone else over WebRTC.
 *  - Every device that has received all files can take that id over when the
 *    source disappears, so the room stays alive as long as one such tab is open.
 *  - Optionally the files are also uploaded, AES-GCM encrypted with <key>, to a
 *    temporary Cloudflare R2 backup (functions/api/relay). Receivers fall back to
 *    it when nobody is online. The key never leaves the URL fragment.
 */

const CONFIG = {
    // Add host/port/path/secure here to use your own PeerServer instead of 0.peerjs.com.
    peer: { debug: 1 },
    peerPrefix: 'p2ps-',
    iceServers: [
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
    ],
    frameSize: 64 * 1024,
    readSize: 1024 * 1024,
    highWater: 4 * 1024 * 1024,
    connectTimeout: 15000,
    // A closed tab often leaves the WebRTC channel looking open for minutes, so peers
    // exchange pings and drop each other after `peerTimeout` of silence.
    pingInterval: 2000,
    peerTimeout: 10000,
    touchInterval: 4 * 60 * 1000,
    relayConcurrency: 3,
    relayStallMs: 2 * 60 * 1000,
};

const FRAME_HEADER = 12; // uint32 file index + float64 byte offset
const ROOM_RE = /^[a-z0-9]{8,32}$/;
const ROOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const FATAL_PEER_ERRORS = new Set([
    'network', 'server-error', 'socket-error', 'socket-closed', 'browser-incompatible', 'ssl-unavailable',
]);

/* ------------------------------------------------------------------ i18n */

const I18N = {
    tr: {
        eyebrow: 'Cihazdan cihaza · Ücretsiz · Kayıt yok',
        title: 'Dosyaları anında paylaş',
        subtitle: 'Sunucuya yüklemeden, doğrudan cihazdan cihaza. Bağlantıyı gönder, gerisini tarayıcı halletsin.',
        dropTitle: 'Dosyaları buraya sürükle',
        dropHint: 'tıkla ya da Ctrl/⌘+V ile dosya/kod/metin yapıştır — her tür dosya, istediğin kadar',
        pasted: ({ n }) => `${n} dosya yapıştırıldı`,
        textPasted: 'Metin eklendi',
        codePasted: ({ lang }) => `${lang} kodu eklendi`,
        textItem: 'Metin',
        nTexts: ({ n }) => `${n} metin`,
        lines: ({ n }) => `${n} satır`,
        chars: ({ n }) => `${n} karakter`,
        downloadAs: ({ ext }) => `.${ext} olarak indir`,
        textCopied: 'Metin kopyalandı',
        textCopyFailed: 'Metin kopyalanamadı',
        chooseFiles: 'Dosya seç',
        clearAll: 'Temizle',
        nFiles: ({ n }) => `${n} dosya`,
        relayOption: 'Bulut yedeği',
        relayOptionHint: ({ ttl, max }) =>
            `Herkes çıksa bile dosyalar uçtan uca şifreli olarak ${ttl} süreyle erişilebilir kalır (en fazla ${max}).`,
        relayTooBig: ({ max }) => `Toplam boyut bulut yedeği sınırını (${max}) aşıyor; yalnızca P2P kullanılacak.`,
        share: 'Paylaşım bağlantısı oluştur',
        feat1: 'Doğrudan WebRTC aktarımı, boyut sınırı yok',
        feat2: 'Bir cihaz açık olduğu sürece paylaşım yaşar',
        feat3: 'Uçtan uca şifreli, sunucu dosyalarını göremez',
        shareLink: 'Paylaşım bağlantısı',
        copy: 'Kopyala',
        copied: 'Bağlantı kopyalandı',
        copyFailed: 'Kopyalanamadı, bağlantıyı elle seç',
        keepOpen: 'Bu sekme açık kaldıkça dosyalar paylaşılır. Dosyaların tamamını alan her cihaz da otomatik olarak kaynak olur.',
        files: 'Dosyalar',
        downloadAll: 'Tümünü indir',
        download: 'İndir',
        waitingManifest: 'Dosya listesi bekleniyor…',
        newShare: 'Yeni paylaşım',
        stopShare: 'Paylaşımı durdur',
        footer: 'WebRTC ile cihazdan cihaza · Dosyalar hiçbir sunucuya yüklenmez',
        ready: 'Hazır',
        waiting: 'Sırada',
        roleHost: 'Kaynak',
        roleClient: 'Alıcı',
        roleSeed: 'Yedek kaynak',
        starting: 'Hazırlanıyor…',
        hosting: 'Paylaşılıyor · alıcı bekleniyor',
        hostingActive: ({ n }) => `Paylaşılıyor · ${n} cihaz bağlı`,
        connecting: 'Paylaşana bağlanılıyor…',
        reconnecting: 'Yeniden bağlanılıyor…',
        connected: 'Bağlandı',
        downloading: 'Dosyalar alınıyor…',
        seeding: 'Tüm dosyalar alındı · bu cihaz da paylaşıma katkı veriyor',
        sourceOffline: 'Paylaşan çevrimdışı · tekrar deneniyor…',
        searching: 'Paylaşım aranıyor…',
        notFound: 'Şu an çevrimiçi kaynak yok ve bulut yedeği bulunamadı · bekleniyor…',
        serverDown: 'Eşleştirme sunucusuna ulaşılamıyor · tekrar deneniyor…',
        serverReconnecting: 'Sunucu bağlantısı koptu · mevcut aktarımlar sürüyor',
        takingOver: 'Paylaşım bu cihaza devralınıyor…',
        relayDownloading: 'Kaynak çevrimdışı · bulut yedeğinden indiriliyor…',
        relayWaiting: 'Bulut yedeği henüz tamamlanmadı · bekleniyor…',
        relayUploading: ({ p }) => `Bulut yedeği yükleniyor · %${p}`,
        relayUploadFailed: 'Bulut yedeği yüklenemedi · yalnızca P2P',
        relayPartial: ({ p }) => `Bulut yedeği eksik (%${p})`,
        relayReady: ({ time }) => `Bulut yedeği hazır · son cihaz çıktıktan sonra ${time} saklanır`,
        relayExpired: 'Bulut yedeğinin süresi doldu',
        relayOff: 'Bulut yedeği kapalı · yalnızca P2P',
        minShort: 'dk',
        hourShort: 'sa',
        allReceived: 'Tüm dosyalar alındı',
        badKey: 'Bağlantıdaki anahtar geçersiz; bulut yedeği açılamadı',
        relayFailed: 'Bulut yedeğinden indirme başarısız',
        noFiles: 'Lütfen en az bir dosya seç',
        foldersSkipped: 'Klasörler desteklenmiyor, önce zip yap',
        leaveConfirm: 'Bu cihaz şu an kaynak. Ayrılırsan diğerleri dosyaları alamayabilir. Devam edilsin mi?',
        stopConfirm: 'Paylaşım durdurulsun ve bulut yedeği silinsin mi?',
        noWebrtc: 'Tarayıcın WebRTC desteklemiyor',
        shareTitle: 'Dosya paylaşımı',
    },
    en: {
        eyebrow: 'Device to device · Free · No sign-up',
        title: 'Share files instantly',
        subtitle: 'Device to device, without uploading to a server. Send the link and let the browser do the rest.',
        dropTitle: 'Drop files here',
        dropHint: 'click to browse or paste files/code/text with Ctrl/⌘+V — any type, as many as you like',
        pasted: ({ n }) => `${n} file${n === 1 ? '' : 's'} pasted`,
        textPasted: 'Text added',
        codePasted: ({ lang }) => `${lang} code added`,
        textItem: 'Text',
        nTexts: ({ n }) => `${n} text${n === 1 ? '' : 's'}`,
        lines: ({ n }) => `${n} line${n === 1 ? '' : 's'}`,
        chars: ({ n }) => `${n} char${n === 1 ? '' : 's'}`,
        downloadAs: ({ ext }) => `Download as .${ext}`,
        textCopied: 'Text copied',
        textCopyFailed: 'Could not copy text',
        chooseFiles: 'Choose files',
        clearAll: 'Clear',
        nFiles: ({ n }) => `${n} file${n === 1 ? '' : 's'}`,
        relayOption: 'Cloud backup',
        relayOptionHint: ({ ttl, max }) =>
            `Even if everyone leaves, files stay available end-to-end encrypted for ${ttl} (max ${max}).`,
        relayTooBig: ({ max }) => `Total size exceeds the cloud backup limit (${max}); P2P only.`,
        share: 'Create share link',
        feat1: 'Direct WebRTC transfer, no size limit',
        feat2: 'The share lives as long as one device is online',
        feat3: 'End-to-end encrypted, the server cannot read files',
        shareLink: 'Share link',
        copy: 'Copy',
        copied: 'Link copied',
        copyFailed: 'Could not copy, select the link manually',
        keepOpen: 'Files are shared while this tab stays open. Every device that receives all files automatically becomes a source too.',
        files: 'Files',
        downloadAll: 'Download all',
        download: 'Download',
        waitingManifest: 'Waiting for the file list…',
        newShare: 'New share',
        stopShare: 'Stop sharing',
        footer: 'Device to device over WebRTC · Files are never uploaded to a server',
        ready: 'Ready',
        waiting: 'Queued',
        roleHost: 'Source',
        roleClient: 'Receiver',
        roleSeed: 'Backup source',
        starting: 'Preparing…',
        hosting: 'Sharing · waiting for receivers',
        hostingActive: ({ n }) => `Sharing · ${n} device${n === 1 ? '' : 's'} connected`,
        connecting: 'Connecting to the sender…',
        reconnecting: 'Reconnecting…',
        connected: 'Connected',
        downloading: 'Receiving files…',
        seeding: 'All files received · this device is now helping to share',
        sourceOffline: 'Sender is offline · retrying…',
        searching: 'Looking for the share…',
        notFound: 'No source is online and no cloud backup was found · waiting…',
        serverDown: 'Cannot reach the signaling server · retrying…',
        serverReconnecting: 'Lost the signaling server · running transfers continue',
        takingOver: 'Taking over the share on this device…',
        relayDownloading: 'Source offline · downloading from the cloud backup…',
        relayWaiting: 'Cloud backup is not complete yet · waiting…',
        relayUploading: ({ p }) => `Uploading cloud backup · ${p}%`,
        relayUploadFailed: 'Cloud backup failed · P2P only',
        relayPartial: ({ p }) => `Cloud backup incomplete (${p}%)`,
        relayReady: ({ time }) => `Cloud backup ready · kept for ${time} after the last device leaves`,
        relayExpired: 'Cloud backup expired',
        relayOff: 'Cloud backup off · P2P only',
        minShort: 'min',
        hourShort: 'h',
        allReceived: 'All files received',
        badKey: 'The key in the link is invalid; cloud backup unavailable',
        relayFailed: 'Download from the cloud backup failed',
        noFiles: 'Please select at least one file',
        foldersSkipped: 'Folders are not supported, zip them first',
        leaveConfirm: 'This device is the current source. Others may not get the files if you leave. Continue?',
        stopConfirm: 'Stop sharing and delete the cloud backup?',
        noWebrtc: 'Your browser does not support WebRTC',
        shareTitle: 'File share',
    },
};

let lang = (() => {
    try {
        const saved = localStorage.getItem('p2ps:lang');
        if (saved === 'tr' || saved === 'en') return saved;
    } catch { /* storage disabled */ }
    return (navigator.language || '').toLowerCase().startsWith('tr') ? 'tr' : 'en';
})();

function t(key, vars = {}) {
    const value = I18N[lang][key] ?? I18N.en[key] ?? key;
    return typeof value === 'function' ? value(vars) : value;
}

/* ------------------------------------------------------------------ state */

const S = {
    pending: [],
    room: null, // { id, keyStr, key }
    originLocal: false,
    ownerToken: null,
    files: [],
    role: null, // 'host' | 'client' | null
    status: { key: 'starting', tone: 'busy', vars: {} },
    hostPeer: null,
    clientPeer: null,
    hostConn: null,
    hostSeen: 0,
    clients: new Map(),
    active: -1,
    mode: 'p2p', // 'p2p' | 'relay'
    relayAbort: null,
    relayBusy: false,
    retries: 0,
    retryTimer: null,
    connecting: false,
    claiming: false,
    peersOnline: 1,
    leaving: false,
    finished: false,
    touchTimer: null,
    renderQueued: false,
    iceServers: null,
    relay: { config: null, upload: null, remote: null },
    stats: { bytes: 0, lastBytes: 0, lastAt: 0, speed: 0 },
};

const el = {};

/* ------------------------------------------------------------------ utils */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const abortError = () => new DOMException('Aborted', 'AbortError');

function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) {
        if (child != null) node.append(child);
    }
    return node;
}

const icon = (cls) => h('i', { class: cls });

function randomString(length) {
    const limit = 256 - (256 % ROOM_ALPHABET.length);
    let out = '';
    while (out.length < length) {
        for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
            if (b < limit && out.length < length) out += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
        }
    }
    return out;
}

const b64url = {
    encode(bytes) {
        let s = '';
        for (const b of bytes) s += String.fromCharCode(b);
        return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    decode(str) {
        let s = str.replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    },
};

function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const v = bytes / 1024 ** i;
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function formatDuration(ms) {
    const minutes = Math.max(1, Math.ceil(ms / 60000));
    if (minutes < 60) return `${minutes} ${t('minShort')}`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} ${t('hourShort')} ${rest} ${t('minShort')}` : `${hours} ${t('hourShort')}`;
}

function toast(message, type = 'success') {
    const node = h('div', { class: `toast ${type}`, text: message });
    el.toasts.append(node);
    setTimeout(() => {
        node.classList.add('out');
        setTimeout(() => node.remove(), 300);
    }, 3200);
}

const ICONS = [
    [/^(jpe?g|png|gif|svg|webp|bmp|ico|heic|avif)$/, 'fas fa-image'],
    [/^(mp4|avi|mov|wmv|flv|mkv|webm)$/, 'fas fa-file-video'],
    [/^(mp3|wav|ogg|flac|m4a|aac)$/, 'fas fa-file-audio'],
    [/^(zip|rar|7z|tar|gz|bz2|xz)$/, 'fas fa-file-zipper'],
    [/^pdf$/, 'fas fa-file-pdf'],
    [/^docx?$/, 'fas fa-file-word'],
    [/^(xlsx?|csv)$/, 'fas fa-file-excel'],
    [/^pptx?$/, 'fas fa-file-powerpoint'],
    [/^(txt|md|markdown|rtf)$/, 'fas fa-file-lines'],
    [/^(jsx?|tsx?|mjs)$/, 'fab fa-js'],
    [/^html?$/, 'fab fa-html5'],
    [/^(css|scss|sass|less)$/, 'fab fa-css3-alt'],
    [/^py$/, 'fab fa-python'],
    [/^java$/, 'fab fa-java'],
    [/^php$/, 'fab fa-php'],
    [/^rs$/, 'fab fa-rust'],
    [/^swift$/, 'fab fa-swift'],
    [/^(c|cpp|h|hpp|go|rb|kt|kts|cs|sh|json|xml|ya?ml|toml)$/, 'fas fa-file-code'],
    [/^sql$/, 'fas fa-database'],
    [/^(exe|app|dmg|msi|deb)$/, 'fas fa-gear'],
    [/^(apk|ipa)$/, 'fas fa-mobile-screen'],
    [/^(ttf|otf|woff2?)$/, 'fas fa-font'],
];

const TEXT_MIME_PREFIX = 'text/plain;p2ps=text';
const TEXT_PREVIEW_MAX = 512 * 1024;
const CODE_HIGHLIGHT_MAX = 64 * 1024;

const CODE_LANGS = {
    php:        { label: 'PHP',        ext: 'php',   icon: 'fab fa-php' },
    python:     { label: 'Python',     ext: 'py',    icon: 'fab fa-python' },
    html:       { label: 'HTML',       ext: 'html',  icon: 'fab fa-html5' },
    css:        { label: 'CSS',        ext: 'css',   icon: 'fab fa-css3-alt' },
    typescript: { label: 'TypeScript', ext: 'ts',    icon: 'fab fa-js' },
    javascript: { label: 'JavaScript', ext: 'js',    icon: 'fab fa-js' },
    rust:       { label: 'Rust',       ext: 'rs',    icon: 'fab fa-rust' },
    go:         { label: 'Go',         ext: 'go',    icon: 'fas fa-file-code' },
    java:       { label: 'Java',       ext: 'java',  icon: 'fab fa-java' },
    swift:      { label: 'Swift',      ext: 'swift', icon: 'fab fa-swift' },
    cpp:        { label: 'C/C++',      ext: 'cpp',   icon: 'fas fa-file-code' },
    csharp:     { label: 'C#',         ext: 'cs',    icon: 'fas fa-file-code' },
    sql:        { label: 'SQL',        ext: 'sql',   icon: 'fas fa-database' },
    json:       { label: 'JSON',       ext: 'json',  icon: 'fas fa-file-code' },
    bash:       { label: 'Shell',      ext: 'sh',    icon: 'fas fa-terminal' },
    yaml:       { label: 'YAML',       ext: 'yml',   icon: 'fas fa-file-code' },
};

const CODE_KEYWORDS = {
    php: new Set(['abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class', 'clone', 'const', 'continue', 'declare', 'default', 'do', 'echo', 'else', 'elseif', 'empty', 'enddeclare', 'endfor', 'endforeach', 'endif', 'endswitch', 'endwhile', 'enum', 'extends', 'final', 'finally', 'fn', 'for', 'foreach', 'function', 'global', 'goto', 'if', 'implements', 'include', 'include_once', 'instanceof', 'interface', 'isset', 'list', 'match', 'namespace', 'new', 'or', 'print', 'private', 'protected', 'public', 'readonly', 'require', 'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'try', 'unset', 'use', 'var', 'while', 'yield', 'true', 'false', 'null']),
    python: new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield']),
    javascript: new Set(['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield']),
    typescript: new Set(['abstract', 'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class', 'const', 'continue', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'infer', 'instanceof', 'interface', 'is', 'keyof', 'let', 'module', 'namespace', 'never', 'new', 'null', 'number', 'object', 'of', 'override', 'private', 'protected', 'public', 'readonly', 'return', 'satisfies', 'set', 'static', 'string', 'super', 'switch', 'symbol', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'unique', 'unknown', 'var', 'void', 'while', 'yield']),
    rust: new Set(['as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while']),
    go: new Set(['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil']),
    java: new Set(['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'false', 'try', 'var', 'void', 'volatile', 'while']),
    swift: new Set(['actor', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'continue', 'default', 'defer', 'deinit', 'do', 'else', 'enum', 'extension', 'fallthrough', 'false', 'fileprivate', 'for', 'func', 'guard', 'if', 'import', 'in', 'init', 'inout', 'internal', 'is', 'let', 'nil', 'open', 'operator', 'private', 'protocol', 'public', 'repeat', 'rethrows', 'return', 'self', 'Self', 'some', 'static', 'struct', 'subscript', 'super', 'switch', 'throw', 'throws', 'true', 'try', 'typealias', 'var', 'where', 'while']),
    cpp: new Set(['alignas', 'alignof', 'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const', 'constexpr', 'continue', 'default', 'delete', 'do', 'double', 'else', 'enum', 'explicit', 'export', 'extern', 'false', 'float', 'for', 'friend', 'goto', 'if', 'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'nullptr', 'operator', 'private', 'protected', 'public', 'register', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try', 'typedef', 'typename', 'union', 'unsigned', 'using', 'virtual', 'void', 'volatile', 'while']),
    csharp: new Set(['abstract', 'as', 'async', 'await', 'base', 'bool', 'break', 'byte', 'case', 'catch', 'char', 'checked', 'class', 'const', 'continue', 'decimal', 'default', 'delegate', 'do', 'double', 'else', 'enum', 'event', 'explicit', 'extern', 'false', 'finally', 'fixed', 'float', 'for', 'foreach', 'goto', 'if', 'implicit', 'in', 'int', 'interface', 'internal', 'is', 'lock', 'long', 'namespace', 'new', 'null', 'object', 'operator', 'out', 'override', 'params', 'private', 'protected', 'public', 'readonly', 'record', 'ref', 'return', 'sbyte', 'sealed', 'short', 'sizeof', 'static', 'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'uint', 'ulong', 'unchecked', 'unsafe', 'ushort', 'using', 'var', 'virtual', 'void', 'volatile', 'while']),
    sql: new Set(['SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX', 'VIEW', 'ALTER', 'DROP', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'ON', 'AS', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'LIKE', 'BETWEEN', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT', 'UNION', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'DEFAULT', 'UNIQUE', 'CHECK', 'DESC', 'ASC', 'EXISTS', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX']),
    bash: new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', 'function', 'return', 'local', 'export', 'readonly', 'declare', 'unset', 'shift', 'exit', 'break', 'continue', 'true', 'false', 'echo', 'cd', 'sudo', 'git', 'npm', 'npx', 'yarn', 'pnpm', 'docker', 'kubectl', 'curl', 'wget', 'brew', 'apt', 'pip', 'pip3', 'cargo', 'wrangler', 'mkdir', 'rm', 'cp', 'mv', 'ls', 'cat', 'grep', 'awk', 'sed', 'chmod', 'ssh', 'tar']),
};

const EXT_TO_LANG = {
    php: 'php',
    py: 'python', pyw: 'python',
    html: 'html', htm: 'html', xml: 'html',
    css: 'css', scss: 'css', sass: 'css', less: 'css',
    ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    rs: 'rust',
    go: 'go',
    java: 'java', kt: 'java', kts: 'java',
    swift: 'swift',
    c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    cs: 'csharp',
    sql: 'sql',
    json: 'json', jsonc: 'json',
    sh: 'bash', bash: 'bash', zsh: 'bash',
    yml: 'yaml', yaml: 'yaml', toml: 'yaml',
};

const PLAIN_TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'log', 'ini', 'env', 'conf', 'cfg', 'gitignore', 'htaccess']);

const isTextShare = (file) => file.type === TEXT_MIME_PREFIX || file.type.startsWith(`${TEXT_MIME_PREFIX};`);

function fileExt(file) {
    const name = file.name || '';
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function textShareLang(file) {
    if (!isTextShare(file)) return null;
    const match = file.type.match(/(?:^|;)lang=([a-z0-9]+)(?:;|$)/);
    return match && CODE_LANGS[match[1]] ? match[1] : null;
}

function previewTextLang(file) {
    if (isTextShare(file)) return textShareLang(file);
    return EXT_TO_LANG[fileExt(file)] || null;
}

function isPreviewableText(file) {
    if (isTextShare(file)) return true;
    if (!file.size || file.size > TEXT_PREVIEW_MAX) return false;
    if (file.type && file.type.startsWith('image/')) return false;
    const ext = fileExt(file);
    if (EXT_TO_LANG[ext] || PLAIN_TEXT_EXTS.has(ext)) return true;
    if (file.type && file.type.startsWith('text/')) return true;
    return false;
}

function textShareExt(file) {
    const codeLang = textShareLang(file);
    return codeLang ? CODE_LANGS[codeLang].ext : 'txt';
}

function textShareTitle(file) {
    if (!isTextShare(file)) return file.name;
    const codeLang = textShareLang(file);
    return codeLang ? CODE_LANGS[codeLang].label : t('textItem');
}

function textMetrics(text, size) {
    const lineCount = text.split('\n').length;
    const parts = [];
    if (lineCount > 1) parts.push(t('lines', { n: lineCount }));
    parts.push(t('chars', { n: text.length }));
    if (size != null) parts.push(formatBytes(size));
    return parts.join(' · ');
}

function detectCodeLang(text) {
    const s = text.trim();
    if (!s || s.length < 4) return null;

    if ((s[0] === '{' && s[s.length - 1] === '}') || (s[0] === '[' && s[s.length - 1] === ']')) {
        try {
            const parsed = JSON.parse(s);
            if (parsed && typeof parsed === 'object') return 'json';
        } catch { /* not json */ }
    }

    if (/<\?(php|=)/i.test(s)) return 'php';
    if (/^<!DOCTYPE\s+html\b/i.test(s)) return 'html';
    const shebang = s.match(/^#!\s*[^\n]+/);
    if (shebang) {
        if (/python/i.test(shebang[0])) return 'python';
        if (/php/i.test(shebang[0])) return 'php';
        if (/(node|deno|bun)/i.test(shebang[0])) return 'javascript';
        if (/(ba|z|da)?sh\b/i.test(shebang[0])) return 'bash';
    }

    const scores = {};
    const add = (id, pts) => { scores[id] = (scores[id] || 0) + pts; };
    const hit = (re, id, pts) => { if (re.test(s)) add(id, pts); };

    // PHP
    hit(/\$[a-zA-Z_]\w*\s*=/, 'php', 3);
    hit(/\$[a-zA-Z_]\w*->\w+/, 'php', 4);
    hit(/\bfunction\s+\w+\s*\([^)]*\$[a-zA-Z_]/, 'php', 5);
    hit(/\b(echo\s+['"$]|foreach\s*\([^)]+\s+as\s+\$|__construct\b|::class\b|array\s*\()/, 'php', 4);
    hit(/^\s*(namespace|use)\s+[A-Z][\w\\]+;/m, 'php', 4);
    hit(/=>\s*['"$\[\d]/, 'php', 2);

    // Python
    hit(/^\s*(async\s+)?def\s+\w+\s*\([^)]*\)\s*(->\s*[^:]+)?\s*:/m, 'python', 6);
    hit(/^\s*class\s+\w+(\([^)]*\))?\s*:/m, 'python', 5);
    hit(/^\s*from\s+[\w.]+\s+import\s+/m, 'python', 5);
    hit(/^\s*import\s+[\w., ]+\s*$/m, 'python', 3);
    hit(/^\s*(elif\b[^:]*:|except\b[^:]*:|with\s+.+\s+as\s+\w+:)/m, 'python', 5);
    hit(/^\s*(for\s+\w+\s+in\s+.+:|while\s+.+:)\s*$/m, 'python', 3);
    hit(/\bself\.\w+/, 'python', 4);
    hit(/\b(print|len|range|enumerate|isinstance)\s*\(/, 'python', 2);
    hit(/__name__\s*==\s*['"]__main__['"]/, 'python', 6);
    hit(/^\s*@\w+(\([^)]*\))?\s*$/m, 'python', 2);
    if (/[{};]/.test(s) && /\b(const|let|var|function|public|fn)\b/.test(s)) add('python', -4);

    // Rust
    hit(/\b(pub\s+)?(async\s+)?fn\s+\w+\s*(<[^>]+>)?\s*\([^)]*\)\s*(->\s*[^{]+)?\s*\{/, 'rust', 6);
    hit(/\blet\s+mut\s+\w+/, 'rust', 5);
    hit(/\b(impl\b|pub\s+(struct|enum|trait|mod|use)\b|match\s+[^{]+\{)/, 'rust', 5);
    hit(/\b(println!|eprintln!|format!|vec!|panic!|assert_eq!)/, 'rust', 5);
    hit(/#\[(derive|cfg|allow|test)\b/, 'rust', 5);
    hit(/\b(Option<|Result<|Vec<|Box<|&mut\b|&str\b|::new\(\)|\.unwrap\(\))/, 'rust', 3);
    hit(/^\s*use\s+[\w:]+(::\{[^}]+\})?;/m, 'rust', 4);

    // HTML
    const htmlCloseTags = (s.match(/<\/(html|head|body|div|span|section|article|header|footer|main|nav|form|table|thead|tbody|tr|td|th|ul|ol|li|script|style|button|a|p|h[1-6]|label|select|option|dialog)\s*>/gi) || []).length;
    if (htmlCloseTags >= 1) add('html', Math.min(8, htmlCloseTags * 3));
    hit(/<(html|head|body|div|span|section|header|footer|main|nav|form|input|button|img|link|meta|script|style|table|ul|li|h[1-6])\b[^>]*>/i, 'html', 3);
    hit(/\b(class|href|src|id|data-[\w-]+)=["'][^"']*["']/, 'html', 2);
    if (/\b(import\s+.+\s+from\s+['"]|export\s+(default\s+)?function|className=)/.test(s)) add('html', -6);

    // CSS
    const cssProps = (s.match(/\b(display|flex-direction|justify-content|align-items|background(-color|-image)?|color|border(-radius|-color)?|font-(size|family|weight)|grid-template-\w+|margin(-\w+)?|padding(-\w+)?|position|z-index|box-sizing|transition|transform|opacity|width|height|max-width|min-height|gap|overflow)\s*:\s*[^;{}]+;/gi) || []).length;
    if (cssProps >= 2) add('css', Math.min(9, cssProps * 2 + 2));
    else if (cssProps === 1 && /\{[^}]*\}/.test(s)) add('css', 3);
    hit(/@(media|keyframes|import|supports|layer|font-face)\b/, 'css', 5);
    hit(/(:root|::(before|after)|:(hover|focus|active|nth-child))\b/, 'css', 3);
    hit(/var\(--[\w-]+\)|--[\w-]+\s*:/, 'css', 3);
    if (/\b(const|let|var|function|return|import\s+\w|class\s+\w+\s*\{)/.test(s)) add('css', -6);

    // JavaScript & TypeScript
    let jsPts = 0;
    if (/\b(const|let)\s+[\w\{\[\s,]+\s*=/.test(s)) jsPts += 3;
    if (/=>\s*(\{|\(|[a-zA-Z0-9_'"`])/.test(s)) jsPts += 3;
    if (/\b(document\.(querySelector|getElementById|createElement)|window\.addEventListener|console\.(log|warn|error)|localStorage\.|addEventListener\()/.test(s)) jsPts += 4;
    if (/\b(import\s+.+\s+from\s+['"]|export\s+(default\s+)?(function|const|class|async)|module\.exports|require\(['"])/.test(s)) jsPts += 4;
    if (/\b(async\s+)?function\s+\w*\s*\([^)]*\)\s*\{/.test(s)) jsPts += 3;
    if (/===|!==/.test(s)) jsPts += 2;
    if (/\b(await\s+\w+|new\s+Promise\(|JSON\.(parse|stringify)\()/.test(s)) jsPts += 2;
    if (jsPts) add('javascript', jsPts);

    let tsPts = 0;
    if (/\b(interface\s+\w+\s*(extends\s+\w+\s*)?\{|type\s+\w+(<[^>]+>)?\s*=|enum\s+\w+\s*\{)/.test(s)) tsPts += 5;
    if (/:\s*(string|number|boolean|void|any|unknown|never|Record<|Promise<|Array<|Partial<|Readonly<)\b/.test(s)) tsPts += 4;
    if (/\b(readonly\s+\w+|as\s+const\b|implements\s+\w+|keyof\s+\w+|satisfies\s+\w+)/.test(s)) tsPts += 3;
    if (tsPts > 0) add('typescript', tsPts + Math.min(jsPts, 6));

    // Go
    hit(/^\s*package\s+[a-z]\w*\s*$/m, 'go', 5);
    hit(/\bfunc\s+(\([^)]+\)\s*)?\w+\s*\([^)]*\)/, 'go', 5);
    hit(/\b(fmt\.(Print|Println|Printf|Sprintf|Errorf)|if\s+err\s*!=\s*nil|defer\s+\w+|chan\s+\w+)/, 'go', 5);
    hit(/\w+\s*:=\s*\S/, 'go', 3);

    // Java
    hit(/^\s*package\s+[\w.]+;/m, 'java', 5);
    hit(/\bpublic\s+(static\s+)?(class|interface|void|final)\b/, 'java', 5);
    hit(/\bSystem\.out\.print(ln)?\(/, 'java', 6);
    hit(/\b(ArrayList<|HashMap<|String\[\]|@Override\b)/, 'java', 4);

    // Swift
    hit(/\bimport\s+(Foundation|SwiftUI|UIKit|Combine)\b/, 'swift', 6);
    hit(/\bfunc\s+\w+\s*\([^)]*\)\s*(async\s+)?(throws\s+)?(->\s*[\w\[\]?]+)?\s*\{/, 'swift', 5);
    hit(/\b(guard\s+let|if\s+let|@State\b|@Published\b|@Observable\b|struct\s+\w+\s*:\s*View)\b/, 'swift', 5);

    // C / C++
    hit(/^\s*#include\s*[<"][\w./]+[>"]/m, 'cpp', 7);
    hit(/\b(std::\w+|cout\s*<<|cin\s*>>|printf\s*\(|malloc\s*\(|nullptr\b)/, 'cpp', 5);
    hit(/\bint\s+main\s*\(/, 'cpp', 5);

    // C#
    hit(/^\s*using\s+System(\.[\w.]+)?;\s*$/m, 'csharp', 6);
    hit(/\b(Console\.Write(Line)?\(|async\s+Task\b|IEnumerable<|\{\s*get;\s*set;\s*\})/, 'csharp', 5);
    hit(/^\s*namespace\s+[\w.]+\s*[;{]/m, 'csharp', 3);

    // SQL
    if (/\bSELECT\b[\s\S]+\bFROM\b/i.test(s)) add('sql', 5);
    hit(/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(TABLE|INDEX|VIEW)|ALTER\s+TABLE|DROP\s+TABLE)\b/i, 'sql', 6);
    hit(/\b((INNER|LEFT|RIGHT|FULL)\s+JOIN|GROUP\s+BY|ORDER\s+BY|HAVING|PRIMARY\s+KEY|FOREIGN\s+KEY)\b/i, 'sql', 3);

    // Bash / Shell
    const shellCmds = (s.match(/^\s*(sudo\s+)?(npm|npx|yarn|pnpm|git|docker|kubectl|curl|wget|brew|apt(-get)?|pip3?|cargo|wrangler|chmod|chown|mkdir|rm|cp|mv|ls|cd|grep|awk|sed|ssh|scp|tar|echo|export)\s+/gm) || []).length;
    if (shellCmds >= 1) add('bash', Math.min(8, shellCmds * 3 + 1));
    hit(/^\s*(if\s+\[\[?|for\s+\w+\s+in\s+|fi\s*$|done\s*$|esac\s*$)/m, 'bash', 4);
    hit(/\|\s*(grep|awk|sed|jq|sort|head|tail|xargs|wc)\b/, 'bash', 3);

    // YAML
    const lines = s.split('\n');
    if (lines.length >= 2 && !/[{};]/.test(s)) {
        const kvLines = lines.filter((l) => /^\s*[a-z_][a-z0-9_.-]*:\s*(\S.*)?$/.test(l)).length;
        const indented = lines.some((l) => /^(  |\t)+([a-z_][a-z0-9_.-]*:|-\s+\S)/.test(l));
        if (s.startsWith('---\n') || (kvLines >= 2 && indented)) add('yaml', 5);
    }

    let best = null;
    let bestScore = 3;
    for (const [id, score] of Object.entries(scores)) {
        if (score > bestScore) {
            bestScore = score;
            best = id;
        }
    }
    return best;
}

function appendTokens(frag, text, regex, classify) {
    let last = 0;
    for (const m of text.matchAll(regex)) {
        if (m.index > last) frag.append(text.slice(last, m.index));
        const cls = classify(m, text);
        if (cls) frag.append(h('span', { class: cls, text: m[0] }));
        else frag.append(m[0]);
        last = m.index + m[0].length;
    }
    if (last < text.length) frag.append(text.slice(last));
}

function highlightCode(code, codeLang) {
    const frag = document.createDocumentFragment();
    if (codeLang === 'html') {
        const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/?[a-zA-Z][\w:-]*(?:"[^"]*"|'[^']*'|[^>"'])*\/?>/gi;
        let last = 0;
        for (const m of code.matchAll(re)) {
            if (m.index > last) frag.append(code.slice(last, m.index));
            const tok = m[0];
            if (tok.startsWith('<!--')) {
                frag.append(h('span', { class: 'tok-com', text: tok }));
            } else if (/^<!DOCTYPE/i.test(tok)) {
                frag.append(h('span', { class: 'tok-tag', text: tok }));
            } else {
                const tagMatch = tok.match(/^(<\/?)([a-zA-Z][\w:-]*)/);
                if (tagMatch) {
                    frag.append(tagMatch[1], h('span', { class: 'tok-tag', text: tagMatch[2] }));
                    appendTokens(
                        frag,
                        tok.slice(tagMatch[0].length),
                        /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[a-zA-Z_:][\w:.-]*(?=\s*=)/g,
                        (im) => (im[0][0] === '"' || im[0][0] === "'" ? 'tok-str' : 'tok-attr'),
                    );
                } else {
                    frag.append(tok);
                }
            }
            last = m.index + tok.length;
        }
        if (last < code.length) frag.append(code.slice(last));
        return frag;
    }

    if (codeLang === 'css') {
        appendTokens(
            frag,
            code,
            /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[a-zA-Z-]+|--[\w-]+|[a-zA-Z-]+(?=\s*:)|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms|deg|fr)?\b|[.#][a-zA-Z_][\w-]*|::?[a-zA-Z-]+/g,
            (m) => {
                const tok = m[0];
                if (tok.startsWith('/*')) return 'tok-com';
                if (tok[0] === '"' || tok[0] === "'") return 'tok-str';
                if (tok[0] === '@') return 'tok-kw';
                if (tok.startsWith('--')) return 'tok-attr';
                if (tok[0] === '#' && /^#[0-9a-fA-F]{3,8}$/.test(tok)) return 'tok-num';
                if (/^\d/.test(tok)) return 'tok-num';
                if (tok[0] === '.' || tok[0] === '#' || tok[0] === ':') return 'tok-tag';
                return 'tok-attr';
            },
        );
        return frag;
    }

    if (codeLang === 'json') {
        appendTokens(
            frag,
            code,
            /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g,
            (m, src) => {
                const tok = m[0];
                if (tok[0] === '"') return /^\s*:/.test(src.slice(m.index + tok.length)) ? 'tok-attr' : 'tok-str';
                if (tok === 'true' || tok === 'false' || tok === 'null') return 'tok-kw';
                return 'tok-num';
            },
        );
        return frag;
    }

    if (codeLang === 'yaml') {
        appendTokens(
            frag,
            code,
            /#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[a-zA-Z_][\w.-]*(?=\s*:)|\b(?:true|false|null|yes|no)\b|\b\d+(?:\.\d+)?\b/gm,
            (m) => {
                const tok = m[0];
                if (tok[0] === '#') return 'tok-com';
                if (tok[0] === '"' || tok[0] === "'") return 'tok-str';
                if (/^(true|false|null|yes|no)$/.test(tok)) return 'tok-kw';
                if (/^\d/.test(tok)) return 'tok-num';
                return 'tok-attr';
            },
        );
        return frag;
    }

    if (codeLang === 'sql') {
        appendTokens(
            frag,
            code,
            /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\b\d+(?:\.\d+)?\b|\b[a-zA-Z_]\w*\b/g,
            (m) => {
                const tok = m[0];
                if (tok.startsWith('--') || tok.startsWith('/*')) return 'tok-com';
                if (tok[0] === "'" || tok[0] === '"') return 'tok-str';
                if (/^\d/.test(tok)) return 'tok-num';
                return CODE_KEYWORDS.sql.has(tok.toUpperCase()) ? 'tok-kw' : null;
            },
        );
        return frag;
    }

    const kw = CODE_KEYWORDS[codeLang] || new Set();
    const hashComments = codeLang === 'python' || codeLang === 'bash' || codeLang === 'php';
    const re = hashComments
        ? /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|<\?php|<\?=|\?>|@[a-zA-Z_]\w*|\$[a-zA-Z_]\w*|\b0x[0-9a-fA-F_]+\b|\b\d[\d_]*(?:\.[\d_]+)?\b|\b[a-zA-Z_]\w*\b/g
        : /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#\[[^\]]+\]|#\s*include\b|@[a-zA-Z_]\w*|\b[a-z_]\w*!|\b0x[0-9a-fA-F_]+\b|\b\d[\d_]*(?:\.[\d_]+)?\b|\b[a-zA-Z_]\w*\b/g;

    appendTokens(frag, code, re, (m, src) => {
        const tok = m[0];
        if (tok.startsWith('//') || tok.startsWith('/*') || (hashComments && tok[0] === '#')) return 'tok-com';
        if (tok[0] === '"' || tok[0] === "'" || tok[0] === '`') return 'tok-str';
        if (tok.startsWith('<?') || tok === '?>' || tok.startsWith('#[') || tok.startsWith('#') || tok[0] === '@' || tok.endsWith('!')) return 'tok-tag';
        if (tok[0] === '$') return 'tok-attr';
        if (/^\d/.test(tok)) return 'tok-num';
        if (kw.has(tok)) return 'tok-kw';
        if (/^\s*\(/.test(src.slice(m.index + tok.length))) return 'tok-fn';
        return null;
    });
    return frag;
}

function renderTextPreview(box, text, codeLang) {
    const truncated = text.length > TEXT_PREVIEW_MAX;
    const display = truncated ? `${text.slice(0, TEXT_PREVIEW_MAX)}\n…` : text;
    box.classList.toggle('code-preview', Boolean(codeLang));
    if (codeLang && display.length <= CODE_HIGHLIGHT_MAX) {
        box.replaceChildren(highlightCode(display, codeLang));
    } else {
        box.textContent = display;
    }
}

function iconClass(file) {
    if (isTextShare(file)) {
        const codeLang = textShareLang(file);
        return codeLang ? CODE_LANGS[codeLang].icon : 'fas fa-align-left';
    }
    if (file.type.startsWith('image/')) return 'fas fa-image';
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    const match = ICONS.find(([re]) => re.test(ext));
    return match ? match[1] : 'fas fa-file';
}

const isPreviewable = (file) => file.type.startsWith('image/') && file.size < 50 * 1024 * 1024;
const fileMeta = (f) => ({ name: f.name, size: f.size, type: f.type, lastModified: f.lastModified });
const allDone = () => S.files.length > 0 && S.files.every((f) => f.blob);
const totalSize = (files) => files.reduce((sum, f) => sum + f.size, 0);
const ownerKey = (roomId) => `p2ps:owner:${roomId}`;
const shareUrl = () => `${location.origin}${location.pathname}?r=${S.room.id}#${S.room.keyStr}`;

function storage(action, key, value) {
    try {
        if (action === 'get') return localStorage.getItem(key);
        if (action === 'set') localStorage.setItem(key, value);
        if (action === 'remove') localStorage.removeItem(key);
    } catch { /* storage disabled */ }
    return null;
}

/* ------------------------------------------------------------------ crypto */

const Crypto = {
    importKey: (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']),
    aad: (roomId, part) => new TextEncoder().encode(`${roomId}:${part}`),
    async encrypt(key, data, aad) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data));
        const out = new Uint8Array(iv.length + ct.length);
        out.set(iv);
        out.set(ct, iv.length);
        return out;
    },
    decrypt(key, data, aad) {
        const bytes = new Uint8Array(data);
        return crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: aad },
            key,
            bytes.subarray(12),
        );
    },
};

/* ------------------------------------------------------------------ relay api */

const Relay = {
    base: '/api/relay',

    async config() {
        try {
            const res = await fetch(`${this.base}/config`, { cache: 'no-store' });
            if (!res.ok) return null;
            const data = await res.json();
            return data.enabled ? data : null;
        } catch {
            return null;
        }
    },

    async create(roomId, token, bytes, chunks, body) {
        const res = await fetch(`${this.base}/${roomId}`, {
            method: 'POST',
            headers: { 'x-owner-token': token, 'x-total-bytes': String(bytes), 'x-total-chunks': String(chunks) },
            body,
        });
        if (!res.ok) throw new Error(`relay create failed: ${res.status}`);
        return res.json();
    },

    async put(roomId, n, token, body) {
        let lastError;
        for (let attempt = 0; attempt < 5; attempt++) {
            if (attempt) await sleep(1000 * 2 ** (attempt - 1));
            let res;
            try {
                res = await fetch(`${this.base}/${roomId}/${n}`, { method: 'PUT', headers: { 'x-owner-token': token }, body });
            } catch (e) {
                lastError = e;
                continue;
            }
            if (res.ok) return;
            lastError = new Error(`relay put failed: ${res.status}`);
            if (res.status < 500 && res.status !== 429) break;
        }
        throw lastError;
    },

    async info(roomId) {
        try {
            const res = await fetch(`${this.base}/${roomId}`, { cache: 'no-store' });
            if (!res.ok) return null;
            return {
                body: await res.arrayBuffer(),
                expiresAt: Number(res.headers.get('x-expires-at')) || 0,
                total: Number(res.headers.get('x-total-chunks')) || 0,
                uploaded: Number(res.headers.get('x-uploaded-chunks')) || 0,
            };
        } catch {
            return null;
        }
    },

    async chunk(roomId, n, signal) {
        const res = await fetch(`${this.base}/${roomId}/${n}`, { cache: 'no-store', signal });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`relay get failed: ${res.status}`);
        return res.arrayBuffer();
    },

    async touch(roomId) {
        try {
            const res = await fetch(`${this.base}/${roomId}/touch`, { method: 'POST' });
            return res.ok ? res.json() : null;
        } catch {
            return null;
        }
    },

    async remove(roomId, token) {
        try {
            await fetch(`${this.base}/${roomId}`, { method: 'DELETE', headers: { 'x-owner-token': token } });
        } catch { /* best effort */ }
    },
};

async function decryptManifest(info) {
    const plain = await Crypto.decrypt(S.room.key, info.body, Crypto.aad(S.room.id, 'manifest'));
    return JSON.parse(new TextDecoder().decode(plain));
}

/* ------------------------------------------------------------------ peers */

async function getIceServers() {
    if (S.iceServers) return S.iceServers;
    let extra = [];
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch('/api/turn', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) extra = (await res.json()).iceServers || [];
    } catch { /* TURN is optional */ }
    S.iceServers = [...CONFIG.iceServers, ...extra];
    return S.iceServers;
}

async function peerOptions() {
    return { ...CONFIG.peer, config: { iceServers: await getIceServers() } };
}

function send(conn, message) {
    if (conn && conn.open) conn.send(JSON.stringify(message));
}

function parseMessage(data) {
    if (typeof data !== 'string') return null;
    try {
        const msg = JSON.parse(data);
        return msg && typeof msg.t === 'string' ? msg : null;
    } catch {
        return null;
    }
}

/* ---------------- source side */

// Resolves true when this tab owns the room id, false if another device owns it,
// null if the signaling server is unreachable.
async function startHosting() {
    const options = await peerOptions();
    return new Promise((resolve) => {
        let settled = false;
        const settle = (value) => {
            if (!settled) {
                settled = true;
                resolve(value);
            }
        };
        const peer = new Peer(CONFIG.peerPrefix + S.room.id, options);

        peer.on('open', () => {
            if (S.leaving) {
                peer.destroy();
                settle(null);
                return;
            }
            if (S.hostPeer === peer) {
                setHostStatus();
                return;
            }
            S.hostPeer = peer;
            becomeHost();
            settle(true);
        });

        peer.on('connection', onIncomingConnection);

        peer.on('disconnected', () => {
            if (S.hostPeer !== peer || peer.destroyed || S.leaving) return;
            setStatus('serverReconnecting', 'warn');
            setTimeout(() => {
                if (S.hostPeer === peer && !peer.destroyed && peer.disconnected) peer.reconnect();
            }, 3000);
        });

        peer.on('error', (err) => {
            if (err.type === 'unavailable-id') {
                peer.destroy();
                if (S.hostPeer === peer) {
                    S.hostPeer = null;
                    demoteToClient();
                }
                settle(false);
                return;
            }
            console.warn('[source]', err.type, err.message);
            if (!settled && FATAL_PEER_ERRORS.has(err.type)) {
                peer.destroy();
                settle(null);
            }
        });
    });
}

function becomeHost() {
    S.role = 'host';
    S.retries = 0;
    clearTimeout(S.retryTimer);
    if (S.relayAbort) stopRelayDownload();
    if (S.hostConn) {
        const conn = S.hostConn;
        S.hostConn = null;
        conn.close();
    }
    if (S.clientPeer) {
        S.clientPeer.destroy();
        S.clientPeer = null;
    }
    broadcastPeers();
    renderAll();
}

function demoteToClient() {
    S.role = null;
    for (const client of S.clients.values()) client.conn.close();
    S.clients.clear();
    connectAsClient();
}

function setHostStatus() {
    if (S.role !== 'host') return;
    if (S.clients.size) setStatus('hostingActive', 'ok', { n: S.clients.size });
    else setStatus('hosting', 'ok');
}

function broadcastPeers() {
    S.peersOnline = S.clients.size + 1;
    for (const client of S.clients.values()) send(client.conn, { t: 'peers', n: S.peersOnline });
    setHostStatus();
    renderBadges();
}

function onIncomingConnection(conn) {
    const client = { conn, token: 0, complete: false, seen: Date.now() };

    conn.on('open', () => {
        client.seen = Date.now();
        S.clients.set(conn.connectionId, client);
        send(conn, { t: 'manifest', files: S.files.map(fileMeta) });
        broadcastPeers();
    });

    conn.on('data', (data) => {
        client.seen = Date.now();
        const msg = parseMessage(data);
        if (!msg) return;
        if (msg.t === 'get') {
            client.token++;
            serveFile(client, msg.f, msg.o, client.token);
        } else if (msg.t === 'have') {
            client.complete = Boolean(msg.complete);
        }
    });

    conn.on('close', () => {
        client.token++;
        if (S.clients.delete(conn.connectionId)) broadcastPeers();
    });

    conn.on('error', (err) => console.warn('[source conn]', err.type, err.message));
}

function waitForDrain(channel) {
    return new Promise((resolve) => {
        const done = () => {
            channel.removeEventListener('bufferedamountlow', done);
            clearTimeout(timer);
            resolve();
        };
        channel.bufferedAmountLowThreshold = CONFIG.highWater / 4;
        channel.addEventListener('bufferedamountlow', done);
        const timer = setTimeout(done, 1000);
    });
}

async function serveFile(client, index, offset, token) {
    const file = S.files[index];
    if (!Number.isInteger(index) || !file || !file.blob) return;
    const { conn } = client;
    const payload = CONFIG.frameSize - FRAME_HEADER;
    let pos = Math.min(Math.max(0, Number(offset) || 0), file.size);

    try {
        while (pos < file.size) {
            if (client.token !== token || !conn.open || !conn.dataChannel) return;
            const channel = conn.dataChannel;
            if (channel.bufferedAmount > CONFIG.highWater) {
                await waitForDrain(channel);
                continue;
            }
            const end = Math.min(pos + CONFIG.readSize, file.size);
            const buffer = new Uint8Array(await file.blob.slice(pos, end).arrayBuffer());
            if (client.token !== token || !conn.open) return;
            for (let o = 0; o < buffer.length; o += payload) {
                const part = buffer.subarray(o, Math.min(o + payload, buffer.length));
                const frame = new Uint8Array(FRAME_HEADER + part.length);
                const view = new DataView(frame.buffer);
                view.setUint32(0, index);
                view.setFloat64(4, pos + o);
                frame.set(part, FRAME_HEADER);
                conn.send(frame.buffer);
            }
            S.stats.bytes += buffer.length;
            pos = end;
        }
        if (client.token === token) send(conn, { t: 'eof', f: index });
    } catch (err) {
        console.warn('[source] serving failed', err);
    }
}

/* ---------------- receiver side */

async function createClientPeer() {
    const options = await peerOptions();
    return new Promise((resolve) => {
        let settled = false;
        const peer = new Peer(options);

        peer.on('open', () => {
            if (!settled) {
                settled = true;
                resolve(peer);
            }
        });

        peer.on('error', (err) => {
            if (err.type === 'peer-unavailable') {
                if (S.clientPeer === peer && S.hostConn) hostLost(S.hostConn);
                return;
            }
            console.warn('[receiver]', err.type, err.message);
            if (!settled && FATAL_PEER_ERRORS.has(err.type)) {
                settled = true;
                peer.destroy();
                resolve(null);
            }
        });

        peer.on('disconnected', () => {
            if (S.clientPeer !== peer || peer.destroyed || S.leaving) return;
            setTimeout(() => {
                if (S.clientPeer === peer && !peer.destroyed && peer.disconnected) peer.reconnect();
            }, 3000);
        });
    });
}

async function connectAsClient() {
    clearTimeout(S.retryTimer);
    if (S.leaving || S.role === 'host' || S.hostConn || S.connecting || S.claiming) return;
    S.connecting = true;
    try {
        if (S.mode !== 'relay') setStatus(S.retries ? 'reconnecting' : 'connecting', 'busy');

        if (!S.clientPeer || S.clientPeer.destroyed || S.clientPeer.disconnected) {
            if (S.clientPeer) S.clientPeer.destroy();
            S.clientPeer = null;
            const peer = await createClientPeer();
            if (S.leaving || S.role === 'host') {
                if (peer) peer.destroy();
                return;
            }
            if (!peer) {
                S.retries++;
                setStatus('serverDown', 'warn');
                if (allDone()) setTimeout(tryTakeover, 0);
                else scheduleRetry();
                return;
            }
            S.clientPeer = peer;
        }

        const conn = S.clientPeer.connect(CONFIG.peerPrefix + S.room.id, { reliable: true, serialization: 'raw' });
        S.hostConn = conn;
        const timer = setTimeout(() => {
            if (!conn.open) hostLost(conn);
        }, CONFIG.connectTimeout);

        conn.on('open', () => {
            clearTimeout(timer);
            if (S.hostConn !== conn) {
                conn.close();
                return;
            }
            S.retries = 0;
            S.role = 'client';
            S.hostSeen = Date.now();
            send(conn, { t: 'have', complete: allDone() });
            if (S.mode !== 'relay') setStatus(allDone() ? 'seeding' : 'connected', 'ok');
            renderBadges();
        });
        conn.on('data', (data) => {
            if (S.hostConn !== conn) return;
            S.hostSeen = Date.now();
            onClientData(data);
        });
        conn.on('close', () => {
            clearTimeout(timer);
            hostLost(conn);
        });
        conn.on('error', (err) => console.warn('[receiver conn]', err.type, err.message));
    } finally {
        S.connecting = false;
    }
}

function hostLost(conn) {
    if (conn !== S.hostConn) return;
    S.hostConn = null;
    conn.close();
    S.active = -1;
    S.peersOnline = 1;
    if (S.role === 'client') S.role = null;
    renderBadges();
    if (S.leaving || S.role === 'host') return;

    S.retries++;
    if (allDone()) {
        tryTakeover();
        return;
    }
    if (S.retries >= 2 && S.mode !== 'relay') startRelayDownload();
    if (S.mode !== 'relay') {
        if (!S.files.length && S.retries >= 3 && !S.relay.remote) setStatus('notFound', 'err');
        else setStatus(S.files.length ? 'sourceOffline' : 'searching', 'warn');
    }
    scheduleRetry();
}

function scheduleRetry() {
    clearTimeout(S.retryTimer);
    if (S.leaving || S.role === 'host') return;
    const delay = Math.min(1500 * Math.max(1, S.retries), 10000) + Math.random() * 1000;
    S.retryTimer = setTimeout(connectAsClient, delay);
}

async function tryTakeover() {
    if (S.claiming || S.role === 'host' || S.leaving) return;
    S.claiming = true;
    setStatus('takingOver', 'busy');
    await sleep(200 + Math.random() * 1500);
    const result = S.leaving || S.role === 'host' ? null : await startHosting();
    S.claiming = false;
    if (result !== true) scheduleRetry();
}

function heartbeat() {
    const now = Date.now();
    for (const client of S.clients.values()) {
        if (now - client.seen > CONFIG.peerTimeout) client.conn.close();
        else send(client.conn, { t: 'ping' });
    }
    const conn = S.hostConn;
    if (conn && conn.open) {
        if (now - S.hostSeen > CONFIG.peerTimeout) hostLost(conn);
        else send(conn, { t: 'ping' });
    }
}

function onClientData(data) {
    if (data instanceof ArrayBuffer) {
        onChunk(data);
        return;
    }
    const msg = parseMessage(data);
    if (!msg) return;
    if (msg.t === 'manifest') {
        if (!applyManifest(msg.files)) return;
        if (S.mode === 'relay') stopRelayDownload();
        requestNext();
    } else if (msg.t === 'peers') {
        S.peersOnline = Number(msg.n) || 1;
        renderBadges();
    } else if (msg.t === 'eof') {
        onEof(msg.f);
    }
}

function applyManifest(list) {
    if (!Array.isArray(list) || list.length > 10000) return false;
    const metas = list.map((m) => ({
        name: String(m?.name ?? 'file').slice(0, 255) || 'file',
        size: Number(m?.size),
        type: String(m?.type ?? '').slice(0, 255),
        lastModified: Number(m?.lastModified) || 0,
    }));
    if (metas.some((m) => !Number.isSafeInteger(m.size) || m.size < 0)) return false;

    if (S.files.length) {
        const same = S.files.length === metas.length
            && S.files.every((f, i) => f.name === metas[i].name && f.size === metas[i].size);
        if (!same) console.warn('Manifest does not match the known file list');
        return same;
    }
    S.files = metas.map((m) => makeEntry(m));
    renderFiles();
    return true;
}

function makeEntry(meta, blob = null) {
    const text = blob && typeof blob.textContent === 'string' ? blob.textContent : null;
    return {
        ...meta,
        blob,
        text,
        charCount: text !== null ? text.length : null,
        textLoaded: text !== null,
        parts: [],
        partsBytes: 0,
        received: blob ? meta.size : 0,
        thumbUrl: null,
        ui: null,
        dirty: true,
    };
}

function requestNext() {
    if (S.mode === 'relay' || !S.hostConn || !S.hostConn.open) return;
    const index = S.files.findIndex((f) => !f.blob);
    if (index < 0) {
        S.active = -1;
        onAllDone();
        return;
    }
    S.active = index;
    send(S.hostConn, { t: 'get', f: index, o: S.files[index].received });
    setStatus('downloading', 'busy');
    scheduleRender();
}

function onChunk(buffer) {
    if (buffer.byteLength < FRAME_HEADER) return;
    const view = new DataView(buffer);
    const index = view.getUint32(0);
    const offset = view.getFloat64(4);
    const file = S.files[index];
    if (index !== S.active || !file || file.blob || offset !== file.received) return;
    const part = new Uint8Array(buffer, FRAME_HEADER);
    if (file.received + part.length > file.size) return;
    appendPart(file, part);
}

function onEof(index) {
    const file = S.files[index];
    if (index !== S.active || !file || file.blob) return;
    if (file.received === file.size) {
        finalize(file);
        requestNext();
    } else {
        send(S.hostConn, { t: 'get', f: index, o: file.received });
    }
}

function appendPart(file, part) {
    file.parts.push(part);
    file.received += part.byteLength;
    file.partsBytes += part.byteLength;
    if (file.partsBytes > 16 * 1024 * 1024) {
        // Let the browser move large data out of the JS heap.
        file.parts = [new Blob(file.parts)];
        file.partsBytes = 0;
    }
    S.stats.bytes += part.byteLength;
    file.dirty = true;
    scheduleRender();
}

function truncate(file, bytes) {
    if (file.received <= bytes) return;
    file.parts = bytes ? [new Blob(file.parts).slice(0, bytes)] : [];
    file.partsBytes = 0;
    file.received = bytes;
    file.dirty = true;
}

function finalize(file) {
    file.blob = new Blob(file.parts, { type: file.type || 'application/octet-stream' });
    file.parts = [];
    file.partsBytes = 0;
    file.received = file.size;
    file.dirty = true;
    scheduleRender();
    if (allDone()) onAllDone();
}

function onAllDone() {
    if (S.finished) return;
    S.finished = true;
    if (!S.originLocal) toast(t('allReceived'), 'success');
    if (S.role === 'host') {
        setHostStatus();
    } else if (S.hostConn && S.hostConn.open) {
        send(S.hostConn, { t: 'have', complete: true });
        setStatus('seeding', 'ok');
    } else {
        tryTakeover();
    }
    renderAll();
}

/* ------------------------------------------------------------------ relay flows */

async function uploadToRelay() {
    const { config } = S.relay;
    const room = S.room;
    const chunkSize = config.chunkSize;
    const bytes = totalSize(S.files);
    const total = Math.ceil(bytes / chunkSize);
    const upload = { state: 'uploading', done: 0, total };
    S.relay.upload = upload;
    renderRelay();

    try {
        const token = b64url.encode(crypto.getRandomValues(new Uint8Array(24)));
        const manifest = { v: 1, chunkSize, files: S.files.map(fileMeta) };
        const body = await Crypto.encrypt(
            room.key,
            new TextEncoder().encode(JSON.stringify(manifest)),
            Crypto.aad(room.id, 'manifest'),
        );
        const created = await Relay.create(room.id, token, bytes, total, body);
        S.ownerToken = token;
        storage('set', ownerKey(room.id), token);
        renderRoomActions();

        // All files are stored as one concatenated stream so many small files do not
        // waste one chunk each and the server can enforce the size limit exactly.
        const stream = new Blob(S.files.map((f) => f.blob));
        let next = 0;
        const worker = async () => {
            while (next < total && !S.leaving) {
                const n = next++;
                const plain = await stream.slice(n * chunkSize, (n + 1) * chunkSize).arrayBuffer();
                const cipher = await Crypto.encrypt(room.key, plain, Crypto.aad(room.id, n));
                await Relay.put(room.id, n, token, cipher);
                upload.done++;
                renderRelay();
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONFIG.relayConcurrency, total) }, worker));
        if (S.leaving) return;
        upload.state = 'ready';
        S.relay.remote = { expiresAt: created.expiresAt, total, uploaded: total };
    } catch (err) {
        console.warn('Cloud backup upload failed', err);
        upload.state = 'failed';
    }
    renderRelay();
}

async function refreshRelayInfo() {
    const info = await Relay.info(S.room.id);
    if (!info) return;
    S.relay.remote = { expiresAt: info.expiresAt, total: info.total, uploaded: info.uploaded };
    renderRelay();
    if (!S.files.length) {
        try {
            applyManifest((await decryptManifest(info)).files);
        } catch { /* wrong key; handled when the backup is actually needed */ }
    }
}

async function startRelayDownload() {
    if (S.mode === 'relay' || S.relayBusy || !S.relay.config || !S.room.key || allDone()) return;
    S.relayBusy = true;
    let ctrl = null;
    try {
        const info = await Relay.info(S.room.id);
        if (!info) {
            S.relay.remote = null;
            renderRelay();
            return;
        }
        S.relay.remote = { expiresAt: info.expiresAt, total: info.total, uploaded: info.uploaded };
        renderRelay();

        let manifest;
        try {
            manifest = await decryptManifest(info);
        } catch {
            toast(t('badKey'), 'error');
            return;
        }
        if (!applyManifest(manifest.files)) return;
        if ((S.hostConn && S.hostConn.open) || S.role === 'host' || allDone() || S.leaving) return;

        ctrl = new AbortController();
        S.relayAbort = ctrl;
        S.mode = 'relay';
        S.active = -1;
        setStatus('relayDownloading', 'busy');
        await relayDownload(manifest.chunkSize, ctrl.signal);
    } catch (err) {
        if (err.name !== 'AbortError') {
            console.warn('Cloud backup download failed', err);
            toast(t('relayFailed'), 'error');
        }
    } finally {
        S.relayBusy = false;
        if (ctrl && S.relayAbort === ctrl) {
            S.relayAbort = null;
            S.mode = 'p2p';
            if (!allDone() && !S.leaving) {
                if (S.hostConn && S.hostConn.open) requestNext();
                else setStatus('sourceOffline', 'warn');
            }
        }
    }
}

function stopRelayDownload() {
    if (S.relayAbort) S.relayAbort.abort();
    S.relayAbort = null;
    S.mode = 'p2p';
}

async function relayDownload(chunkSize, signal) {
    const roomId = S.room.id;
    const starts = [];
    let acc = 0;
    for (const f of S.files) {
        starts.push(acc);
        acc += f.size;
    }
    const totalChunks = Math.ceil(acc / chunkSize);

    for (const f of S.files) if (!f.blob && f.size === 0) finalize(f);
    const first = S.files.findIndex((f) => !f.blob);
    if (first < 0) return;

    let c = Math.floor((starts[first] + S.files[first].received) / chunkSize);
    S.files.forEach((f, i) => {
        if (!f.blob) truncate(f, Math.max(0, c * chunkSize - starts[i]));
    });

    const needs = (start, end) => S.files.some((f, i) => !f.blob && starts[i] + f.size > start && starts[i] < end);

    for (; c < totalChunks && !allDone(); c++) {
        const gStart = c * chunkSize;
        if (!needs(gStart, gStart + chunkSize)) continue;

        let buffer = null;
        let idle = 0;
        while (!buffer) {
            if (signal.aborted) throw abortError();
            try {
                buffer = await Relay.chunk(roomId, c, signal);
            } catch (err) {
                if (err.name === 'AbortError') throw err;
            }
            if (!buffer) {
                idle += 3000;
                if (idle > CONFIG.relayStallMs) throw new Error('Cloud backup stalled');
                setStatus('relayWaiting', 'warn');
                await sleep(3000);
            }
        }

        const plain = new Uint8Array(await Crypto.decrypt(S.room.key, buffer, Crypto.aad(roomId, c)));
        if (signal.aborted) throw abortError();
        setStatus('relayDownloading', 'busy');

        const gEnd = gStart + plain.length;
        S.files.forEach((f, i) => {
            if (f.blob) return;
            const fileStart = starts[i];
            const from = Math.max(gStart, fileStart + f.received);
            const to = Math.min(gEnd, fileStart + f.size);
            if (from >= to || from !== fileStart + f.received) return;
            appendPart(f, plain.subarray(from - gStart, to - gStart));
            if (f.received === f.size) finalize(f);
        });
    }
}

function startTouchLoop() {
    if (S.touchTimer) return;
    S.touchTimer = setInterval(async () => {
        if (!S.room || !S.relay.config || !S.relay.remote || S.leaving) return;
        const res = await Relay.touch(S.room.id);
        if (res && res.expiresAt) {
            S.relay.remote.expiresAt = res.expiresAt;
            renderRelay();
        }
    }, CONFIG.touchInterval);
}

/* ------------------------------------------------------------------ room lifecycle */

async function createRoom() {
    if (!S.pending.length) {
        toast(t('noFiles'), 'error');
        return;
    }
    el.shareBtn.disabled = true;

    const raw = crypto.getRandomValues(new Uint8Array(32));
    S.room = { id: randomString(12), keyStr: b64url.encode(raw), key: await Crypto.importKey(raw) };
    S.files = S.pending.map((f) => makeEntry(fileMeta(f), f));
    S.pending = [];
    S.originLocal = true;
    S.finished = true;

    const config = S.relay.config;
    const wantRelay = config && el.relayCheckbox.checked && totalSize(S.files) <= config.maxBytes;
    S.relay.upload = wantRelay ? null : { state: 'off' };

    history.replaceState(null, '', shareUrl());
    showRoom();
    startTouchLoop();
    if (wantRelay) uploadToRelay();

    for (let attempt = 1; !S.leaving; attempt++) {
        const result = await startHosting();
        if (result === true) return;
        if (result === false) {
            // Someone already owns this id (practically impossible for a fresh room).
            connectAsClient();
            return;
        }
        setStatus('serverDown', 'warn');
        await sleep(Math.min(2000 * attempt, 10000));
    }
}

async function joinRoom(roomId, keyStr) {
    let key = null;
    try {
        const raw = b64url.decode(keyStr);
        if (raw.length === 32) key = await Crypto.importKey(raw);
    } catch { /* link without a valid key: P2P only */ }

    S.room = { id: roomId, keyStr, key };
    S.ownerToken = storage('get', ownerKey(roomId));
    showRoom();
    startTouchLoop();
    if (key && S.relay.config) refreshRelayInfo();
    connectAsClient();
}

function teardown() {
    S.leaving = true;
    clearTimeout(S.retryTimer);
    clearInterval(S.touchTimer);
    stopRelayDownload();
    for (const client of S.clients.values()) client.conn.close();
    if (S.hostConn) S.hostConn.close();
    if (S.hostPeer) S.hostPeer.destroy();
    if (S.clientPeer) S.clientPeer.destroy();
}

function leaveRoom() {
    if (S.role === 'host' && !relayReady() && !confirm(t('leaveConfirm'))) return;
    teardown();
    location.href = location.pathname;
}

async function stopSharing() {
    if (!confirm(t('stopConfirm'))) return;
    teardown();
    if (S.ownerToken) await Relay.remove(S.room.id, S.ownerToken);
    storage('remove', ownerKey(S.room.id));
    location.href = location.pathname;
}

function relayReady() {
    const remote = S.relay.remote;
    return Boolean(remote && remote.uploaded >= remote.total && remote.expiresAt > Date.now());
}

function onBeforeUnload(e) {
    if (S.leaving || !S.room) return;
    const uploading = S.relay.upload && S.relay.upload.state === 'uploading';
    const soleSource = S.role === 'host' && !relayReady();
    const midDownload = !S.originLocal && S.files.some((f) => f.received > 0) && !allDone();
    if (uploading || soleSource || midDownload) {
        e.preventDefault();
        e.returnValue = '';
    }
}

/* ------------------------------------------------------------------ rendering */

function bindDom() {
    for (const id of [
        'homeView', 'roomView', 'dropzone', 'fileInput', 'pendingBox', 'pendingSummary', 'pendingList', 'clearBtn',
        'relayOption', 'relayCheckbox', 'relayOptionHint', 'shareBtn', 'statusDot', 'statusText', 'roleBadge',
        'speedBadge', 'speedIcon', 'speedText', 'peerBadge', 'peerCount', 'shareUrl', 'copyBtn', 'qrBtn',
        'nativeShareBtn', 'qrBox', 'relayLine', 'relayText', 'relayBar', 'relayFill', 'downloadAllBtn', 'overall',
        'overallText', 'overallPct', 'overallFill', 'roomFiles', 'filesEmpty', 'newShareBtn', 'stopBtn', 'lightbox',
        'lightboxImg', 'lightboxName', 'toasts', 'langBtn', 'langLabel',
    ]) {
        el[id] = document.getElementById(id);
    }
}

function applyI18n() {
    document.documentElement.lang = lang;
    for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
    el.langLabel.textContent = lang === 'tr' ? 'EN' : 'TR';
    renderPending();
    if (S.room) renderAll();
}

function showHome() {
    el.homeView.classList.remove('hidden');
    el.roomView.classList.add('hidden');
}

function showRoom() {
    el.homeView.classList.add('hidden');
    el.roomView.classList.remove('hidden');
    el.shareUrl.value = shareUrl();
    el.nativeShareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
    renderFiles();
    renderAll();
}

function renderAll() {
    renderStatus();
    renderBadges();
    renderRelay();
    renderRoomActions();
    for (const f of S.files) f.dirty = true;
    renderProgress();
}

function setStatus(key, tone, vars = {}) {
    S.status = { key, tone, vars };
    renderStatus();
}

function renderStatus() {
    if (!S.room) return;
    el.statusDot.className = `dot ${S.status.tone}`;
    el.statusText.textContent = t(S.status.key, S.status.vars);
}

function renderBadges() {
    if (!S.room) return;
    let role = '';
    if (S.role === 'host') role = t('roleHost');
    else if (allDone() && !S.originLocal) role = t('roleSeed');
    else if (!S.originLocal) role = t('roleClient');
    el.roleBadge.textContent = role;
    el.peerCount.textContent = String(S.peersOnline);
    el.peerBadge.classList.toggle('hidden', S.role !== 'host' && !S.hostConn);
}

function renderRoomActions() {
    if (!S.room) return;
    el.stopBtn.classList.toggle('hidden', !(S.originLocal || S.ownerToken));
    const downloadableFiles = S.files.filter((f) => !isTextShare(f));
    const downloadable = !S.originLocal && downloadableFiles.length > 1 && downloadableFiles.some((f) => f.blob);
    el.downloadAllBtn.classList.toggle('hidden', !downloadable);
}

function renderRelay() {
    if (!S.room) return;
    const { config, upload, remote } = S.relay;
    let text = '';
    let tone = '';
    let progress = null;

    if (!config || !S.room.key) {
        text = '';
    } else if (upload && upload.state === 'uploading') {
        progress = upload.total ? upload.done / upload.total : 1;
        text = t('relayUploading', { p: Math.floor(progress * 100) });
    } else if (upload && upload.state === 'failed') {
        text = t('relayUploadFailed');
        tone = 'err';
    } else if (remote) {
        if (remote.expiresAt <= Date.now()) {
            text = t('relayExpired');
        } else if (remote.uploaded < remote.total) {
            text = t('relayPartial', { p: Math.floor((remote.uploaded / remote.total) * 100) });
        } else {
            text = t('relayReady', { time: formatDuration(config.ttlMinutes * 60000) });
            tone = 'ok';
        }
    } else if (upload && upload.state === 'off') {
        text = t('relayOff');
    }

    el.relayLine.className = `relay-line ${tone}${text ? '' : ' hidden'}`;
    el.relayText.textContent = text;
    el.relayBar.classList.toggle('hidden', progress === null);
    if (progress !== null) el.relayFill.style.width = `${(progress * 100).toFixed(1)}%`;
}

function renderFiles() {
    el.filesEmpty.classList.toggle('hidden', S.files.length > 0);
    if (!S.files.length || S.files[0].ui) return;
    el.roomFiles.replaceChildren(...S.files.map(buildRow));
    renderRoomActions();
}

function buildRow(file) {
    const thumb = h('div', { class: 'file-thumb' }, icon(iconClass(file)));
    const meta = h('div', { class: 'file-meta' });
    const fill = h('div', { class: 'fill' });

    if (isPreviewableText(file)) {
        const pasted = isTextShare(file);
        const codeLang = previewTextLang(file);
        const ext = pasted ? textShareExt(file) : fileExt(file);
        const pillText = codeLang ? (pasted ? `.${ext}` : CODE_LANGS[codeLang].label) : null;
        const titleText = h('span', { text: textShareTitle(file) });
        const title = h('div', { class: 'file-name file-name-code', title: pasted ? '' : file.name }, titleText,
            pillText ? h('span', { class: 'lang-pill', text: pillText }) : null);
        const copyLabel = h('span', { text: t('copy') });
        const copyBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, icon('fas fa-copy'), copyLabel);
        copyBtn.addEventListener('click', () => copyText(file));
        const btn = pasted
            ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, icon('fas fa-download'), h('span', { text: `.${ext}` }))
            : h('button', { class: 'icon-btn primary', type: 'button' }, icon('fas fa-download'));
        btn.addEventListener('click', () => downloadFile(file));
        if (S.originLocal) btn.classList.add('hidden');
        const textBox = h('pre', { class: 'text-preview hidden' });
        const row = h(
            'div',
            { class: 'file-row file-row-text' },
            h(
                'div',
                { class: 'file-row-head' },
                thumb,
                h('div', { class: 'file-main' }, title, meta, h('div', { class: 'bar' }, fill)),
                h('div', { class: 'file-actions' }, copyBtn, btn),
            ),
            textBox,
        );
        file.ui = { row, thumb, titleText, meta, fill, btn, copyBtn, copyLabel, textBox, renderedText: false };
        file.dirty = true;
        return row;
    }

    const title = h('div', { class: 'file-name', title: file.name, text: file.name });
    const btn = h('button', { class: 'icon-btn primary', type: 'button' }, icon('fas fa-download'));
    btn.addEventListener('click', () => downloadFile(file));
    if (S.originLocal) btn.classList.add('hidden');

    if (isPreviewable(file)) {
        const previewBox = h('div', { class: 'image-preview hidden' });
        const row = h(
            'div',
            { class: 'file-row file-row-media' },
            h(
                'div',
                { class: 'file-row-head' },
                thumb,
                h('div', { class: 'file-main' }, title, meta, h('div', { class: 'bar' }, fill)),
                btn,
            ),
            previewBox,
        );
        file.ui = { row, thumb, title, meta, fill, btn, previewBox };
        file.dirty = true;
        return row;
    }

    const row = h(
        'div',
        { class: 'file-row' },
        thumb,
        h('div', { class: 'file-main' }, title, meta, h('div', { class: 'bar' }, fill)),
        btn,
    );
    file.ui = { row, thumb, title, meta, fill, btn };
    file.dirty = true;
    return row;
}

function updateRow(file, index) {
    const { ui } = file;
    if (!ui) return;
    file.dirty = false;
    const pct = file.size ? file.received / file.size : file.blob ? 1 : 0;
    ui.fill.style.width = `${(pct * 100).toFixed(1)}%`;
    ui.row.classList.toggle('done', Boolean(file.blob));
    ui.btn.disabled = !file.blob;

    const pastedText = isTextShare(file);
    const hasTextPreview = Boolean(ui.textBox);
    const dlLabel = pastedText ? t('downloadAs', { ext: textShareExt(file) }) : t('download');
    ui.btn.title = dlLabel;
    ui.btn.setAttribute('aria-label', dlLabel);

    const sizeLabel = hasTextPreview && file.text !== null
        ? textMetrics(file.text, pastedText ? null : file.size)
        : formatBytes(file.size);
    let state;
    if (S.originLocal) state = sizeLabel;
    else if (file.blob) state = `${sizeLabel} · ${t('ready')}`;
    else if (file.received > 0 || index === S.active) state = `${formatBytes(file.received)} / ${formatBytes(file.size)} · ${Math.floor(pct * 100)}%`;
    else state = `${formatBytes(file.size)} · ${t('waiting')}`;
    ui.meta.textContent = state;

    if (hasTextPreview) {
        const codeLang = previewTextLang(file);
        ui.titleText.textContent = textShareTitle(file);
        ui.copyBtn.disabled = !file.blob;
        ui.copyLabel.textContent = t('copy');
        if (file.blob) {
            if (file.text !== null && !ui.renderedText) {
                ui.renderedText = true;
                renderTextPreview(ui.textBox, file.text, codeLang);
                ui.textBox.classList.remove('hidden');
            } else if (!file.textLoaded) {
                file.textLoaded = true;
                const truncated = file.size > TEXT_PREVIEW_MAX;
                const source = truncated ? file.blob.slice(0, TEXT_PREVIEW_MAX) : file.blob;
                source.text().then((text) => {
                    file.text = text;
                    ui.renderedText = true;
                    renderTextPreview(ui.textBox, truncated ? `${text}\n…` : text, codeLang);
                    ui.textBox.classList.remove('hidden');
                    file.dirty = true;
                    scheduleRender();
                });
            }
        }
    }

    if (file.blob && isPreviewable(file) && !file.thumbUrl) {
        file.thumbUrl = file.blob._previewUrl || URL.createObjectURL(file.blob);
        const img = h('img', { src: file.thumbUrl, alt: file.name, loading: 'lazy' });
        img.addEventListener('click', () => openLightbox(file));
        img.addEventListener('error', () => {
            if (ui.previewBox) ui.previewBox.classList.add('hidden');
            ui.thumb.replaceChildren(icon(iconClass(file)));
        });
        if (ui.previewBox) {
            ui.previewBox.replaceChildren(img);
            ui.previewBox.classList.remove('hidden');
        } else {
            ui.thumb.replaceChildren(img);
        }
    }
}

function scheduleRender() {
    if (S.renderQueued) return;
    S.renderQueued = true;
    requestAnimationFrame(() => {
        S.renderQueued = false;
        renderProgress();
    });
}

function renderProgress() {
    if (!S.room) return;
    S.files.forEach((f, i) => {
        if (f.dirty) updateRow(f, i);
    });

    const showOverall = !S.originLocal && S.files.length > 0 && !allDone();
    el.overall.classList.toggle('hidden', !showOverall);
    if (showOverall) {
        const total = totalSize(S.files);
        const received = S.files.reduce((sum, f) => sum + f.received, 0);
        const pct = total ? received / total : 0;
        el.overallFill.style.width = `${(pct * 100).toFixed(1)}%`;
        el.overallText.textContent = `${formatBytes(received)} / ${formatBytes(total)}`;
        el.overallPct.textContent = `${Math.floor(pct * 100)}%`;
    }
    renderRoomActions();
    renderBadges();
}

function tick() {
    const now = performance.now();
    const st = S.stats;
    if (st.lastAt) {
        const instant = ((st.bytes - st.lastBytes) * 1000) / (now - st.lastAt);
        st.speed = st.speed * 0.6 + instant * 0.4;
        if (instant === 0 && st.speed < 64 * 1024) st.speed = 0;
    }
    st.lastAt = now;
    st.lastBytes = st.bytes;

    if (!S.room) return;
    const showSpeed = st.speed > 0;
    el.speedBadge.classList.toggle('hidden', !showSpeed);
    if (showSpeed) {
        el.speedIcon.className = S.role === 'host' ? 'fas fa-arrow-up' : 'fas fa-arrow-down';
        el.speedText.textContent = `${formatBytes(st.speed)}/s`;
    }
    renderRelay();
}

function renderPending() {
    const files = S.pending;
    el.pendingBox.classList.toggle('hidden', files.length === 0);
    if (!files.length) return;

    el.pendingList.replaceChildren(
        ...files.map((file, i) => {
            const remove = h('button', { class: 'icon-btn remove', type: 'button', 'aria-label': 'Remove' }, icon('fas fa-xmark'));
            remove.addEventListener('click', () => {
                if (file._previewUrl) URL.revokeObjectURL(file._previewUrl);
                S.pending.splice(i, 1);
                renderPending();
            });
            if (isPreviewableText(file)) {
                const pasted = isTextShare(file);
                const codeLang = previewTextLang(file);
                const ext = pasted ? textShareExt(file) : fileExt(file);
                const pillText = codeLang ? (pasted ? `.${ext}` : CODE_LANGS[codeLang].label) : null;
                const textBox = h('pre', { class: 'text-preview' });
                const metaEl = h('div', { class: 'file-meta' });
                if (typeof file.textContent === 'string') {
                    renderTextPreview(textBox, file.textContent, codeLang);
                    metaEl.textContent = textMetrics(file.textContent, file.size);
                } else {
                    textBox.classList.add('hidden');
                    metaEl.textContent = formatBytes(file.size);
                    file.text().then((text) => {
                        file.textContent = text;
                        renderTextPreview(textBox, text, codeLang);
                        textBox.classList.remove('hidden');
                        metaEl.textContent = textMetrics(text, file.size);
                    }).catch(() => {});
                }
                return h(
                    'div',
                    { class: 'file-row file-row-text' },
                    h(
                        'div',
                        { class: 'file-row-head' },
                        h('div', { class: 'file-thumb' }, icon(iconClass(file))),
                        h('div', { class: 'file-main' },
                            h('div', { class: 'file-name file-name-code', title: pasted ? '' : file.name },
                                h('span', { text: textShareTitle(file) }),
                                pillText ? h('span', { class: 'lang-pill', text: pillText }) : null),
                            metaEl),
                        remove,
                    ),
                    textBox,
                );
            }
            if (isPreviewable(file)) {
                if (!file._previewUrl) file._previewUrl = URL.createObjectURL(file);
                const img = h('img', { src: file._previewUrl, alt: file.name, loading: 'lazy' });
                img.addEventListener('click', () => openLightbox({ thumbUrl: file._previewUrl, name: file.name }));
                const previewBox = h('div', { class: 'image-preview pending-preview' }, img);
                img.addEventListener('error', () => previewBox.classList.add('hidden'));
                return h(
                    'div',
                    { class: 'file-row file-row-media' },
                    h(
                        'div',
                        { class: 'file-row-head' },
                        h('div', { class: 'file-thumb' }, icon(iconClass(file))),
                        h('div', { class: 'file-main' },
                            h('div', { class: 'file-name', title: file.name, text: file.name }),
                            h('div', { class: 'file-meta', text: formatBytes(file.size) })),
                        remove,
                    ),
                    previewBox,
                );
            }
            return h(
                'div',
                { class: 'file-row' },
                h('div', { class: 'file-thumb' }, icon(iconClass(file))),
                h('div', { class: 'file-main' },
                    h('div', { class: 'file-name', title: file.name, text: file.name }),
                    h('div', { class: 'file-meta', text: formatBytes(file.size) })),
                remove,
            );
        }),
    );

    const size = totalSize(files);
    const textCount = files.filter(isTextShare).length;
    const fileCount = files.length - textCount;
    const parts = [];
    if (fileCount) parts.push(t('nFiles', { n: fileCount }));
    if (textCount) parts.push(t('nTexts', { n: textCount }));
    el.pendingSummary.textContent = `${parts.join(', ')} · ${formatBytes(size)}`;

    const config = S.relay.config;
    el.relayOption.classList.toggle('hidden', !config);
    if (config) {
        const tooBig = size > config.maxBytes;
        el.relayCheckbox.disabled = tooBig;
        if (tooBig) el.relayCheckbox.checked = false;
        el.relayOptionHint.textContent = tooBig
            ? t('relayTooBig', { max: formatBytes(config.maxBytes) })
            : t('relayOptionHint', { ttl: formatDuration(config.ttlMinutes * 60000), max: formatBytes(config.maxBytes) });
    }
}

function addPending(fileList) {
    const known = new Set(S.pending.map((f) => `${f.name}|${f.size}|${f.lastModified}`));
    for (const file of fileList) {
        const id = `${file.name}|${file.size}|${file.lastModified}`;
        if (!known.has(id)) {
            known.add(id);
            S.pending.push(file);
        }
    }
    renderPending();
}

function filesFromDrop(dataTransfer) {
    const items = [...(dataTransfer.items || [])].filter((item) => item.kind === 'file');
    if (!items.length || typeof items[0].webkitGetAsEntry !== 'function') return [...dataTransfer.files];
    const files = [];
    let skipped = false;
    for (const item of items) {
        const entry = item.webkitGetAsEntry();
        if (entry && entry.isDirectory) {
            skipped = true;
            continue;
        }
        const file = item.getAsFile();
        if (file) files.push(file);
    }
    if (skipped) toast(t('foldersSkipped'), 'error');
    return files;
}

function uniquePasteName(ext, existingNames) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const base = `pasted-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    let name = `${base}.${ext}`;
    let n = 2;
    while (existingNames.has(name)) name = `${base}-${n++}.${ext}`;
    existingNames.add(name);
    return name;
}

function normalizePastedFile(file, existingNames) {
    const isGeneric = !file.name || /^image\.[a-z0-9]+$/i.test(file.name);
    if (!isGeneric) return file;

    const rawExt = file.name.includes('.')
        ? file.name.split('.').pop().toLowerCase()
        : (file.type.split('/')[1] || 'bin').split('+')[0].toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;

    return new File([file], uniquePasteName(ext, existingNames), {
        type: file.type,
        lastModified: Date.now(),
    });
}

function filesFromPaste(clipboardData) {
    if (!clipboardData) return [];
    const existingNames = new Set(S.pending.map((f) => f.name));
    const items = [...(clipboardData.items || [])].filter((item) => item.kind === 'file');

    if (items.length) {
        const files = [];
        let skipped = false;
        for (const item of items) {
            const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
            if (entry && entry.isDirectory) {
                skipped = true;
                continue;
            }
            const file = item.getAsFile();
            if (file) files.push(normalizePastedFile(file, existingNames));
        }
        if (skipped) toast(t('foldersSkipped'), 'error');
        return files;
    }

    if (clipboardData.files && clipboardData.files.length) {
        return [...clipboardData.files].map((f) => normalizePastedFile(f, existingNames));
    }

    const text = clipboardData.getData('text/plain');
    if (text && text.trim()) {
        const codeLang = detectCodeLang(text);
        const ext = codeLang ? CODE_LANGS[codeLang].ext : 'txt';
        const mime = codeLang ? `${TEXT_MIME_PREFIX};lang=${codeLang}` : TEXT_MIME_PREFIX;
        const file = new File([text], uniquePasteName(ext, existingNames), {
            type: mime,
            lastModified: Date.now(),
        });
        file.textContent = text;
        return [file];
    }

    return [];
}

async function copyText(file) {
    if (!file.blob) return;
    try {
        await navigator.clipboard.writeText(await file.blob.text());
        toast(t('textCopied'));
    } catch {
        toast(t('textCopyFailed'), 'error');
    }
}

function downloadFile(file) {
    if (!file.blob) return;
    const url = URL.createObjectURL(file.blob);
    const a = h('a', { href: url, download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function downloadAll() {
    for (const file of S.files) {
        if (!file.blob || isTextShare(file)) continue;
        downloadFile(file);
        await sleep(600);
    }
}

function openLightbox(file) {
    el.lightboxImg.src = file.thumbUrl;
    el.lightboxName.textContent = file.name;
    el.lightbox.showModal();
}

function toggleQr() {
    if (!el.qrBox.firstChild) {
        const qr = qrcode(0, 'M');
        qr.addData(shareUrl());
        qr.make();
        el.qrBox.append(h('img', { src: qr.createDataURL(6, 2), alt: 'QR' }));
    }
    el.qrBox.classList.toggle('hidden');
}

async function copyLink() {
    try {
        await navigator.clipboard.writeText(shareUrl());
        toast(t('copied'));
    } catch {
        el.shareUrl.select();
        toast(t('copyFailed'), 'error');
    }
}

function bindEvents() {
    const { dropzone, fileInput } = el;
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput.click();
        }
    });
    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('drag-over');
        addPending(filesFromDrop(e.dataTransfer));
    });
    // Dropping outside the zone must not navigate away from the page.
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    window.addEventListener('paste', (e) => {
        if (S.room) return;
        const target = e.target;
        if (target && (target.matches?.('input, textarea') || target.isContentEditable)) return;

        const files = filesFromPaste(e.clipboardData);
        if (!files.length) return;

        e.preventDefault();
        const before = S.pending.length;
        addPending(files);
        const added = S.pending.length - before;
        if (added > 0) {
            if (files.length === 1 && isTextShare(files[0])) {
                const codeLang = textShareLang(files[0]);
                toast(codeLang ? t('codePasted', { lang: CODE_LANGS[codeLang].label }) : t('textPasted'));
            } else {
                toast(t('pasted', { n: added }));
            }
        }
    });

    fileInput.addEventListener('change', () => {
        addPending(fileInput.files);
        fileInput.value = '';
    });
    el.clearBtn.addEventListener('click', () => {
        for (const f of S.pending) {
            if (f._previewUrl) URL.revokeObjectURL(f._previewUrl);
        }
        S.pending = [];
        renderPending();
    });
    el.shareBtn.addEventListener('click', createRoom);

    el.copyBtn.addEventListener('click', copyLink);
    el.shareUrl.addEventListener('focus', () => el.shareUrl.select());
    el.qrBtn.addEventListener('click', toggleQr);
    el.nativeShareBtn.addEventListener('click', () => {
        navigator.share({ title: t('shareTitle'), url: shareUrl() }).catch(() => {});
    });
    el.downloadAllBtn.addEventListener('click', downloadAll);
    el.newShareBtn.addEventListener('click', leaveRoom);
    el.stopBtn.addEventListener('click', stopSharing);

    el.lightbox.addEventListener('click', (e) => {
        if (e.target === el.lightbox || e.target.closest('.lightbox-close')) el.lightbox.close();
    });

    el.langBtn.addEventListener('click', () => {
        lang = lang === 'tr' ? 'en' : 'tr';
        storage('set', 'p2ps:lang', lang);
        applyI18n();
    });

    window.addEventListener('beforeunload', onBeforeUnload);
    // Closing connections and the signaling socket right away lets the others notice
    // immediately and frees the room id for a takeover.
    window.addEventListener('pagehide', (e) => {
        if (!e.persisted && S.room && !S.leaving) teardown();
    });
}

/* ------------------------------------------------------------------ boot */

async function init() {
    bindDom();
    bindEvents();
    applyI18n();

    if (typeof RTCPeerConnection === 'undefined' || typeof Peer === 'undefined') {
        toast(t('noWebrtc'), 'error');
    }

    const relayConfig = Relay.config().then((config) => {
        S.relay.config = config;
        renderPending();
        renderRelay();
    });
    setInterval(tick, 500);
    setInterval(heartbeat, CONFIG.pingInterval);

    const roomId = new URLSearchParams(location.search).get('r');
    if (roomId && ROOM_RE.test(roomId)) {
        await relayConfig;
        joinRoom(roomId, location.hash.slice(1));
    } else {
        showHome();
    }
}

document.addEventListener('DOMContentLoaded', init);

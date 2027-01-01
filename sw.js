// sw.js — Service Worker Relevage (à la RACINE du projet, même niveau qu'index.html)
//
// Stratégie (v13.12.0, d'après le Suivi technique : 6 à 11 s par ouverture en 3G) :
//  • App shell (index.html, scripts JS/, style, icônes, liste APP_SHELL) : CACHE D'ABORD.
//    Le téléphone affiche l'application sans attendre le réseau. Les fichiers sont pré-cachés
//    ensemble à l'installation de chaque nouvelle version (cache: 'reload' pour ne jamais
//    reprendre une copie périmée du cache HTTP) : tous les fichiers restent d'une même version.
//    Les paramètres (?v=…) sont ignorés pour retrouver le fichier en cache.
//  • Ouverture de l'application (navigation vers « / », « /index.html », « /?… ») : index.html
//    en cache. Avant, le cache ne connaissait que « index.html » et « / » partait au réseau.
//  • SDK Firebase (www.gstatic.com/firebasejs/<version>/…) : cache d'abord, téléchargé en mode
//    CORS (sinon réponse « opaque » jamais gardée). URL versionnées immuables : cache séparé,
//    conservé d'une version de l'application à l'autre.
//  • Données Firebase (firebaseio.com), Auth (googleapis.com), /api/, Cloudinary : jamais en cache.
//  • Autres ressources locales : réseau d'abord, cache en secours hors ligne.
//
// ⚠️ À CHAQUE modification d'un fichier de l'application : `npm version <x.y.z>` (ou modifier
//    package.json puis `npm run sync-version`) pour changer CACHE_NAME. Sinon les téléphones
//    gardent l'ancienne version (cache d'abord).

const CACHE_NAME = 'asufor-v13.13.0';
const SDK_CACHE = 'asufor-firebase-sdk';

const APP_SHELL = [
  'index.html',
  'style.css',
  'offline.html',
  'manifest.json',
  'monitor.js',
  'JS/main.js',
  'JS/firebase.js',
  'JS/config.js',
  'JS/state.js',
  'JS/ui.js',
  'JS/auth.js',
  'JS/clients.js',
  'JS/actions.js',
  'JS/media.js',
  'JS/sync.js',
  'JS/offlineDb.js',
  'JS/agentAuth.js',
  'JS/session.js',
  'JS/writes.js',
  'JS/utils.js',
  'JS/icons.js',
  'JS/reports.js',
  'JS/pwa.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png'
];

const SCOPE = self.registration.scope;
const abs = (u) => new URL(u, SCOPE).href;
const INDEX_URL = abs('index.html');
const SHELL_URLS = new Set(APP_SHELL.map(abs));
const stripSearch = (url) => { const u = new URL(url); u.search = ''; u.hash = ''; return u.href; };
const isFirebaseSdk = (url) => /^https:\/\/www\.gstatic\.com\/firebasejs\/[0-9][^/]*\//.test(url);

function cacheable(response) {
  return response && response.status === 200 && (response.type === 'basic' || response.type === 'cors');
}

// ── INSTALL : pré-cache de l'app shell (une absence n'empêche pas l'installation) ──
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(APP_SHELL.map(u => cache.add(new Request(u, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

// ── ACTIVATE : purge des anciennes versions (le cache du SDK est conservé) ──
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME && k !== SDK_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function offlinePage() {
  return caches.match(abs('offline.html')).then(off => off || new Response(
    '<!doctype html><meta charset="utf-8"><title>Hors ligne</title>' +
    '<body style="font-family:system-ui;text-align:center;padding:48px">' +
    '<h2>📡 Hors ligne</h2><p>Reconnectez-vous pour ouvrir l\'application.</p></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  ));
}

// Cache d'abord pour une clé de l'app shell ; réseau si absente (et mise en cache).
// Une réponse « redirigée » ne peut pas servir une navigation : on la recopie telle quelle.
function clean(response) {
  if (!response || !response.redirected) return response;
  return response.blob().then(body => new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }));
}

function fromShell(key, req, isPage) {
  return caches.open(CACHE_NAME).then(cache => cache.match(key, { ignoreVary: true }).then(hit => hit ? (isPage ? clean(hit) : hit) :
    fetch(req).then(response => {
      if (cacheable(response) && response.type === 'basic') cache.put(key, response.clone()).catch(() => {});
      return response;
    }).catch(() => (isPage ? offlinePage() : new Response('', { status: 503 })))));
}

self.addEventListener('fetch', event => {
  const req = event.request;
  // Ne mettre en cache que les GET (la connexion agent est un POST)
  if (req.method !== 'GET') return;
  const url = req.url;

  // 1) SDK Firebase versionné : cache d'abord, cache séparé.
  if (isFirebaseSdk(url)) {
    event.respondWith(
      caches.open(SDK_CACHE).then(cache => cache.match(url, { ignoreVary: true }).then(hit => hit ||
        fetch(url, { mode: 'cors', credentials: 'omit' }).then(response => {
          if (cacheable(response)) cache.put(url, response.clone()).catch(() => {});
          return response;
        }, () => fetch(req))))
    );
    return;
  }

  // Jamais intercepté : données Firebase, Auth, fonctions /api/, Cloudinary, autres domaines.
  if (!url.startsWith(SCOPE) || url.includes('/api/')) return;

  // 2) Ouverture de l'application : index.html en cache.
  if (req.mode === 'navigate') {
    const key = stripSearch(url);
    if (key === SCOPE || key === INDEX_URL) {
      event.respondWith(fromShell(INDEX_URL, req, true));
      return;
    }
  }

  // 3) App shell : cache d'abord (paramètres ?v=… ignorés).
  const key = stripSearch(url);
  if (SHELL_URLS.has(key)) {
    event.respondWith(fromShell(key === SCOPE ? INDEX_URL : key, req, req.mode === 'navigate'));
    return;
  }

  // 4) Autres ressources locales : réseau d'abord, cache en secours.
  event.respondWith(
    fetch(req).then(response => {
      if (cacheable(response)) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
      }
      return response;
    }).catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? offlinePage() : new Response('', { status: 503 }))))
  );
});

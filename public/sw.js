/**
 * NTMK Service Worker — PWA & Offline Caching Engine
 * Caching strategy: Network-First for app shell code (ensuring fresh UI), Cache-First for static offline fallback
 */

const CACHE_NAME = 'ntmk-cache-v26-offline-banks-20261219';

const STATIC_SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/assets/logo.svg',
  '/assets/logo.png',
  '/assets/illustrations/hero-student-edtech.svg',
  '/assets/illustrations/subject-toan.svg',
  '/assets/illustrations/subject-vatli.svg',
  '/assets/illustrations/subject-hoahoc.svg',
  '/assets/illustrations/subject-tienganh.svg',
  '/assets/illustrations/subject-lichsu.svg',
  '/assets/illustrations/subject-sinhhoc.svg',
  '/assets/illustrations/trophy-achievement.svg',
  '/assets/illustrations/empty-mistakes.svg',
  '/css/edtech-design-system.css',
  '/css/style.css',
  '/css/quiz.css',
  '/css/diagnostic.css',
  '/css/planner.css',
  '/css/checker.css',
  '/css/heritage-theme.css',
  '/css/mistakes.css',
  '/css/custom-exam.css',
  '/css/theme-focus.css',
  '/css/smart-importer.css',
  '/css/printable-exam.css',
  '/css/command-palette.css',
  '/css/result-view.css',
  '/css/icons.css',
  '/css/athenaeum-theme.css',
  '/css/modern-refine.css',
  '/js/icons.js',
  '/js/audio.js',
  '/js/api.js',
  '/js/state.js',
  '/js/router.js',
  '/js/onboarding.js',
  '/js/dashboard.js',
  '/js/subject-explorer.js',
  '/js/data-loader.js',
  '/js/formula-renderer.js',
  '/js/timer.js',
  '/js/study.js',
  '/js/question-schema.js',
  '/js/scoring-engine.js',
  '/js/quiz.js',
  '/js/checker.js',
  '/js/keyboard.js',
  '/js/mistakes.js',
  '/js/custom-exam.js',
  '/js/theme-focus.js',
  '/js/diagnostic-view.js',
  '/js/planner-view.js',
  '/js/auth-view.js',
  '/js/smart-importer.js',
  '/js/printable-exam.js',
  '/js/command-palette.js',
  '/js/confetti.js',
  '/js/result-card.js',
  '/js/intro-splash.js',
  '/js/tilt-3d.js',
  '/js/tenant-branding.js',
  '/js/app.js',
  '/data/subjects.json',
  '/data/toan11.json',
  '/data/vatli11.json',
  '/data/hoahoc11.json',
  '/data/tienganh11.json',
  '/data/lichsu11.json',
  '/data/sinhhoc11.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(STATIC_SHELL.map((assetUrl) => cache.add(assetUrl)));
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Only handle GET requests
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Ignore non-http(s)
  if (!url.protocol.startsWith('http')) return;

  // Never cache live bonus-points sync endpoints or external cloud KV
  if (url.pathname.startsWith('/api/bonus-points') || url.hostname === 'api.restful-api.dev' || url.hostname.endsWith('.workers.dev')) {
    return;
  }

  // Network-First for navigation, API endpoints, JavaScript, CSS, HTML, and JSON data to guarantee instant freshness
  const isAppCode = request.mode === 'navigate' ||
                    url.pathname.startsWith('/api/') ||
                    url.pathname.endsWith('.js') ||
                    url.pathname.endsWith('.css') ||
                    url.pathname.endsWith('.html') ||
                    url.pathname.endsWith('.json') ||
                    url.pathname.startsWith('/data/') ||
                    url.pathname === '/' ||
                    url.pathname === '/index.html' ||
                    url.pathname === '/index.html';

  if (isAppCode) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.open(CACHE_NAME).then(async (cache) => {
            const cachedResponse = await cache.match(request);
            if (cachedResponse) return cachedResponse;

            // Offline fallback from API endpoints to pre-cached Grade-11 static JSON banks
            if (url.pathname === '/api/subjects') {
              const fallbackSubjects = await cache.match('/data/subjects.json');
              if (fallbackSubjects) return fallbackSubjects;
            }
            const subjectApiMatch = url.pathname.match(/^\/api\/data\/([a-z0-9]+)$/);
            if (subjectApiMatch && url.searchParams.get('mode') !== 'exam') {
              const fallbackBank = await cache.match(`/data/${subjectApiMatch[1]}.json`);
              if (fallbackBank) return fallbackBank;
            }

            if (request.mode === 'navigate') {
              const shellHtml = await cache.match('/index.html');
              if (shellHtml) return shellHtml;
            }

            return new Response(JSON.stringify({ error: 'Offline and resource not cached' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' }
            });
          });
        })
    );
    return;
  }

  // Stale-While-Revalidate for other static assets (images, fonts, offline data)
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.match(request).then((cachedResponse) => {
        const fetchPromise = fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        }).catch(() => cachedResponse);

        return cachedResponse || fetchPromise;
      });
    })
  );
});

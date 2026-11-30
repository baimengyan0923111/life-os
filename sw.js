/* ============================================================================
   Life OS · Service Worker
   ----------------------------------------------------------------------------
   目标：让站点可离线打开、可被安卓 Chrome「安装应用」为桌面 App。
   作用域：站点根目录（GitHub Pages 上即 /life-os/），scope 默认 = sw.js 所在目录。

   缓存策略：
     1) 导航请求（打开页面 / 刷新，mode=navigate 或 destination=document）
        → network-first：联网时拿最新 HTML；断网时回落到缓存的 index.html。
     2) 同源静态资源（style.css / app.js / 图标 / manifest 等，仅 GET）
        → cache-first + 后台更新（stale-while-revalidate）：秒开，同时静默刷新缓存。
     3) 跨域请求（Supabase、GitHub API 等）与非 GET 请求
        → 完全不拦截、不缓存，交给网络（云端同步的数据绝不能被缓存成旧值）。
     4) 静态资源带 ?v=20261130a 查询串：缓存匹配统一 ignoreSearch，
        版本号变化时只改 CACHE_VER 即可整体换新缓存，不影响带查询串的请求。

   ⚠️ 维护约定：站点资源版本号（index.html 里的 ?v=）升级时，同步改下面的 CACHE_VER，
      旧缓存会在 activate 阶段被清理。
   ========================================================================== */

var CACHE_VER = '20261130a';
var CACHE_NAME = 'life-os-' + CACHE_VER;
var CACHE_PREFIX = 'life-os-';

/* 预缓存清单：全部为相对路径，兼容 GitHub Pages 子路径部署 */
var PRECACHE = [
  './',
  './index.html',
  './style.css?v=' + CACHE_VER,
  './app.js?v=' + CACHE_VER,
  './site.webmanifest',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon.svg',
  './favicon.ico'
];

/* ---------- install：预缓存核心资源 ---------- */
self.addEventListener('install', function (event) {
  /* 新 SW 立即进入 waiting → activating，避免用户装完还跑旧缓存 */
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      /* 逐个添加：单个资源 404 / 超时不至于让整个 install 失败 */
      return Promise.all(PRECACHE.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {
          return null;
        });
      }));
    })
  );
});

/* ---------- activate：清理旧版本缓存 ---------- */
self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE_NAME) return caches.delete(key);
        return null;
      }));
    }).then(function () {
      /* 立即接管所有页面，首次安装后无需再刷新一次才生效 */
      return self.clients.claim();
    })
  );
});

/* ---------- 工具函数 ---------- */
function isCacheable(res) {
  /* 只缓存本源的 200 响应（type=basic）；opaque / 跨域响应一律不缓存 */
  return !!res && res.ok && res.type === 'basic';
}

function networkFirst(request) {
  return fetch(request).then(function (res) {
    if (isCacheable(res)) {
      var copy = res.clone();
      caches.open(CACHE_NAME).then(function (cache) {
        /* 导航结果统一以 index.html 为键，避免 ?utm= / 各种查询串产生多份副本 */
        return cache.put('./index.html', copy);
      }).catch(function () { return null; });
    }
    return res;
  }).catch(function () {
    /* 断网 / 请求失败：优先用同 URL（忽略查询串）的缓存，再退到 index.html */
    return caches.match(request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return caches.match('./index.html', { ignoreSearch: true }).then(function (home) {
        if (home) return home;
        return new Response('', { status: 504, statusText: '离线且无可用缓存' });
      });
    });
  });
}

function cacheFirst(request) {
  return caches.match(request, { ignoreSearch: true }).then(function (hit) {
    var network = fetch(request).then(function (res) {
      if (isCacheable(res)) {
        var copy = res.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          return cache.put(request, copy);
        }).catch(function () { return null; });
      }
      return res;
    }).catch(function () {
      return null;
    });
    if (hit) return hit; /* 命中缓存立即返回，网络刷新在后台进行 */
    return network.then(function (res) {
      return res || new Response('', { status: 504, statusText: '离线且无可用缓存' });
    });
  });
}

/* ---------- fetch：按请求类型分流 ---------- */
self.addEventListener('fetch', function (event) {
  var request = event.request;

  /* 非 GET（登录、同步上传等写操作）一律不拦截 */
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }

  /* 只处理同源请求：Supabase / GitHub API 等跨域请求完全不介入，保证云端同步拿到实时数据 */
  if (url.origin !== self.location.origin) return;

  /* 站内页面导航：network-first，断网回落缓存 */
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(networkFirst(request));
    return;
  }

  /* 同源静态资源：cache-first + 后台更新 */
  event.respondWith(cacheFirst(request));
});

/* ---------- 消息通道：支持页面主动查询当前缓存版本（便于排查） ---------- */
self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type !== 'GET_VERSION') return;
  var reply = { type: 'VERSION', cacheName: CACHE_NAME, version: CACHE_VER };
  if (event.source && event.source.postMessage) event.source.postMessage(reply);
});

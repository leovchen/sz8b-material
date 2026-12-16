/* 深圳八上道法 · 材料题站 Service Worker
   策略：
     · install 不做网络预缓存（慢源站会卡 installing），只建缓存 + 秒激活
     · 跨域 CDN 图片（gcore）→ cache-first，opaque 响应也写入缓存
     · 同源页面导航 → 网络优先，失败回退缓存
     · 同源带版本资源（数据/脚本/图）→ 缓存优先（同版本内容不变）
   缓存名带站点前缀，避免与选择题站（同为 GitHub Pages 子路径）互删。 */
const BUILD = 'd8f';
const PREFIX = 'sz8b-material-';
const IMG_HOSTS = ['gcore.jsdelivr.net'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(BUILD).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.indexOf(PREFIX) === 0 && k !== BUILD).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function cacheFirst(req, revalidate) {
  const c = await caches.open(BUILD);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit) {
    if (revalidate) {
      fetch(req).then(f => { if (f && (f.ok || f.type === 'opaque')) c.put(req, f.clone()); }).catch(() => {});
    }
    return hit;
  }
  try {
    const fresh = await fetch(req);
    if (fresh && (fresh.ok || fresh.type === 'opaque')) c.put(req, fresh.clone()).catch(() => {});
    return fresh;
  } catch (err) {
    const fallback = await c.match(req, { ignoreSearch: true });
    return fallback || Response.error();
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);

  /* 跨域 CDN 图片：缓存优先（此前直接 return 导致每张图每次走网络） */
  if (IMG_HOSTS.indexOf(u.hostname) >= 0 && /\.(webp|png|jpe?g|gif)$/i.test(u.pathname)) {
    e.respondWith(cacheFirst(req, false));
    return;
  }
  if (u.origin !== location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(r => {
      if (r && r.ok) {
        const cp = r.clone();
        caches.open(BUILD).then(c => { c.put('./', cp); c.put('index.html', cp.clone()); });
      }
      return r;
    }).catch(() => caches.match('index.html') || caches.match('./')));
    return;
  }

  const versioned = u.searchParams.has('v');
  const isData = u.pathname.indexOf('/data/') >= 0;
  const isImg = /\.(webp|png|jpe?g|gif|svg)$/i.test(u.pathname);
  if (versioned || isData || isImg) {
    e.respondWith(cacheFirst(req, isImg));
    return;
  }

  e.respondWith(fetch(req).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(BUILD).then(c => c.put(req, cp)); }
    return r;
  }).catch(() => caches.match(req).then(hit => hit || caches.match('index.html'))));
});

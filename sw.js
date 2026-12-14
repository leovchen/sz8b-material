const BUILD = 'd8a';
/* 应用外壳带版本号；数据片由 app.js 统一加 ?v=BUILD。
   缓存策略：
     · 带版本的脚本 / 数据 / 图片 → 缓存优先（同版本内容不变，零往返）
     · 页面导航 → 网络优先，离线回退缓存
     · 无版本代码 → 网络优先，避免新旧版本混用
   发布新版本只需改 BUILD / index.html 版本号，旧缓存会在 activate 清掉。 */
const V = '?v=' + BUILD;
const CORE = [
  "./", "index.html",
  "app.js" + V,
  "data/mmeta.js" + V, "data/mlesson.js" + V,
  "data/magg.js" + V, "data/mindex.js" + V
];

self.addEventListener('install', e => {
  /* install 不做网络预缓存：慢源站会把安装卡在 installing，二次缓存永不生效。
     只建缓存 + 秒激活，导航壳由 fetch 分支后台回填。 */
  e.waitUntil(caches.open(BUILD).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== BUILD).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function cacheFirst(req, revalidate) {
  const c = await caches.open(BUILD);
  const hit = await c.match(req);
  if (hit) {
    if (revalidate) {
      fetch(req).then(f => { if (f && f.ok) c.put(req, f.clone()); }).catch(() => {});
    }
    return hit;
  }
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok) c.put(req, fresh.clone()).catch(() => {});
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
  if (u.origin !== location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('index.html')));
    return;
  }

  const versioned = u.searchParams.has('v');
  const isData = u.pathname.indexOf('/data/') >= 0;
  const isImg = /\.(webp|png|jpe?g|gif|svg)$/i.test(u.pathname);
  if (versioned || isData || isImg) {
    e.respondWith(cacheFirst(req, isImg));   // 图片后台静默刷新；脚本按版本immutable
    return;
  }

  /* 兜底：无版本代码仍走网络优先，离线用缓存 */
  e.respondWith(fetch(req).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(BUILD).then(c => c.put(req, cp)); }
    return r;
  }).catch(() => caches.match(req).then(hit => hit || caches.match('index.html'))));
});

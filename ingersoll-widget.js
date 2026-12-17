/* ==========================================================================
   Ingersoll Catalog Widget — shared rendering logic
   --------------------------------------------------------------------------
   Hosted at:
     https://raw.githubusercontent.com/ingersollsteve90-ux/ingersoll-catalog-widget/main/ingersoll-widget.js

   This file is loaded via <script src="..."> from every catalog-section
   widget on caseingersollparts.com. It defines:

     1. window.IngersollCatalog — the shared live-Duda-store lookup module.
        Guarded so however many section widgets are on one page, the
        ~8,700-product catalog is fetched exactly ONCE and shared by all
        of them.

     2. window.IngersollWidgetInit(root, hotspots, footnotesText) — call
        this once per widget instance, passing:
          - root:          the widget's own .ingersoll-catalog-widget element
          - hotspots:       that section's hotspot array (ref/x/y/partNo/desc,
                            or ref/x/y/variants for serial-number splits)
          - footnotesText: that section's free-text serial-number notes,
                            or "" if none

   DATA MODEL (per hotspot)
   ------------------------
   Each hotspot has a ref/x/y (position on the diagram) plus EITHER:
     - flat fields: partNo, desc                          (single-part ref)
   OR:
     - a "variants" array, each entry shaped like the flat fields above,
       plus a "serialNote" string describing which serial-number range it
       applies to (e.g. "* Prior to S/N 12345", "** S/N 12345 & up").

   Stock status, price, and the Add-to-Cart link are NOT stored here —
   they're resolved live from the Duda store at page-load time via
   IngersollCatalog, keyed off partNo. If a partNo has no match in the live
   catalog, that reliably means it's NSS/O·L (not sold separately / obtain
   locally) for this project.

   Do not hand-edit this file per catalog page — it's identical for every
   section. Per-section data lives inline in each widget's own small
   <script> block that calls IngersollWidgetInit().
   ========================================================================== */

/* ---------------------------------------------------------------------- */
/* Shared live-catalog module — ONE instance for the whole page, however  */
/* many catalog-section widgets are stacked on it.                       */
/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
/* Mobile layout fix — injected once per page. Every already-pasted       */
/* section widget carries its own embedded copy of the mobile CSS, baked  */
/* in at build time. Rather than require re-pasting all of them whenever  */
/* a shared style bug is found, inject a corrected stylesheet here that   */
/* naturally overrides the embedded copies (later same-specificity rules  */
/* win the cascade) — this one file update fixes every section already   */
/* on the page, old and new, with no re-pasting needed.                   */
/* --------------------------------------------------------------------- */
(function () {
  if (window.__ingersollMobileFixInjected) return;
  window.__ingersollMobileFixInjected = true;

  var style = document.createElement('style');
  style.textContent =
    '@media(max-width:768px){' +
    '.ingersoll-catalog-widget{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;}' +
    '.spread{flex-direction:column!important;overflow:visible!important;min-height:0!important;}' +
    '.diagram-panel{flex:0 0 auto!important;width:100%!important;height:60vh!important;min-height:350px!important;max-height:550px!important;border-right:none!important;border-bottom:2px solid #D9D4C8!important;}' +
    '.parts-panel{flex:0 0 auto!important;overflow-y:visible!important;max-height:none!important;}' +
    '}';
  document.head.appendChild(style);
})();

/* ---------------------------------------------------------------------- */
/* Centralized environment/tunables config — added 2026-09-16. This is    */
/* deliberately LIGHTWEIGHT: values already hardcoded throughout this     */
/* file (retry counts, backoff delays, the live-catalog cache TTL) live   */
/* here instead, plus a `platform` tag used only for log labeling right   */
/* now. It is NOT a data-source switch — window.IngersollCatalog's        */
/* Duda-specific fetch (dmAPI.loadCollectionsAPI, Duda's own pagination   */
/* and field shapes) and the Shopify pilot's Storefront-API adapter       */
/* (claude/ingersoll-shopify-adapter.js) are different enough — different */
/* APIs, different pagination, an entirely different Add-to-Cart flow —   */
/* that swapping between them is real adapter work, not a config value.   */
/* That stays a separate, deliberate piece of work once the Shopify pilot */
/* is proven at full-catalog scale, not something to guess the shape of   */
/* here. Object.assign'd onto (rather than replacing) any IngersollEnv a  */
/* page already set before this script runs, so a future page only needs */
/* to override the specific keys it cares about, e.g.:                   */
/*   <script>window.IngersollEnv = { platform: 'shopify' };</script>      */
/*   <script src=".../ingersoll-widget.js"></script>                     */
/* ---------------------------------------------------------------------- */
window.IngersollEnv = Object.assign({
  platform: 'duda',            // label only right now — see note above
  fetchRetries: 2,             // JSON fetches (book-mode index/section data, opt-in manifest/per-section data)
  fetchRetryDelayMs: 700,
  imageRetries: 2,             // diagram <img> loads
  imageRetryDelayMs: 900,
  catalogCacheTtlMs: 30 * 60 * 1000  // live product-catalog (stock/price) sessionStorage cache
}, window.IngersollEnv || {});

/* ---------------------------------------------------------------------- */
/* Shared fetch-with-retry-and-fallback helpers — added 2026-09-15 after  */
/* confirming, via a live browser console capture, a genuine 403 from     */
/* cdn.jsdelivr.net on an otherwise-healthy section JSON file. Used by    */
/* every dynamic JSON fetch in this file (book mode's index/section data, */
/* the opt-in per-section and per-manifest data fetches) and by diagram   */
/* image loading further down. Two independent layers of resilience:     */
/*                                                                        */
/*   1. Retries a FAILED ATTEMPT — whether that's a rejected fetch()      */
/*      (dropped connection, DNS) OR a resolved-but-bad HTTP response     */
/*      (403/429/5xx from jsDelivr) — a few times with a short backoff    */
/*      between attempts. Before this, a non-ok HTTP response was never   */
/*      retried at all (only actual network-level rejections were,       */
/*      because the `!res.ok` check happened in a `.then()` outside the   */
/*      old retry helper's try/catch scope) — exactly the gap that let a  */
/*      single jsDelivr 403 permanently fail a page view that a second    */
/*      attempt would have resolved.                                     */
/*   2. If every retry against the primary URL still fails, and that URL  */
/*      is a jsDelivr "/gh/" GitHub-mirror URL, falls back to fetching    */
/*      the same file directly from raw.githubusercontent.com — a second,*/
/*      independent host, not just another attempt at the same one —     */
/*      before finally giving up.                                        */
/* ---------------------------------------------------------------------- */
function ingersollJsDelivrToRawGithub(url) {
  var m = /^https:\/\/cdn\.jsdelivr\.net\/gh\/([^\/]+)\/([^@\/]+)@([^\/]+)\/(.+)$/.exec(url || '');
  if (!m) return null;
  return 'https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + m[3] + '/' + m[4];
}

function ingersollIsRetryableStatus(status) {
  return status === 403 || status === 429 || (status >= 500 && status < 600);
}

// Attempts `url` up to `retries + 1` times total, with `delayMs` between
// attempts, retrying both network-level failures AND retryable-but-bad
// HTTP responses. Resolves with the Response object on success (2xx) or
// on a non-retryable bad status (e.g. a genuine 404 — retrying that would
// never help). Rejects only if every attempt threw a network-level error.
function ingersollFetchWithRetry(url, retries, delayMs) {
  function attempt(retriesLeft) {
    return fetch(url).then(function (res) {
      if (res.ok || !ingersollIsRetryableStatus(res.status) || retriesLeft <= 0) {
        return res;
      }
      return new Promise(function (resolve) { setTimeout(resolve, delayMs); })
        .then(function () { return attempt(retriesLeft - 1); });
    }, function (err) {
      if (retriesLeft <= 0) throw err;
      return new Promise(function (resolve) { setTimeout(resolve, delayMs); })
        .then(function () { return attempt(retriesLeft - 1); });
    });
  }
  return attempt(retries);
}

// Same as above, but if every retry against `url` itself still fails (bad
// status or network error) and `url` is a jsDelivr "/gh/" URL, makes one
// more attempt against the same file on raw.githubusercontent.com before
// giving up. This is what actually recovers from a jsDelivr-side outage
// rather than just a transient blip on the same host.
function ingersollFetchWithFallback(url, retries, delayMs) {
  function tryFallback(prevErrOrRes) {
    var fallbackUrl = ingersollJsDelivrToRawGithub(url);
    if (!fallbackUrl) {
      if (prevErrOrRes instanceof Response) return prevErrOrRes;
      throw prevErrOrRes;
    }
    return fetch(fallbackUrl).catch(function () {
      if (prevErrOrRes instanceof Response) return prevErrOrRes;
      throw prevErrOrRes;
    });
  }

  return ingersollFetchWithRetry(url, retries, delayMs).then(function (res) {
    return res.ok ? res : tryFallback(res);
  }, function (err) {
    return tryFallback(err);
  });
}

window.IngersollCatalog = window.IngersollCatalog || (function () {
  var cache = null;
  var byNamePrefix = {};
  var bySku = {};
  var loadPromise = null;

  function normalize(s) {
    return (s || '').toString().trim().toUpperCase().replace(/\s+/g, '');
  }

  // Pull the leading part-number token off a product name like
  // "C20738 GASKET - COVER TO VALVE PLATE - ONAN 149-1323" -> "C20738"
  function namePrefixPartNo(name) {
    if (!name) return '';
    var firstToken = name.trim().split(/\s+/)[0];
    return normalize(firstToken);
  }

  function indexItems(items) {
    byNamePrefix = {};
    bySku = {};
    items.forEach(function (item) {
      var d = item && item.data;
      if (!d) return;
      var prefixKey = namePrefixPartNo(d.name);
      if (prefixKey && prefixBetter(item, byNamePrefix[prefixKey], prefixKey)) byNamePrefix[prefixKey] = item;
      var skuKey = normalize(d.sku);
      if (skuKey) bySku[skuKey] = item;
    });
  }

  // Several products can share a leading part number in their names, e.g.
  // "C44818 FUEL TANK..." (SKU C44818, in stock) and "C44818 USED FUEL
  // TANK" (SKU C44818_USED, 0 in stock). The last one returned used to win,
  // so catalogs showed the in-stock part as out of stock (2026-12-17 bug
  // report, 111 parts). Prefer the product whose SKU is the number itself,
  // then an in-stock one, else keep the first seen.
  function prefixBetter(cand, cur, key) {
    if (!cur || !cur.data) return true;
    var cSku = normalize(cand.data.sku) === key, uSku = normalize(cur.data.sku) === key;
    if (cSku !== uSku) return cSku;
    var cIn = cand.data.stock_status === 'IN_STOCK', uIn = cur.data.stock_status === 'IN_STOCK';
    return cIn && !uIn;
  }

  function fetchAllPages() {
    return new Promise(function (resolve, reject) {
      dmAPI.runOnReady('ingersollCatalogFetch', function () {
        dmAPI.loadCollectionsAPI().then(function (api) {
          return api.storeData('catalog_product').select('name', 'sku', 'price', 'stock_status', 'seo_url').pageSize(100).pageNumber(0).get();
        }).then(function (firstPage) {
          var totalPages = (firstPage.page && firstPage.page.totalPages) || 1;
          var allValues = (firstPage.values || []).slice();

          if (totalPages <= 1) {
            resolve(allValues);
            return;
          }

          var pagePromises = [];
          for (var p = 1; p < totalPages; p++) {
            (function (pageNum) {
              pagePromises.push(
                dmAPI.loadCollectionsAPI().then(function (api) {
                  return api.storeData('catalog_product').select('name', 'sku', 'price', 'stock_status', 'seo_url').pageSize(100).pageNumber(pageNum).get();
                })
              );
            })(p);
          }

          Promise.all(pagePromises).then(function (pages) {
            pages.forEach(function (pg) {
              if (pg && pg.values) allValues.push.apply(allValues, pg.values);
            });
            resolve(allValues);
          }).catch(reject);
        }).catch(reject);
      });
    });
  }

  var CACHE_KEY = 'ingersollCatalogCache_v1';
  var CACHE_TTL_MS = window.IngersollEnv.catalogCacheTtlMs; // default 30 min — long enough to cover a normal browsing session

  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (Date.now() - parsed.t > CACHE_TTL_MS) return null;
      return parsed.items;
    } catch (e) {
      return null; // storage unavailable/corrupt — just refetch normally
    }
  }

  function writeCache(items) {
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), items: items }));
    } catch (e) {
      // storage full or unavailable — not fatal, just skip caching this time
    }
  }

  /* -------------------------------------------------------------------- */
  /* Superseded part numbers (added 2026-11-23). Many catalog callouts    */
  /* print an OLD part number that Case/Ingersoll later replaced.         */
  /* subs-map.json (same repo and commit as this file) maps each old      */
  /* number to the store part that replaced it, built from the 2004 Parts */
  /* Substitution List with Steve's 2026-11-09 review applied. lookup()  */
  /* uses it like this:                                                   */
  /*   - Old number not in the store, or out of stock, and the newer part */
  /*     IS in stock -> show the newer part (replacedBy note + its link). */
  /*   - Old number not in the store at all -> show the newer part even   */
  /*     if it's out of stock (better than "Not Sold Sep.").              */
  /*   - Old number in stock AND newer part in stock -> keep the old part */
  /*     and add a "newer part number also available" note.               */
  /* If the map can't load, everything behaves exactly as before.         */
  /* -------------------------------------------------------------------- */
  var subsMap = {};
  var resolved = {};

  function subsMapUrl() {
    if (window.IngersollEnv.subsMapUrl) return window.IngersollEnv.subsMapUrl;
    var src = (document.currentScript && document.currentScript.src) || '';
    if (!src) {
      var s = document.querySelector('script[src*="ingersoll-widget.js"]');
      src = s ? s.src : '';
    }
    return src ? src.replace(/ingersoll-widget\.js(\?.*)?$/, 'subs-map.json') : null;
  }
  var SUBS_MAP_URL = subsMapUrl(); // read now: document.currentScript is only set while this file first runs

  function loadSubsMap() {
    if (!SUBS_MAP_URL) return Promise.resolve();
    var env = window.IngersollEnv;
    return ingersollFetchWithFallback(SUBS_MAP_URL, env.fetchRetries, env.fetchRetryDelayMs)
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) { subsMap = (data && data.map) || {}; resolved = {}; })
      .catch(function (err) {
        console.warn('Ingersoll: superseded-part map unavailable; old numbers will not redirect.', err);
      });
  }

  function load() {
    if (loadPromise) return loadPromise;

    var mapPromise = loadSubsMap();
    var cached = readCache();
    var catalogPromise;
    if (cached) {
      cache = cached;
      indexItems(cached);
      catalogPromise = Promise.resolve(cached);
    } else {
      catalogPromise = fetchAllPages().then(function (items) {
        cache = items;
        indexItems(items);
        writeCache(items);
        return items;
      });
    }
    loadPromise = Promise.all([catalogPromise, mapPromise]).then(function (r) {
      resolved = {};
      return r[0];
    });
    return loadPromise;
  }

  function toLive(item) {
    var d = item.data;
    return {
      found: true,
      name: d.name,
      description: d.description,
      price: typeof d.price === 'number' ? d.price : null,
      status: d.stock_status || null,
      // Duda's Store API has no "page_item_url" field (that assumption was
      // wrong and caused every Add to Cart link to 404). The real product
      // page path is built from seo_url, prefixed with /product/.
      url: d.seo_url ? ('/product/' + d.seo_url) : null
    };
  }

  function exactItem(key) {
    // Exact SKU first: a name-prefix match can be a different listing
    // (a _USED or -COPY product that starts with the same number).
    var it = bySku[key] || byNamePrefix[key];
    return it && it.data ? it : null;
  }

  // Follows the old -> new chain (up to 6 steps, loop-safe) and returns the
  // first newer number that exists in the store: { partNo, live } or null.
  function newerPart(key) {
    var seen = {}; seen[key] = 1;
    var first = null;
    var cur = subsMap[key];
    for (var i = 0; cur && i < 6 && !seen[cur]; i++) {
      seen[cur] = 1;
      var it = exactItem(cur);
      if (it) {
        var hit = { partNo: cur, live: toLive(it) };
        if (hit.live.status === 'IN_STOCK') return hit;
        first = first || hit;
      }
      cur = subsMap[cur];
    }
    return first;
  }

  // Returns { found, name, description, price, status, url } or null, plus
  // replacedBy (this is the newer part shown in place of the printed
  // number) or newer (the printed number is stocked, and so is this newer
  // one). null reliably means NSS/O·L for this project (see note above).
  function lookup(partNo) {
    if (!cache) return null;
    var key = normalize(partNo);
    if (!key) return null;

    // Placeholder part numbers (NSS = not separately serviced, TBD, N/A,
    // with optional footnote stars / stray digits like "NSS*", "NSS22") are
    // never real SKUs -- skip the store lookup so they always render as
    // NSS/O·L. Without this, "NSS" matched the real store product
    // "NSS USED DIFFERENTIAL CASE" by name prefix (2026-10-01 bug report).
    if (/^(NSS|TBD|N\/?A)\**\d*$/.test(key)) return null;

    if (resolved.hasOwnProperty(key)) return resolved[key];
    return (resolved[key] = resolveLive(key));
  }

  function resolveLive(key) {
    var item = exactItem(key);
    var newer = subsMap[key] ? newerPart(key) : null;

    if (item) {
      var live = toLive(item);
      if (newer && newer.live.status === 'IN_STOCK') {
        if (live.status === 'IN_STOCK') {
          live.newer = { partNo: newer.partNo, url: newer.live.url };
        } else {
          return Object.assign(newer.live, { replacedBy: newer.partNo });
        }
      }
      return live;
    }

    if (newer) return Object.assign(newer.live, { replacedBy: newer.partNo });

    item = cache.find(function (it) {
      var d = it && it.data;
      if (!d) return false;
      return normalize(d.name).indexOf(key) !== -1 ||
             normalize(d.description).indexOf(key) !== -1;
    });

    if (!item || !item.data) return null;
    return toLive(item);
  }

  return { load: load, lookup: lookup };
})();

/* ---------------------------------------------------------------------- */
/* Auto-refresh on back-button return. Add to Cart navigates in the same */
/* tab, so the most common return path is the browser's own Back button. */
/* pageshow with event.persisted=true fires specifically on a bfcache    */
/* restore (the instant, no-reload page-restore browsers do on Back),    */
/* which is an unambiguous signal they just came back from adding        */
/* something to cart, so refresh automatically rather than asking.       */
/* ------------------------------------------------------------------- */
window.addEventListener('pageshow', function (event) {
  if (event.persisted && document.querySelector('.ingersoll-catalog-widget')) {
    location.reload();
  }
});

/* ---------------------------------------------------------------------- */
/* Catalog navigation — each section gets its own prev/next + a shared    */
/* section-index dropdown. The nav bar lives in NORMAL page flow, right   */
/* below each section's own header (outside the internally-scrolling      */
/* diagram/parts panels), so it naturally stays visible while that        */
/* section is on screen and scrolls away with it once you move past —     */
/* no position:fixed/sticky needed, and no scroll-tracking required,      */
/* since each section's prev/next is fully known from its own position    */
/* in the registry, not from "what's currently visible."                  */
/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
/* Shared activation queue — spreads each section's initial DOM build     */
/* (hotspot dots + parts table rows) across idle time instead of doing    */
/* ALL sections synchronously in one blocking burst on page load. This is */
/* NOT visibility-based (unlike the abandoned IntersectionObserver        */
/* attempt above) — every section still activates, in the same page       */
/* order as before, just spread out over several idle slices rather than  */
/* one long main-thread block. On a 60+ section catalog page this is the  */
/* difference between the tab freezing for a couple seconds vs. the top   */
/* of the page being interactive almost immediately while the rest        */
/* finishes in the background. Falls back to setTimeout chunking on       */
/* browsers without requestIdleCallback (Safari).                         */
/* ---------------------------------------------------------------------- */
window.IngersollActivationQueue = window.IngersollActivationQueue || (function () {
  var queue = [];
  var scheduled = false;

  function runChunk(deadline) {
    while (queue.length && (!deadline || deadline.timeRemaining() > 4 || deadline.didTimeout)) {
      var fn = queue.shift();
      try { fn(); } catch (e) { console.error('Ingersoll widget: section activation failed', e); }
    }
    if (queue.length) {
      schedule();
    } else {
      scheduled = false;
    }
  }

  function schedule() {
    scheduled = true;
    if (window.requestIdleCallback) {
      requestIdleCallback(runChunk, { timeout: 200 });
    } else {
      setTimeout(function () { runChunk(null); }, 16);
    }
  }

  function enqueue(fn) {
    queue.push(fn);
    if (!scheduled) schedule();
  }

  return { enqueue: enqueue };
})();

window.IngersollCatalogNav = window.IngersollCatalogNav || (function () {
  var sections = []; // { title, root }
  var dropdown;

  function buildDropdown() {
    dropdown = document.createElement('div');
    dropdown.setAttribute('style',
      'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);' +
      'z-index:99997;background:#fff;border-radius:8px;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.35);max-height:70vh;overflow-y:auto;' +
      'display:none;min-width:300px;max-width:90vw;font-family:Georgia,serif;'
    );
    document.body.appendChild(dropdown);

    var backdrop = document.createElement('div');
    backdrop.setAttribute('style',
      'position:fixed;inset:0;z-index:99996;background:rgba(0,0,0,.35);display:none;'
    );
    document.body.appendChild(backdrop);
    dropdown.__backdrop = backdrop;

    backdrop.addEventListener('click', closeDropdown);
  }

  function closeDropdown() {
    dropdown.style.display = 'none';
    dropdown.__backdrop.style.display = 'none';
  }

  function renderDropdown(currentRoot) {
    dropdown.innerHTML = '';
    sections.forEach(function (s) {
      var item = document.createElement('div');
      item.textContent = s.title;
      var active = s.root === currentRoot;
      item.setAttribute('style',
        'padding:11px 18px;cursor:pointer;border-bottom:1px solid #eee;' +
        'font-size:13px;color:#1A1A1A;' +
        (active ? 'background:#F5F3EE;font-weight:700;' : '')
      );
      item.addEventListener('mouseenter', function () { item.style.background = '#F5F3EE'; });
      item.addEventListener('mouseleave', function () { item.style.background = active ? '#F5F3EE' : ''; });
      item.addEventListener('click', function () {
        s.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
        closeDropdown();
      });
      dropdown.appendChild(item);
    });
  }

  // Every registered section's own bar reflects its true neighbors, so
  // this needs to re-run for ALL sections whenever a new one registers
  // (an earlier section's "next" label may only become known once a
  // later section finishes loading in).
  function updateAllBars() {
    sections.forEach(function (s, i) {
      var bar = s.root.querySelector('.section-nav-bar');
      if (!bar) return;
      var prevBtn = bar.querySelector('.section-nav-prev');
      var nextBtn = bar.querySelector('.section-nav-next');

      if (i > 0) {
        var prevTarget = sections[i - 1];
        prevBtn.textContent = '← ' + prevTarget.title;
        prevBtn.onclick = function () {
          prevTarget.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      } else {
        prevBtn.textContent = '';
        prevBtn.onclick = null;
      }

      if (i < sections.length - 1) {
        var nextTarget = sections[i + 1];
        nextBtn.textContent = nextTarget.title + ' →';
        nextBtn.onclick = function () {
          nextTarget.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      } else {
        nextBtn.textContent = '';
        nextBtn.onclick = null;
      }
    });
  }

  // Called once per widget, as each section initializes. Sections may
  // register slightly out of order relative to on-screen position if
  // their scripts happen to resolve at different times, so keep the
  // list sorted by each root's actual position in the document.
  function register(title, root) {
    if (!dropdown) buildDropdown();

    sections.push({ title: title, root: root });
    sections.sort(function (a, b) {
      return a.root.compareDocumentPosition(b.root) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    var toggleBtn = root.querySelector('.section-nav-toggle');
    if (toggleBtn && !toggleBtn.dataset.ingersollWired) {
      toggleBtn.dataset.ingersollWired = 'true';
      toggleBtn.addEventListener('click', function () {
        var showing = dropdown.style.display === 'block';
        if (showing) {
          closeDropdown();
        } else {
          renderDropdown(root);
          dropdown.style.display = 'block';
          dropdown.__backdrop.style.display = 'block';
        }
      });
    }

    updateAllBars();
  }

  return { register: register };
})();

/* ---------------------------------------------------------------------- */
/* Per-widget rendering logic — call once per widget instance, passing   */
/* that widget's own root element, hotspots array, footnotes text, and    */
/* section title (used for the shared prev/next nav + section index).    */
/* ---------------------------------------------------------------------- */
window.IngersollWidgetInit = function (root, hotspots, footnotesText, sectionTitle) {
  window.IngersollCatalogNav.register(sectionTitle, root);

  let catalogLoaded = false;
  let activeRef = null;
  let hoveredIndex = null; // which hotspot (by array index) the cursor is over, for the zoom preview to highlight

  // Normalize every hotspot to always have a `variants` array internally,
  // so the rest of the code only has to handle one shape.
  function normalizedVariants(h) {
    if (h.variants && h.variants.length) return h.variants;
    return [{
      serialNote: null,
      partNo: h.partNo,
      desc: h.desc
    }];
  }

  // Merges live catalog data onto a variant, non-destructively. Before
  // IngersollCatalog.load() resolves, live is null and isInStock is false;
  // the rendering functions show a "checking stock" state in that window.
  function withLive(v) {
    const live = window.IngersollCatalog.lookup(v.partNo);
    return Object.assign({}, v, {
      live: live,
      isInStock: !!live && live.status === 'IN_STOCK'
    });
  }

  // Superseded-part notes (2026-11-23), shown under the description.
  // replacedBy: the printed number was replaced, and the row now sells the
  // newer part. newer: the printed number is in stock, and a newer
  // replacement number is in stock too.
  function subNoteHtml(v, forTooltip) {
    const live = v.live;
    if (!live) return '';
    if (live.replacedBy) {
      return `<div class="sub-note">Replaced by <b>${live.replacedBy}</b></div>`;
    }
    if (live.newer) {
      const pn = `<b>${live.newer.partNo}</b>`;
      const link = (!forTooltip && live.newer.url)
        ? `<a href="${live.newer.url}" onclick="event.stopPropagation()">${pn}</a>` : pn;
      return `<div class="sub-note">Newer part number ${link} also available</div>`;
    }
    return '';
  }

  // A hotspot is "out of stock" for dot-coloring purposes only once the
  // catalog has finished loading AND every variant came back unavailable.
  // Before that, dots render in their normal color rather than flashing.
  function hotspotIsOut(h) {
    if (!catalogLoaded) return false;
    return normalizedVariants(h).map(withLive).every(v => !v.isInStock);
  }

  // A hotspot entry with no numeric x/y is a "table-only" part: it gets a
  // parts-table row (with live stock / Add to Cart) but no dot on the
  // diagram. Used for sections whose diagram is too poor to place dots on
  // (e.g. catalog 1236's first section). Entries with x/y are unaffected.
  function hasDot(h) {
    return typeof h.x === 'number' && typeof h.y === 'number';
  }

  function buildHotspots() {
    const wrap = root.querySelector('.diagram-wrap');
    wrap.querySelectorAll('.hotspot').forEach(e => e.remove());

    hotspots.forEach((h, idx) => {
      if (!hasDot(h)) return;
      const dot = document.createElement('div');
      const variants = normalizedVariants(h);
      dot.className = 'hotspot' + (hotspotIsOut(h) ? ' is-out' : '') + (variants.length > 1 ? ' has-variants' : '');
      dot.dataset.hsRef = h.ref;
      dot.dataset.hsIndex = idx;
      dot.textContent = h.ref;
      dot.style.left = h.x + '%';
      dot.style.top = h.y + '%';

      dot.addEventListener('mouseenter', (e) => { showTooltip(e, h); hoveredIndex = idx; refreshZoomDots(); });
      dot.addEventListener('mouseleave', () => { hideTooltip(); hoveredIndex = null; refreshZoomDots(); });
      dot.addEventListener('click', () => selectPart(h.ref));

      wrap.appendChild(dot);
      sizeHotspot(dot);
    });
  }

  // Keeps the mirrored dots inside the zoom preview in sync with which
  // hotspot (if any) the cursor is currently over. Called whenever hover
  // state changes AND every time the zoom preview repositions itself.
  function refreshZoomDots() {
    const zpDots = root.querySelectorAll('.zp-dot');
    zpDots.forEach(d => d.classList.toggle('zp-active', Number(d.dataset.hsIndex) === hoveredIndex));
  }

  // Sizes the diagram to fit the available panel space as large as
  // possible while preserving its aspect ratio, tightly hugging the
  // rendered image (critical: hotspot dots are positioned as % of
  // .diagram-wrap, so wrap must always exactly match the image's own
  // rendered bounding box, never a padded/letterboxed container).
  //
  // This is done with real measured pixel values rather than CSS
  // percentages deliberately: percentage height only resolves against
  // an ancestor with an explicit (non-auto-derived) height, and every
  // pure-CSS approach tried here (flex, grid, aspect-ratio) reintroduced
  // that same ambiguity in a different guise. Measuring directly with
  // JS and setting explicit px values sidesteps the issue entirely.
  function sizeDiagramContainer() {
    const panel = root.querySelector('.diagram-panel');
    const wrap = root.querySelector('.diagram-wrap');
    const img = root.querySelector('.diagram-img');
    const cs = getComputedStyle(panel);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availW = panel.clientWidth - padX;
    const availH = panel.clientHeight - padY;
    wrap.style.maxWidth = availW + 'px';
    wrap.style.maxHeight = availH + 'px';
    img.style.maxWidth = availW + 'px';
    img.style.maxHeight = availH + 'px';
  }
  function setupDiagramSizing() {
    sizeDiagramContainer();
    ingersollObserveResize(root.querySelector('.diagram-panel'), sizeDiagramContainer);
  }

  function sizeHotspot(el) {
    const wrapWidth = root.querySelector('.diagram-wrap').offsetWidth;
    // 2.16% of a normal-width diagram looks right, but the same percentage
    // on a narrow diagram (e.g. the tall, skinny ring/piston pages) shrinks
    // to an illegible sliver. Clamp to a sensible min/max instead of pure
    // percentage scaling, so every diagram gets a legible, clickable dot.
    // Optional per-section override (book-mode section JSON "dotSizePct"):
    // the printed callout circle's diameter as a % of the diagram width, so
    // dots match the circles on diagrams whose circles are drawn large.
    // Sections without the field keep the original 18-32px behaviour.
    const pct = parseFloat(root.dataset.dotSizePct);
    const size = pct > 0
      ? Math.min(96, Math.max(18, wrapWidth * pct / 100))
      : Math.min(32, Math.max(18, wrapWidth * 0.0216));
    el.style.width = size + 'px';
    el.style.height = size + 'px';
    el.style.fontSize = Math.max(9, size * 0.4) + 'px';
  }

  function setupHotspotResize() {
    ingersollObserveResize(root.querySelector('.diagram-wrap'), () =>
      root.querySelectorAll('.hotspot').forEach(sizeHotspot));
  }

  // Magnifier lens: lets people read fine print / closely-packed ref numbers
  // without needing the whole diagram to be huge. Works with mouse hover
  // (desktop) and touch drag (mobile/tablet).
  function initMagnifier() {
    const wrap = root.querySelector('.diagram-wrap');
    const img = root.querySelector('.diagram-img');
    const preview = root.querySelector('.zoom-preview');
    const zpDotsContainer = root.querySelector('.zp-dots');
    const hint = root.querySelector('.mag-hint');
    const ZOOM = 2.5;
    let hintShown = false;

    // Mirror every hotspot as a small dot inside the zoom preview, in the
    // same left-to-right order as the real dots (so array index lines up
    // with dataset.hsIndex on the real dots for highlight matching).
    // Built lazily on first actual use, not eagerly here — on a large
    // catalog page, building this for every section on activation roughly
    // doubles the DOM node count for sections nobody ends up hovering.
    let zpDotsBuilt = false;
    function ensureZpDots() {
      if (zpDotsBuilt) return;
      zpDotsBuilt = true;
      hotspots.forEach((h, idx) => {
        const zd = document.createElement('div');
        zd.className = 'zp-dot';
        zd.textContent = h.ref;
        zd.dataset.hsIndex = idx;
        zpDotsContainer.appendChild(zd);
      });
    }

    // The zoomed view lives in a FIXED spot in the parts panel, not floating
    // over the cursor - a floating lens covers exactly the dot you're trying
    // to click, and can run off-screen near the edges of the diagram. A
    // fixed preview area never overlaps anything you need to interact with.
    function updateLens(clientX, clientY) {
      const imgRect = img.getBoundingClientRect();
      const x = clientX - imgRect.left;
      const y = clientY - imgRect.top;

      if (x < 0 || y < 0 || x > imgRect.width || y > imgRect.height) {
        preview.classList.remove('active');
        return;
      }
      ensureZpDots();
      if (!hintShown) { hint.classList.add('hidden'); hintShown = true; }

      preview.classList.add('active');
      const pw = preview.offsetWidth, ph = preview.offsetHeight;
      const bgX = pw / 2 - x * ZOOM;
      const bgY = ph / 2 - y * ZOOM;
      preview.style.backgroundImage = `url(${img.src})`;
      preview.style.backgroundSize = `${imgRect.width * ZOOM}px ${imgRect.height * ZOOM}px`;
      preview.style.backgroundPosition = `${bgX}px ${bgY}px`;

      // Reposition every mirrored dot to match the current pan/zoom, hiding
      // any that have panned outside the visible preview area, and light up
      // whichever one the cursor is actually over on the real diagram -
      // this is what lets someone confirm they've got the right ref number
      // before clicking, rather than guessing from a tightly-packed cluster.
      hotspots.forEach((h, idx) => {
        const zd = zpDotsContainer.children[idx];
        if (!hasDot(h)) { zd.style.display = 'none'; return; }
        const dotX = (h.x / 100) * imgRect.width * ZOOM + bgX;
        const dotY = (h.y / 100) * imgRect.height * ZOOM + bgY;
        if (dotX < -12 || dotX > pw + 12 || dotY < -12 || dotY > ph + 12) {
          zd.style.display = 'none';
        } else {
          zd.style.display = 'flex';
          zd.style.left = dotX + 'px';
          zd.style.top = dotY + 'px';
        }
        zd.classList.toggle('zp-active', idx === hoveredIndex);
      });
    }

    function hideLens() { preview.classList.remove('active'); }

    // Listeners go on `wrap` (the container), NOT the image - the image has
    // pointer-events:none (so clicks reach the hotspot dots layered on top
    // of it), which means it can never itself receive mouse/touch events.
    // The wrap container sits underneath everything and correctly receives
    // bubbled events regardless of which child (image or a dot) the cursor
    // is actually over.
    wrap.addEventListener('mousemove', (e) => updateLens(e.clientX, e.clientY));
    wrap.addEventListener('mouseleave', hideLens);

    wrap.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      updateLens(t.clientX, t.clientY);
    }, { passive: true });
    wrap.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      updateLens(t.clientX, t.clientY);
    }, { passive: true });
    wrap.addEventListener('touchend', hideLens);

    // Auto-hide the hint after a few seconds even if never touched, so it
    // doesn't linger as clutter on a page a customer is just skimming.
    setTimeout(() => hint.classList.add('hidden'), 4000);
  }

  function showTooltip(e, h) {
    const tt = root.querySelector('.tooltip');
    const panel = root.querySelector('.diagram-panel');
    const pr = panel.getBoundingClientRect();
    const dot = e.target.getBoundingClientRect();

    const variants = normalizedVariants(h).map(withLive);
    const body = variants.map(v => {
      const serialLine = v.serialNote ? `<div class="tt-serial">${v.serialNote}</div>` : '';
      let statusLine;
      if (!catalogLoaded) {
        statusLine = '<div class="tt-status pending">Checking stock…</div>';
      } else if (v.isInStock) {
        statusLine = '<div class="tt-status in">In Stock' + (v.live.price != null ? ' — $' + v.live.price.toFixed(2) : '') + '</div>';
      } else {
        statusLine = '<div class="tt-status out">' + (v.live ? 'Out of Stock' : 'Not Sold Sep. / Obtain Locally') + '</div>';
      }
      const subLine = catalogLoaded ? subNoteHtml(v, true) : '';
      return `<div class="tt-variant">${serialLine}<div style="font-weight:700">${v.desc}</div><div class="tt-part">${v.partNo}</div>${subLine}${statusLine}</div>`;
    }).join('');

    tt.innerHTML = `<div class="tt-ref">REF. ${h.ref}</div>${body}`;

    let left = dot.left - pr.left + dot.width / 2;
    let top = dot.top - pr.top - 8 + panel.scrollTop;

    tt.style.left = left + 'px';
    tt.style.top = top + 'px';
    tt.style.transform = 'translate(-50%, -100%)';
    tt.classList.add('visible');
  }

  function hideTooltip() {
    root.querySelector('.tooltip').classList.remove('visible');
  }

  function selectPart(ref) {
    if (activeRef !== null) {
      root.querySelector('.hotspot[data-hs-ref="' + activeRef + '"]')?.classList.remove('active');
      root.querySelectorAll('.parts-row[data-ref="' + activeRef + '"]').forEach(r => r.classList.remove('active'));
    }
    activeRef = ref;
    root.querySelector('.hotspot[data-hs-ref="' + ref + '"]')?.classList.add('active');
    const rows = root.querySelectorAll('.parts-row[data-ref="' + ref + '"]');
    rows.forEach(r => r.classList.add('active'));

    // Collapse the magnifier first — it only shows on hover/touch, but if
    // it's still active right when a part is selected, it sits on top of
    // the sticky header and can cover the row that's about to scroll into
    // view underneath it.
    root.querySelector('.zoom-preview')?.classList.remove('active');

    if (rows[0]) rows[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Builds the ENTIRE parts table from `hotspots` — this is the single
  // source of truth. There is no separate hardcoded table markup anywhere,
  // so the table and the hotspot data can never drift out of sync with
  // each other.
  function renderTable() {
    const tbody = root.querySelector('.parts-tbody');
    tbody.innerHTML = '';

    hotspots.forEach(h => {
      const variants = normalizedVariants(h).map(withLive);
      variants.forEach((v, i) => {
        const tr = document.createElement('tr');
        tr.className = 'parts-row' + (i > 0 ? ' variant-row' : '') + (catalogLoaded && !v.isInStock ? ' row-out' : '');
        tr.dataset.ref = h.ref;
        tr.onclick = () => selectPart(h.ref);

        const refCell = i === 0 ? `<td class="ref-cell" rowspan="${variants.length}">${h.ref}</td>` : '';
        const serialCell = `<td class="serial-cell">${v.serialNote || ''}</td>`;
        const partnoCell = `<td class="partno-cell">${v.partNo}</td>`;
        const descCell = `<td class="desc-cell">${v.desc}${v.live && v.live.price != null ? ` <span class="price">$${v.live.price.toFixed(2)}</span>` : ''}${catalogLoaded ? subNoteHtml(v, false) : ''}</td>`;

        let btnCell;
        if (!catalogLoaded) {
          btnCell = `<td class="btn-cell"><span class="stock-btn pending">Checking…</span></td>`;
        } else if (v.isInStock && v.live.url) {
          btnCell = `<td class="btn-cell"><a href="${v.live.url}" class="add-btn" onclick="event.stopPropagation()">Add to Cart</a></td>`;
        } else {
          const label = v.live ? 'Out of Stock' : 'Not Sold Sep.';
          btnCell = `<td class="btn-cell"><span class="stock-btn">${label}</span></td>`;
        }

        tr.innerHTML = refCell + serialCell + partnoCell + descCell + btnCell;
        tbody.appendChild(tr);
      });
    });
  }

  function renderFootnotes() {
    const box = root.querySelector('.footnotes-box');
    const text = root.querySelector('.footnotes-text');
    if (!footnotesText || !footnotesText.trim()) {
      box.classList.add('empty');
      return;
    }
    text.textContent = footnotesText;
    box.classList.remove('empty');
  }

  // Lazy activation: building hundreds of hotspot dots and table rows for
  // every section immediately (times however many sections are on the
  // page) is real, avoidable work most of which isn't even visible yet.
  // Instead, each section activates itself only once it's about to
  // scroll into view — a generous rootMargin means it's ready well
  // before you actually reach it, so nothing feels delayed.
  let activated = false;
  function activate() {
    if (activated) return;
    activated = true;

    setupDiagramSizing();
    setupHotspotResize();
    initMagnifier();

    // Initial render happens immediately using only the static PDF-sourced
    // data (ref/x/y/partNo/desc), so the widget is usable the instant it
    // activates. Once the shared live Duda catalog resolves (or resolves
    // instantly from cache — see IngersollCatalog above), everything
    // re-renders in place with real stock status, price, and Add-to-Cart
    // links merged in.
    buildHotspots();
    renderTable();
    renderFootnotes();

    window.IngersollCatalog.load().then(() => {
      catalogLoaded = true;
      buildHotspots();
      renderTable();
    }).catch(err => {
      console.error('IngersollCatalog failed to load — stock status unavailable this session.', err);
    });
  }

  // NOTE: this used to be gated behind an IntersectionObserver so each
  // section only built its DOM once scrolled near, instead of all at once
  // on page load. That was confirmed NOT to work in Duda's actual runtime —
  // a fresh, minimal IntersectionObserver tested directly on a live page
  // never fired at all, even after several seconds, on a fully-visible
  // element. Rather than depend on an API that silently doesn't work here,
  // every section still activates unconditionally — but now via the shared
  // IngersollActivationQueue above, which spreads the (potentially 60+)
  // sections' DOM-building work across idle time instead of doing it all
  // synchronously in one blocking burst. This is pacing, not visibility —
  // it doesn't reintroduce the IntersectionObserver failure mode, since
  // nothing is ever skipped, just spread out.
  window.IngersollActivationQueue.enqueue(activate);
};

/* ---------------------------------------------------------------------- */
/* Fetch-based entry point — loads a section's hotspots/footnotes from an */
/* external JSON URL instead of requiring them inlined in the widget's    */
/* own <script> block. This is ADDITIVE and fully backward-compatible:    */
/* window.IngersollWidgetInit above is completely unchanged, so every     */
/* already-pasted widget (which calls it directly with a literal          */
/* hotspots array) keeps working forever, untouched, no migration needed. */
/*                                                                        */
/* WHY: per-widget inline data means fixing a typo'd description or a     */
/* mis-clicked hotspot coordinate requires re-pasting that whole widget   */
/* in Duda. With externalized data, the same kind of fix becomes editing  */
/* a JSON file on GitHub and pushing — identical to how diagram image     */
/* corrections already work, no Duda interaction at all.                 */
/*                                                                        */
/* USAGE (opt-in — NOT wired into the master template's default output   */
/* yet; adopting this in a given catalog's build pipeline is a separate,  */
/* deliberate step — see Ingersoll_Handoff_v2.md before switching a       */
/* catalog's generation script over to this):                            */
/*   window.IngersollWidgetInitFromData(root, {                          */
/*     dataUrl: "https://cdn.jsdelivr.net/gh/ingersollsteve90-ux/"        */
/*             + "ingersoll-catalog-diagrams@main/8-3200/"                */
/*             + "01_crankshaft_camshaft_flywheel.json",                  */
/*     sectionTitle: "Crankshaft, Camshaft & Flywheel"                    */
/*   });                                                                  */
/* Expected JSON shape at dataUrl: { "hotspots": [...], "footnotes": "" } */
/* — same shape already produced by the hotspot editor's Export.          */
/*                                                                        */
/* Cached in sessionStorage per URL, same 30-min-session pattern as the   */
/* live product catalog fetch, so a multi-section page doesn't re-fetch   */
/* JSON it already has. On fetch failure, shows a plain in-place error    */
/* message rather than a silently blank/broken widget.                   */
/* ---------------------------------------------------------------------- */
window.IngersollWidgetInitFromData = function (root, opts) {
  var dataUrl = opts && opts.dataUrl;
  var sectionTitle = opts && opts.sectionTitle;
  var CACHE_PREFIX = 'ingersollSectionData_v1:';

  if (!dataUrl) {
    console.error('Ingersoll widget: IngersollWidgetInitFromData called without a dataUrl.');
    return;
  }

  function renderWithData(data) {
    var hotspots = (data && data.hotspots) || [];
    var footnotesText = (data && data.footnotes) || '';
    window.IngersollWidgetInit(root, hotspots, footnotesText, sectionTitle);
  }

  function showError() {
    root.innerHTML = '<div style="padding:40px;text-align:center;color:#900;'
      + 'font-family:Georgia,serif">Unable to load this section\'s data. '
      + 'Please refresh the page, or contact us if this keeps happening.</div>';
  }

  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_PREFIX + dataUrl);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache(data) {
    try {
      sessionStorage.setItem(CACHE_PREFIX + dataUrl, JSON.stringify(data));
    } catch (e) {
      // storage full/unavailable — not fatal, just skip caching this time
    }
  }

  var cached = readCache();
  if (cached) {
    renderWithData(cached);
    return;
  }

  ingersollFetchWithFallback(dataUrl, window.IngersollEnv.fetchRetries, window.IngersollEnv.fetchRetryDelayMs)
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(function (data) {
      writeCache(data);
      renderWithData(data);
    })
    .catch(function (err) {
      console.error('Ingersoll widget (' + window.IngersollEnv.platform + '): failed to load section data from ' + dataUrl, err);
      showError();
    });
};
/* ---------------------------------------------------------------------- */
/* Manifest-driven catalog page builder. Builds an entire catalog page's  */
/* worth of sections from one manifest, instead of requiring each section */
/* to be individually pasted as its own Duda widget. Reuses                */
/* window.IngersollWidgetInit (and therefore window.IngersollCatalogNav,  */
/* the live-catalog fetch, the magnifier, the activation queue)            */
/* completely unchanged — this only replaces how the STATIC per-section    */
/* scaffold (header, section-bar, diagram-panel, parts-panel, footer)      */
/* gets onto the page. Everything downstream of calling                    */
/* "IngersollWidgetInit(root, hotspots, footnotesText, sectionTitle)"      */
/* is the exact same code path every already-pasted widget already uses.  */
/*                                                                        */
/* Proven against real extracted data from 8-3200 (all 37 sections parsed */
/* and validated; a 4-section subset rendered end-to-end in headless      */
/* Chromium with zero uncaught JS errors and correct hotspot/table/nav    */
/* output) before being merged in here. NOT YET wired up on any live or   */
/* draft Duda page — that's a separate, deliberate next step once a real  */
/* manifest is hosted and a single bootstrap widget replaces the existing */
/* per-section pasted widgets on a catalog's draft page, verified before  */
/* anything on that page changes.                                        */
/*                                                                        */
/* Manifest shape (one entry per section, in display order):             */
/*   { sectionTitle, breadcrumb, catalogLabel, modelNumbers, diagramUrl,  */
/*     hotspots: [...], footnotes: "" }                                  */
/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
/* Builds one section's full DOM scaffold (header, section-bar, nav-bar,  */
/* diagram-panel, parts-panel, footer) from a section data object.        */
/* Returns the built root element WITHOUT appending it anywhere and       */
/* WITHOUT calling IngersollWidgetInit on it — callers do both, so this   */
/* stays a pure "build the shape" function reusable by anything that      */
/* needs one section's markup: the full-manifest page builder below, and  */
/* the per-section "book mode" reader further down, which only ever has   */
/* ONE of these mounted in the DOM at a time instead of building every    */
/* section up front. Both reuse this exact same code -- there is no       */
/* separate/divergent scaffold-building logic for book mode.              */
/* ---------------------------------------------------------------------- */
/* ---------------------------------------------------------------------- */
/* ResizeObserver with a graceful fallback — added 2026-09-16. Both call   */
/* sites below used to do `new ResizeObserver(...)` directly, with no      */
/* guard: on a browser without it, that throws synchronously, which        */
/* aborts activate() partway through — meaning hotspots, the parts table,  */
/* and the live stock lookup never render for that section AT ALL, not     */
/* just "resize stops working." ResizeObserver has near-universal support  */
/* today, so this is unlikely to be behind any of the reliability issues   */
/* already fixed above — but it's a cheap guard against a real hard-       */
/* failure mode on whatever browser doesn't have it. Falls back to a       */
/* window resize listener, which only catches actual viewport resizes     */
/* (not e.g. a Duda-driven layout shift the panel itself causes) — a       */
/* real but much smaller gap than the section failing to render at all.   */
/* ---------------------------------------------------------------------- */
function ingersollObserveResize(el, callback) {
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(callback);
    ro.observe(el);
    return ro;
  }
  window.addEventListener('resize', callback);
  return { disconnect: function () { window.removeEventListener('resize', callback); } };
}

/* ---------------------------------------------------------------------- */
/* Diagram image loading with retry + fallback + a manual Retry control — */
/* added 2026-09-15. Plain <img> elements have no built-in retry of any   */
/* kind, so a single failed load (a jsDelivr blip, a dropped connection)  */
/* used to stay broken until the section was remounted (nav away/back) or */
/* the whole page refreshed — exactly the "broken diagram that fixes      */
/* itself a while later" pattern reported live. This gives images the     */
/* same resilience the JSON fetches above already have: a couple retries  */
/* against the same URL, then one attempt against raw.githubusercontent.  */
/* com if the URL is a jsDelivr "/gh/" URL, then — only if all of that     */
/* still fails — an inline error message with its own "Retry" button, so  */
/* recovering never requires a full page refresh.                        */
/* ---------------------------------------------------------------------- */
function ingersollMountDiagramImage(wrap, url) {
  var img = document.createElement('img');
  img.className = 'diagram-img';
  img.alt = 'Diagram';
  // Deliberately no loading="lazy" here (removed 2026-09-03) — see the
  // detailed note this used to carry inline, preserved below in
  // IngersollBuildSectionScaffold's own comments. decoding="async" is
  // unrelated (only affects whether decode blocks the main thread) and
  // is kept.
  img.decoding = 'async';

  var errorBox = document.createElement('div');
  errorBox.className = 'diagram-error';
  var errorMsg = document.createElement('div');
  errorMsg.textContent = 'Unable to load this diagram.';
  var retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'diagram-retry-btn';
  retryBtn.textContent = 'Retry';
  errorBox.appendChild(errorMsg);
  errorBox.appendChild(retryBtn);

  wrap.appendChild(img);
  wrap.appendChild(errorBox);

  var RETRIES = window.IngersollEnv.imageRetries;
  var DELAY_MS = window.IngersollEnv.imageRetryDelayMs;
  var attemptsLeft = RETRIES;
  var triedFallback = false;

  function showError() {
    img.style.display = 'none';
    errorBox.classList.add('active');
  }

  function tryLoad(src) {
    img.style.display = '';
    errorBox.classList.remove('active');
    img.src = src;
  }

  img.addEventListener('error', function onDiagramError() {
    if (attemptsLeft > 0) {
      attemptsLeft--;
      setTimeout(function () { tryLoad(url); }, DELAY_MS);
      return;
    }
    if (!triedFallback) {
      triedFallback = true;
      var fallbackUrl = ingersollJsDelivrToRawGithub(url);
      if (fallbackUrl) {
        setTimeout(function () { tryLoad(fallbackUrl); }, DELAY_MS);
        return;
      }
    }
    showError();
  });

  retryBtn.addEventListener('click', function () {
    attemptsLeft = RETRIES;
    triedFallback = false;
    tryLoad(url);
  });

  tryLoad(url);
  return img;
}

window.IngersollBuildSectionScaffold = function (section, logoUrl) {
  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  var root = el('div', 'ingersoll-catalog-widget');
  if (section.dotSizePct > 0) root.dataset.dotSizePct = String(section.dotSizePct);

  // --- header ---
  var header = el('header');
  var logo = el('img', 'logo-i');
  logo.src = logoUrl || '';
  logo.alt = 'Ingersoll';
  header.appendChild(logo);
  var h1 = el('h1');
  var strong = el('strong', null, 'Ingersoll Parts Catalog');
  h1.appendChild(strong);
  h1.appendChild(document.createTextNode(section.catalogLabel));
  header.appendChild(h1);
  header.appendChild(el('div', 'breadcrumb', section.breadcrumb));
  root.appendChild(header);

  // --- section bar ---
  var sectionBar = el('div', 'section-bar');
  sectionBar.appendChild(el('span', null, section.sectionTitle));
  sectionBar.appendChild(el('span', 'catalog-no', section.modelNumbers));
  root.appendChild(sectionBar);

  // --- nav bar. In full-manifest mode, IngersollCatalogNav wires this up
  // automatically via IngersollWidgetInit -> register(), same as every
  // pasted widget, since every section is genuinely present in the DOM
  // together and register() can discover real neighbors. In book mode,
  // only ONE section is ever in the DOM at a time, so register() only
  // ever sees a single entry and these buttons end up inert (harmless,
  // just not useful) -- book mode hides this bar via CSS and provides
  // its own persistent, index-driven nav instead. The markup stays
  // present either way so register()'s DOM queries never hit null. ---
  var navBar = el('div', 'section-nav-bar');
  var prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'section-nav-prev';
  var toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'section-nav-toggle';
  toggleBtn.innerHTML = '&#9776; Sections';
  var nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'section-nav-next';
  navBar.appendChild(prevBtn);
  navBar.appendChild(toggleBtn);
  navBar.appendChild(nextBtn);
  root.appendChild(navBar);

  // --- spread: diagram panel + parts panel ---
  var spread = el('div', 'spread');

  var diagramPanel = el('div', 'diagram-panel');
  var diagramWrap = el('div', 'diagram-wrap');
  // NOTE: deliberately no loading="lazy" (removed 2026-09-03). It was added
  // for the old per-widget-paste architecture, where up to 60+ sections'
  // images could all sit in the DOM on one page at once. Every live catalog
  // is now book mode, which only ever mounts ONE section (and therefore one
  // diagram image) at a time -- the problem lazy-loading solved no longer
  // exists in production, and native loading="lazy" is intersection-based,
  // which this project has already independently found does not reliably
  // fire in Duda's runtime (see the IntersectionObserver note elsewhere in
  // this file). Confirmed live: with loading="lazy", this image would
  // sometimes never actually fetch at all -- img.complete stayed false and
  // img.naturalWidth stayed 0 indefinitely even though the exact same URL
  // loaded fine via a plain fetch() -- which is what produced the "diagram
  // never loads, hotspots scattered over a blank panel" reports (B1278
  // sections, 8-3310 Alternator Assembly). Forcing eager-load fixed it
  // instantly every time it was tested.
  //
  // Loading itself now goes through ingersollMountDiagramImage() (above),
  // which retries on failure, falls back to raw.githubusercontent.com, and
  // shows an in-place "Retry" button rather than requiring a page refresh.
  var img = ingersollMountDiagramImage(diagramWrap, section.diagramUrl);
  diagramPanel.appendChild(diagramWrap);
  diagramPanel.appendChild(el('div', 'tooltip'));
  spread.appendChild(diagramPanel);

  var partsPanel = el('div', 'parts-panel');
  var partsHeader = el('div', 'parts-header');
  partsHeader.appendChild(el('h2', null, section.sectionTitle));
  partsHeader.appendChild(el('p', null, 'Click a part number or a callout on the diagram to highlight it'));
  var zoomPreview = el('div', 'zoom-preview');
  zoomPreview.appendChild(el('span', 'zp-label', 'Zoomed view'));
  zoomPreview.appendChild(el('div', 'zp-dots'));
  zoomPreview.appendChild(el('div', 'zp-cursor'));
  partsHeader.appendChild(zoomPreview);
  partsHeader.appendChild(el('div', 'mag-hint', 'Hover or touch the diagram to zoom in here'));
  partsPanel.appendChild(partsHeader);

  var table = document.createElement('table');
  var thead = document.createElement('thead');
  var headRow = document.createElement('tr');
  ['Ref', 'Serial', 'Part No.', 'Description', ''].forEach(function (label) {
    headRow.appendChild(el('th', null, label));
  });
  thead.appendChild(headRow);
  table.appendChild(thead);
  table.appendChild(el('tbody', 'parts-tbody'));
  partsPanel.appendChild(table);

  var footnotesBox = el('div', 'footnotes-box');
  footnotesBox.appendChild(el('h3', null, 'Notes'));
  footnotesBox.appendChild(el('div', 'fn-text footnotes-text'));
  partsPanel.appendChild(footnotesBox);

  spread.appendChild(partsPanel);
  root.appendChild(spread);

  // --- footer ---
  var footer = document.createElement('footer');
  footer.appendChild(el('span', null, 'Ingersoll Tractor Co.'));
  footer.appendChild(el('span', null, '\u2014'));
  footer.appendChild(el('span', null, 'caseingersollparts.com'));
  root.appendChild(footer);

  root.setAttribute('data-ingersoll-claimed', 'true');
  return root;
};

window.IngersollCatalogPageInit = function (container, manifest, opts) {
  opts = opts || {};
  var logoUrl = opts.logoUrl || '';

  manifest.forEach(function (section) {
    var root = window.IngersollBuildSectionScaffold(section, logoUrl);
    container.appendChild(root);

    // Same entry point every pasted widget already uses — the activation
    // queue, the magnifier, the live-catalog fetch, and section-nav
    // registration are all completely unchanged from here on.
    if (window.IngersollActivationQueue) {
      window.IngersollActivationQueue.enqueue(function () {
        window.IngersollWidgetInit(root, section.hotspots, section.footnotes, section.sectionTitle);
      });
    } else {
      window.IngersollWidgetInit(root, section.hotspots, section.footnotes, section.sectionTitle);
    }
  });
};

/* ---------------------------------------------------------------------- */
/* Fetch-based wrapper — loads the manifest from a URL instead of         */
/* requiring it inlined in the widget's own <script> block, same pattern  */
/* as IngersollWidgetInitFromData above. This is the piece that actually  */
/* makes "one tiny widget replaces 37 pasted ones" true — without it, a   */
/* Duda widget calling IngersollCatalogPageInit directly would still need */
/* the entire manifest pasted inline, recreating the exact widget-size    */
/* problem v5/v6 were built to solve in the first place.                 */
/*                                                                        */
/* USAGE (the entire contents of what a catalog's ONE bootstrap widget    */
/* needs, once this is actually wired up on a page):                     */
/*   IngersollCatalogPageInitFromData(                                   */
/*     document.getElementById('catalog-container'),                     */
/*     "https://cdn.jsdelivr.net/gh/ingersollsteve90-ux/"                 */
/*       + "ingersoll-catalog-diagrams@main/8-3200/manifest.json",        */
/*     { logoUrl: "https://irp.cdn-website.com/.../ingersoll_logo.png" }  */
/*   );                                                                   */
/* ---------------------------------------------------------------------- */
window.IngersollCatalogPageInitFromData = function (container, manifestUrl, opts) {
  var CACHE_PREFIX = 'ingersollCatalogManifest_v1:';

  function showError() {
    container.innerHTML = '<div style="padding:40px;text-align:center;color:#900;'
      + 'font-family:Georgia,serif">Unable to load this catalog\'s data. '
      + 'Please refresh the page, or contact us if this keeps happening.</div>';
  }

  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_PREFIX + manifestUrl);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache(data) {
    try {
      sessionStorage.setItem(CACHE_PREFIX + manifestUrl, JSON.stringify(data));
    } catch (e) {
      // storage full/unavailable — not fatal, just skip caching this time
    }
  }

  var cached = readCache();
  if (cached) {
    window.IngersollCatalogPageInit(container, cached, opts);
    return;
  }

  ingersollFetchWithFallback(manifestUrl, window.IngersollEnv.fetchRetries, window.IngersollEnv.fetchRetryDelayMs)
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(function (manifest) {
      writeCache(manifest);
      window.IngersollCatalogPageInit(container, manifest, opts);
    })
    .catch(function (err) {
      console.error('Ingersoll catalog page (' + window.IngersollEnv.platform + '): failed to load manifest from ' + manifestUrl, err);
      showError();
    });
};

/* ---------------------------------------------------------------------- */
/* "Book mode" — one section loaded and rendered at a time, instead of    */
/* all of them. Where IngersollCatalogPageInit(FromData) fetches ONE      */
/* manifest containing every section's full data and builds all of them   */
/* at once (fixes the "too many widgets pasted into Duda" problem),       */
/* this fixes a different problem: even one fetch + one page's worth of   */
/* DOM for a 60+ section catalog is real weight for a slow connection,    */
/* most of which goes completely unused if the visitor only needs one or  */
/* two sections. Book mode fetches a small INDEX first (titles only, not  */
/* hotspot data), renders just the first section, and fetches/builds      */
/* each subsequent section only when actually navigated to — "a few       */
/* dozen parts at a time," not the whole catalog every time.              */
/*                                                                        */
/* Reuses window.IngersollBuildSectionScaffold and window.IngersollWidgetInit */
/* completely unmodified for the actual per-section rendering — same      */
/* guarantee as everywhere else in this file, the proven rendering code   */
/* never changes, only how/when it gets invoked does. The one thing NOT   */
/* reused is window.IngersollCatalogNav's automatic per-section nav bar — */
/* that module works by discovering neighbor sections already present in */
/* the DOM, which book mode deliberately avoids (the whole point is only  */
/* ever having ONE section in the DOM). Each mounted section's own nav    */
/* bar is left fully intact in the DOM (so IngersollCatalogNav's internal */
/* register() calls never hit a missing element) but hidden via CSS —     */
/* book mode's own persistent, index-driven nav bar is what's actually    */
/* visible and functional.                                               */
/*                                                                        */
/* Expected file layout (index + one file per section, same repo/folder  */
/* pattern as diagram images and the full-manifest.json):                */
/*   {catalog}/book-index.json                                           */
/*     { "catalogLabel": "...", "modelNumbers": "...",                   */
/*       "sections": [ { "slug": "...", "sectionTitle": "..." }, ... ] }  */
/*   {catalog}/sections/{slug}.json                                      */
/*     { same shape as one entry in the full manifest.json }             */
/*                                                                        */
/* USAGE:                                                                */
/*   IngersollCatalogBookInit(document.getElementById('catalog-container'), { */
/*     indexUrl: "https://cdn.jsdelivr.net/gh/.../8-1422/book-index.json", */
/*     logoUrl: "https://irp.cdn-website.com/.../ingersoll_logo.png"     */
/*   });                                                                 */
/* ---------------------------------------------------------------------- */
window.IngersollCatalogBookInit = function (container, opts) {
  opts = opts || {};
  var indexUrl = opts.indexUrl;
  var logoUrl = opts.logoUrl || '';
  var sectionsBaseUrl = indexUrl.replace(/[^\/]*$/, '') + 'sections/';

  var INDEX_CACHE_PREFIX = 'ingersollBookIndex_v1:';
  var SECTION_CACHE_PREFIX = 'ingersollBookSection_v1:';
  // Remembers which section (by slug) was last successfully mounted for
  // THIS catalog (keyed by indexUrl, same scoping as the two prefixes
  // above), so that a forced reload — e.g. the pageshow/bfcache reload
  // that runs after Add to Cart + Back (see the auto-refresh-on-back-
  // button comment further up this file) — can restore the section the
  // visitor was actually looking at instead of always landing back on
  // section 0. Session-scoped on purpose: a stale "remembered" section
  // from days ago is more likely to be wrong than helpful, and this
  // reuses the exact storage mechanism (readCache/writeCache below)
  // section data is already cached with.
  var LAST_SECTION_PREFIX = 'ingersollBookLastSection_v1:';

  var indexData = null;
  var currentIdx = -1;
  var currentRoot = null;
  var loading = false;

  var dropdown, backdrop;
  var prevBtn, nextBtn, toggleBtn, navBar;
  var mountPoint;

  function readCache(key) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache(key, data) {
    try {
      sessionStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      // storage full/unavailable — not fatal, just skip caching this time
    }
  }

  // Retries + a same-file fallback host before surfacing an error, so a
  // transient CDN blip doesn't permanently fail this page view. Added
  // 2026-09-03 as a single retry on network-level failures only; upgraded
  // 2026-09-15 (see ingersollFetchWithRetry/ingersollFetchWithFallback near
  // the top of this file) after confirming live, via a browser console
  // capture, that jsDelivr can return a resolved-but-bad HTTP response
  // (e.g. a genuine 403) that the original version never retried at all —
  // only an actual dropped fetch() was retried before. That gap is exactly
  // what matched the reported "random failed to load" pattern.
  function fetchJson(url, cacheKey) {
    var cached = readCache(cacheKey);
    if (cached) return Promise.resolve(cached);
    return ingersollFetchWithFallback(url, window.IngersollEnv.fetchRetries, window.IngersollEnv.fetchRetryDelayMs)
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        writeCache(cacheKey, data);
        return data;
      });
  }

  function showFatalError(msg) {
    container.innerHTML = '<div style="padding:40px;text-align:center;color:#900;'
      + 'font-family:Georgia,serif">' + msg + '</div>';
  }

  // Clears mountPoint for a state transition (loading or error) WITHOUT
  // orphaning navBar. navBar lives inside mountPoint's subtree now (moved
  // into each section root so it sits under that section's heading —
  // see mountSection below), so a plain `mountPoint.innerHTML = ''` would
  // silently strand it outside the document the moment a load starts —
  // including on failure, where nothing would ever re-insert it,
  // permanently stranding the visitor with no way to navigate away from
  // a broken section. Detaching navBar first and re-appending it here
  // keeps it present (and functional — its click handlers were never
  // removed, just the element temporarily removed from the document)
  // through every transition, loading and error alike.
  function resetMountPointKeepingNav() {
    mountPoint.innerHTML = '';
    if (navBar) mountPoint.appendChild(navBar);
  }

  function showLoadingState() {
    if (!mountPoint) return;
    resetMountPointKeepingNav();
    var msg = document.createElement('div');
    msg.setAttribute('style', 'padding:60px 20px;text-align:center;color:#666;'
      + 'font-family:Georgia,serif;font-style:italic');
    msg.innerHTML = 'Loading section&hellip;';
    mountPoint.appendChild(msg);
  }

  function buildChrome() {
    var shell = document.createElement('div');
    shell.className = 'ingersoll-book-shell';

    navBar = document.createElement('div');
    // Deliberately NOT ".section-nav-bar"/".section-nav-toggle" etc. —
    // this bar gets physically moved into each freshly-built section root
    // below (so it visually sits directly under that section's own
    // heading, matching every other catalog page's layout) instead of
    // staying pinned above the header. Sharing the ".section-nav-toggle"
    // class would make IngersollCatalogNav.register() (called for every
    // section via IngersollWidgetInit) mistake it for that section's own
    // inert per-section nav bar and wire a second, redundant click
    // handler onto the very same button. Styled identically via shared
    // rules in ingersoll-widget.css (".section-nav-bar,.book-nav-bar{...}"
    // etc.), just under non-colliding class names.
    navBar.className = 'book-nav-bar';
    prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'book-nav-prev';
    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'book-nav-toggle';
    toggleBtn.innerHTML = '&#9776; Sections';
    nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'book-nav-next';
    navBar.appendChild(prevBtn);
    navBar.appendChild(toggleBtn);
    navBar.appendChild(nextBtn);
    // Not appended anywhere yet — mountSection() inserts it into the
    // right slot inside each newly-built section root, below.

    mountPoint = document.createElement('div');
    mountPoint.className = 'ingersoll-book-mount';
    shell.appendChild(mountPoint);

    container.appendChild(shell);

    prevBtn.addEventListener('click', function () { mountSection(currentIdx - 1); });
    nextBtn.addEventListener('click', function () { mountSection(currentIdx + 1); });
    toggleBtn.addEventListener('click', openDropdown);
  }

  // Same visual pattern as IngersollCatalogNav's dropdown (fixed-centered
  // modal with backdrop) for consistency, driven by the index instead of
  // DOM-discovered neighbors.
  function buildDropdown() {
    dropdown = document.createElement('div');
    dropdown.setAttribute('style',
      'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);'
      + 'z-index:99997;background:#fff;border-radius:8px;'
      + 'box-shadow:0 6px 24px rgba(0,0,0,.35);max-height:70vh;overflow-y:auto;'
      + 'display:none;min-width:300px;max-width:90vw;font-family:Georgia,serif;'
    );
    document.body.appendChild(dropdown);

    backdrop = document.createElement('div');
    backdrop.setAttribute('style', 'position:fixed;inset:0;z-index:99996;background:rgba(0,0,0,.35);display:none;');
    document.body.appendChild(backdrop);
    backdrop.addEventListener('click', closeDropdown);
  }

  function closeDropdown() {
    dropdown.style.display = 'none';
    backdrop.style.display = 'none';
  }

  function openDropdown() {
    if (!dropdown) buildDropdown();
    dropdown.innerHTML = '';
    indexData.sections.forEach(function (s, idx) {
      var item = document.createElement('div');
      item.textContent = s.sectionTitle;
      var active = idx === currentIdx;
      item.setAttribute('style',
        'padding:11px 18px;cursor:pointer;border-bottom:1px solid #eee;font-size:13px;color:#1A1A1A;'
        + (active ? 'background:#F5F3EE;font-weight:700;' : '')
      );
      item.addEventListener('mouseenter', function () { item.style.background = '#F5F3EE'; });
      item.addEventListener('mouseleave', function () { item.style.background = active ? '#F5F3EE' : ''; });
      item.addEventListener('click', function () {
        closeDropdown();
        mountSection(idx);
      });
      dropdown.appendChild(item);
    });
    dropdown.style.display = 'block';
    backdrop.style.display = 'block';
  }

  function updateNavState() {
    prevBtn.disabled = currentIdx <= 0;
    nextBtn.disabled = currentIdx >= indexData.sections.length - 1;
    prevBtn.textContent = currentIdx > 0 ? ('\u2190 ' + indexData.sections[currentIdx - 1].sectionTitle) : '';
    nextBtn.textContent = currentIdx < indexData.sections.length - 1
      ? (indexData.sections[currentIdx + 1].sectionTitle + ' \u2192') : '';
  }

  function mountSection(idx) {
    if (loading) return;
    if (idx < 0 || idx >= indexData.sections.length) return;
    loading = true;
    showLoadingState();

    var meta = indexData.sections[idx];
    // CRITICAL FIX (2026-09-03): the cache key used to be just
    // SECTION_CACHE_PREFIX + meta.slug, with no catalog identifier in it at
    // all -- and unlike every other cache in this file, no TTL either. Many
    // catalogs legitimately share a section slug (most have their own
    // "air_cleaner", "decals", etc.), so whichever catalog a visitor's
    // browser tab loaded that slug for FIRST won the cache entry for the
    // rest of the tab's session, and every other catalog's own section with
    // the same slug silently rendered under it -- a completely different
    // catalog's diagram, part numbers, and prices, with no error and
    // nothing visually broken. Confirmed live: after viewing 8-3310's
    // "Air Cleaner" section, 8-3042/8-3121/A1374 (which each have their own
    // "Air Cleaner" section too) all rendered 8-3310's data instead of their
    // own in that same tab, verified via the actual image request going to
    // 8-3310's diagram. Scoping the key by indexUrl (already unique per
    // catalog, already in scope here) fixes it — this matches the scoping
    // LAST_SECTION_PREFIX already uses just below, and the comment on that
    // constant further up already (incorrectly, until now) claimed this key
    // had the same scoping.
    fetchJson(sectionsBaseUrl + meta.slug + '.json', SECTION_CACHE_PREFIX + indexUrl + ':' + meta.slug)
      .then(function (sectionData) {
        var newRoot = window.IngersollBuildSectionScaffold(sectionData, logoUrl);
        // Kept fully intact (so register()'s internal queries never hit a
        // missing element) but hidden — book mode's own persistent nav
        // bar, moved into place just below, is what's actually visible
        // and functional.
        var innerNav = newRoot.querySelector('.section-nav-bar');
        if (innerNav) innerNav.style.display = 'none';

        mountPoint.innerHTML = '';
        mountPoint.appendChild(newRoot);

        // Move the one persistent, already-wired nav bar into this
        // section's own layout, directly under its heading — the same
        // slot the hidden inner nav bar above occupies (right after
        // .section-bar) — instead of leaving it pinned above the header.
        // A real DOM move, not a rebuild, so its click handlers and state
        // (including the open/closed dropdown) carry over untouched.
        var sectionBarEl = newRoot.querySelector('.section-bar');
        if (sectionBarEl && sectionBarEl.nextSibling) {
          newRoot.insertBefore(navBar, sectionBarEl.nextSibling);
        } else {
          newRoot.appendChild(navBar);
        }

        currentRoot = newRoot;
        currentIdx = idx;
        updateNavState();
        // Remember this section so a subsequent reload (Add to Cart +
        // Back, most commonly) restores it instead of defaulting to
        // section 0 — see resolveInitialIndex() below, called once at
        // init time.
        writeCache(LAST_SECTION_PREFIX + indexUrl, meta.slug);

        window.IngersollWidgetInit(newRoot, sectionData.hotspots, sectionData.footnotes, sectionData.sectionTitle);
        loading = false;
      })
      .catch(function (err) {
        console.error('Ingersoll book (' + window.IngersollEnv.platform + '): failed to load section "' + meta.slug + '"', err);
        loading = false;
        // currentIdx/currentRoot deliberately NOT updated here — they stay
        // at the last successfully-mounted section, so navBar (kept alive
        // by resetMountPointKeepingNav below, not stranded) still shows
        // correct, clickable prev/next neighbors and a working Sections
        // dropdown to recover to a different section.
        resetMountPointKeepingNav();
        var box = document.createElement('div');
        box.setAttribute('style', 'padding:40px;text-align:center;color:#900;font-family:Georgia,serif');
        var msg = document.createElement('div');
        msg.textContent = 'Unable to load this section.';
        box.appendChild(msg);
        // Manual retry — added 2026-09-15 alongside the fetchJson
        // retry/fallback upgrade above, so a section that still fails after
        // all of that doesn't require a full page refresh to recover. Calls
        // straight back into mountSection(idx) for this same section; idx
        // is the exact index passed into this call of mountSection, closed
        // over from the outer function, so it always retries the section
        // that actually just failed, not whatever section number the
        // navBar's prev/next buttons currently point at.
        var retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.textContent = 'Retry';
        retryBtn.setAttribute('style', 'margin-top:16px;background:var(--red);color:#fff;border:none;'
          + 'border-radius:4px;padding:8px 22px;font-size:12px;font-weight:700;letter-spacing:.04em;'
          + 'text-transform:uppercase;cursor:pointer;font-family:Georgia,serif');
        retryBtn.addEventListener('click', function () { mountSection(idx); });
        box.appendChild(retryBtn);
        mountPoint.appendChild(box);
      });
  }

  // Picks which section to mount on initial load: the section remembered
  // from this same browser session for this catalog, if one exists and
  // still appears in the current index — otherwise section 0, same as
  // before. Falling back to 0 covers a first-ever visit, a different
  // catalog than the one last viewed (indexUrl scoping already prevents
  // cross-catalog bleed, this is just the defensive belt-and-suspenders
  // case), and a remembered slug that no longer exists in the index
  // (e.g. sections were renamed/removed since the visitor's last look).
  function resolveInitialIndex(data) {
    var remembered = readCache(LAST_SECTION_PREFIX + indexUrl);
    if (remembered) {
      for (var i = 0; i < data.sections.length; i++) {
        if (data.sections[i].slug === remembered) return i;
      }
    }
    return 0;
  }

  fetchJson(indexUrl, INDEX_CACHE_PREFIX + indexUrl)
    .then(function (data) {
      if (!data.sections || !data.sections.length) throw new Error('Index has no sections');
      indexData = data;
      buildChrome();
      mountSection(resolveInitialIndex(data));
    })
    .catch(function (err) {
      console.error('Ingersoll book (' + window.IngersollEnv.platform + '): failed to load index from ' + indexUrl, err);
      showFatalError('Unable to load this catalog. Please refresh the page, or contact us if this keeps happening.');
    });
};

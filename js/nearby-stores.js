// Nearby furniture stores — Gulf + Europe. No paid APIs: just Google Maps
// search links built from a static store list (data/furniture-stores.json).
(function () {
  var DATA_URL = 'data/furniture-stores.json';
  var dataPromise = null;

  function loadStoreData() {
    if (!dataPromise) {
      dataPromise = fetch(DATA_URL)
        .then(function (res) { return res.json(); })
        .catch(function (err) {
          console.error('[nearby-stores] failed to load store data:', err);
          return {};
        });
    }
    return dataPromise;
  }

  var CURRENCY_TO_COUNTRY = {
    'ر.س': 'SA', 'د.إ': 'AE', 'د.ك': 'KW', 'ر.ق': 'QA', 'ر.ع': 'OM', 'د.ب': 'BH', '£': 'GB'
  };
  var LANG_TO_EU_COUNTRY = { de: 'DE', fr: 'FR', es: 'ES', it: 'IT' };

  // Lamsa doesn't collect a separate location field, so reuse the currency the
  // user already picked in the designer as a proxy for their country/region.
  function countryFromCurrency(currencySymbol, lang) {
    if (CURRENCY_TO_COUNTRY[currencySymbol]) return CURRENCY_TO_COUNTRY[currencySymbol];
    if (currencySymbol === '€') return LANG_TO_EU_COUNTRY[lang] || 'EU';
    return 'EU';
  }

  // Lamsa's pages have no currency selector, only the in-app language picker
  // (flag dropdown) — the device/browser locale a phone reports often doesn't
  // match the language the person actually chose in the app (e.g. an Arabic
  // speaker whose phone's OS region is set to a European country), which was
  // showing German/EU stores to Arabic-language users. So the device locale
  // is only the first guess; when it doesn't resolve to a known country, fall
  // back to the app's own selected language instead of a generic EU default.
  var LANG_FALLBACK_COUNTRY = { ar: 'SA', en: 'GB', de: 'DE', es: 'ES', fr: 'FR', it: 'IT' };

  function countryFromLocale(appLang) {
    var locale = navigator.language || navigator.userLanguage || 'en-US';
    var region = (locale.split('-')[1] || '').toUpperCase();
    var known = ['AE', 'SA', 'KW', 'QA', 'OM', 'BH', 'GB', 'DE', 'AT', 'FR', 'ES', 'IT'];
    if (known.indexOf(region) !== -1) return region;
    return LANG_FALLBACK_COUNTRY[appLang] || 'EU';
  }

  function mapsSearchUrl(storeName, place) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(storeName + ' ' + place);
  }

  // Renders the "Shop similar pieces" panel into containerId.
  // options: { countryCode, lang }
  // A `furnitureType` option is intentionally not used yet — once Claude
  // Vision furniture detection is wired back up, this is where it would
  // narrow/reorder the store list instead of always showing the general
  // per-country list.
  function render(containerId, options) {
    options = options || {};
    var container = document.getElementById(containerId);
    if (!container) return;

    loadStoreData().then(function (data) {
      var countryCode = options.countryCode || 'EU';
      var entry = data[countryCode] || data.EU;
      if (!entry || !entry.stores || entry.stores.length === 0) {
        container.innerHTML = '';
        return;
      }

      var isAr = options.lang === 'ar';
      var sofaIcon = window.icon ? window.icon('sofa') : '';
      var pinIcon = window.icon ? window.icon('pin') : '';
      var title = sofaIcon + ' ' + (isAr ? 'تسوق قطع مشابهة' : 'Shop similar pieces');
      var sub = isAr ? 'محلات أثاث في ' + (entry.nameAr || entry.name) : 'Furniture stores in ' + entry.name;
      var btnLabel = isAr ? 'عرض على الخريطة' : 'View on map';

      var itemsHtml = entry.stores.map(function (storeName) {
        var url = mapsSearchUrl(storeName, entry.name);
        return '<div class="nearby-store-item">' +
          '<span class="nearby-store-name">' + storeName + '</span>' +
          '<a class="nearby-store-btn" href="' + url + '" target="_blank" rel="noopener noreferrer">' + pinIcon + ' ' + btnLabel + '</a>' +
          '</div>';
      }).join('');

      container.innerHTML =
        '<div class="nearby-stores">' +
          '<div class="nearby-stores-title">' + title + '</div>' +
          '<div class="nearby-stores-sub">' + sub + '</div>' +
          '<div class="nearby-stores-list">' + itemsHtml + '</div>' +
        '</div>';
    });
  }

  // Fires a best-effort click-tracking beacon — never blocks or delays the
  // outgoing navigation (the link's own href/target handle that natively).
  function trackClick(productId) {
    try {
      fetch('/api/generate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'track_click', productId: productId })
      }).catch(function () {});
    } catch (e) {}
  }

  function productCardHtml(isAr, product) {
    var name = isAr ? (product.name_ar || product.name_en) : (product.name_en || product.name_ar);
    var priceLine = (product.price != null ? product.price + ' ' + (product.currency || '') : '') +
      (product.store ? ' · ' + product.store : '');
    var btnLabel = isAr ? 'عرض المنتج' : 'View product';
    var url = product.affiliate_url || product.product_url;
    return '<div class="shop-suggest-card">' +
      (product.image_url ? '<img class="shop-suggest-card-img" src="' + product.image_url + '" alt="" loading="lazy">' : '') +
      '<div class="shop-suggest-card-body">' +
        '<div class="shop-suggest-card-name">' + name + '</div>' +
        '<div class="shop-suggest-card-price">' + priceLine + '</div>' +
      '</div>' +
      '<a class="nearby-store-btn shop-suggest-card-btn" href="' + url + '" target="_blank" rel="noopener noreferrer" data-product-id="' + product.id + '">' + btnLabel + '</a>' +
      '</div>';
  }

  // Renders a collapsed "Shop similar pieces" toggle above the generic
  // Nearby Stores panel. The actual vision + catalog-matching call
  // (api/generate.js's shop_suggestions action) only fires the first time
  // the user expands this panel for a given result — never automatically
  // after generation — so a design nobody looks twice at costs nothing
  // beyond the one cached-forever lookup per image once someone does.
  // options: { imageUrl, countryCode, lang }
  function renderShopSuggestions(containerId, options) {
    options = options || {};
    var container = document.getElementById(containerId);
    if (!container || !options.imageUrl) return;

    var isAr = options.lang === 'ar';
    var toggleIcon = window.icon ? window.icon('sofa') : '';
    var toggleLabel = isAr ? 'اقترح لي منتجات مشابهة' : 'Suggest similar products';
    var loadingLabel = isAr ? 'جاري البحث عن منتجات مشابهة…' : 'Looking for similar products…';
    var emptyLabel = isAr ? 'لا توجد اقتراحات متاحة حالياً لهذا التصميم' : 'No suggestions available for this design yet';

    container.innerHTML =
      '<div class="shop-suggest">' +
        '<button type="button" class="shop-suggest-toggle">' + toggleIcon + ' <span>' + toggleLabel + '</span></button>' +
        '<div class="shop-suggest-body" style="display:none"></div>' +
      '</div>';

    var toggleBtn = container.querySelector('.shop-suggest-toggle');
    var body = container.querySelector('.shop-suggest-body');
    var fetched = false;

    toggleBtn.addEventListener('click', function () {
      var isOpen = body.style.display !== 'none';
      if (isOpen) {
        body.style.display = 'none';
        return;
      }
      body.style.display = 'block';
      if (fetched) return;
      fetched = true;

      body.innerHTML = '<div class="shop-suggest-loading">' + loadingLabel + '</div>';

      fetch('/api/generate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'shop_suggestions', image_url: options.imageUrl, country: options.countryCode || 'EU' })
      })
        .then(function (res) { return res.json(); })
        .then(function (data) {
          var items = (data && data.items) || [];
          if (!items.length) {
            body.innerHTML = '<div class="shop-suggest-empty">' + emptyLabel + '</div>';
            return;
          }
          var groupsHtml = items.map(function (group) {
            var cardsHtml = (group.products || []).map(function (p) { return productCardHtml(isAr, p); }).join('');
            return '<div class="shop-suggest-group">' +
              '<div class="shop-suggest-group-list">' + cardsHtml + '</div>' +
              '</div>';
          }).join('');
          body.innerHTML = groupsHtml;
          body.querySelectorAll('.shop-suggest-card-btn').forEach(function (btn) {
            btn.addEventListener('click', function () { trackClick(btn.getAttribute('data-product-id')); });
          });
        })
        .catch(function (err) {
          console.error('[nearby-stores] shop_suggestions failed:', err);
          body.innerHTML = '<div class="shop-suggest-empty">' + emptyLabel + '</div>';
        });
    });
  }

  window.NearbyStores = {
    render: render,
    renderShopSuggestions: renderShopSuggestions,
    countryFromCurrency: countryFromCurrency,
    countryFromLocale: countryFromLocale
  };
})();

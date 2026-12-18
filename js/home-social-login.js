// Guest sign-in card on the home screen (lamsa-bilingual.html): one-tap
// "Continue with Google / Apple" without first going to lamsa-auth.html.
// Same backend call as the login page (/api/auth-login, action 'oauth'),
// and the same platform rules: Google's GIS SDK refuses to run inside the
// Capacitor iOS WebView, so Google is hidden there and Apple goes through
// the native plugin (window.LamsaAppleSignIn) instead of the web SDK.
// Anything not ready yet falls back to the full login page, so a tap is
// never a dead end.
(function () {
  var googleReady = false;
  var appleReady = false;
  var sdksRequested = false;

  function isAr() {
    return (document.documentElement.getAttribute('lang') || '') === 'ar';
  }

  function showError(msg) {
    var el = document.getElementById('homeAuthError');
    if (!el) return;
    el.textContent = msg || (isAr() ? 'تعذّر تسجيل الدخول، حاول مرة أخرى' : 'Sign-in failed, please try again');
    el.style.display = 'block';
  }

  function loadScript(src) {
    var s = document.createElement('script');
    s.src = src;
    s.async = true;
    document.head.appendChild(s);
  }

  function whenReady(test, fn) {
    if (test()) { fn(); return; }
    setTimeout(function () { whenReady(test, fn); }, 150);
  }

  function completeOAuth(provider, idToken, fullName) {
    fetch('/api/auth-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action: 'oauth', provider: provider, idToken: idToken, fullName: fullName || null })
    })
      .then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
      .then(function (result) {
        if (!result.ok) { showError(result.data && result.data.error); return; }
        try {
          localStorage.setItem('lamsa_user', JSON.stringify({ username: result.data.username, email: result.data.email, loggedIn: true }));
        } catch (e) {}
        // Reload so the page runs its normal logged-in path (credits badge,
        // nav buttons, first-run paywall) instead of duplicating it here.
        window.location.reload();
      })
      .catch(function (err) {
        console.error('[home-signin] request failed:', err);
        showError(isAr() ? 'خطأ في الاتصال، حاول مرة أخرى' : 'Connection error, please try again');
      });
  }

  function initSdks() {
    if (sdksRequested) return;
    sdksRequested = true;
    if (window.isCapacitorApp) return; // native Apple only; Google hidden

    fetch('/api/me?view=config', { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(function (cfg) {
        if (!cfg) return;
        if (cfg.googleClientId) {
          loadScript('https://accounts.google.com/gsi/client');
          whenReady(function () { return window.google && google.accounts && google.accounts.id; }, function () {
            google.accounts.id.initialize({
              client_id: cfg.googleClientId,
              callback: function (response) { completeOAuth('google', response.credential); }
            });
            google.accounts.id.renderButton(document.getElementById('homeGsiContainer'), { type: 'standard' });
            googleReady = true;
          });
        }
        if (cfg.appleClientId) {
          loadScript('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js');
          whenReady(function () { return window.AppleID && AppleID.auth; }, function () {
            AppleID.auth.init({
              clientId: cfg.appleClientId,
              scope: 'name email',
              // Must match the redirect URI registered for the Services ID —
              // the same one lamsa-auth.html uses. With usePopup the page
              // never actually navigates there.
              redirectURI: window.location.origin + '/lamsa-auth.html',
              usePopup: true
            });
            appleReady = true;
          });
        }
      })
      .catch(function (err) { console.error('[home-signin] config fetch failed:', err); });
  }

  window.homeSignInWithGoogle = function () {
    var realBtn = googleReady && document.querySelector('#homeGsiContainer div[role="button"]');
    if (realBtn) { realBtn.click(); return; }
    window.location.href = 'lamsa-auth.html';
  };

  window.homeSignInWithApple = function () {
    if (window.isCapacitorApp) {
      if (!window.LamsaAppleSignIn) { window.location.href = 'lamsa-auth.html'; return; }
      window.LamsaAppleSignIn.signIn().then(function (result) {
        if (result.cancelled) return;
        if (!result.ok) { showError(result.error); return; }
        completeOAuth('apple', result.idToken, result.fullName);
      }).catch(function (err) {
        console.error('[home-signin] native Apple sign-in failed:', err);
        showError();
      });
      return;
    }
    if (!appleReady) { window.location.href = 'lamsa-auth.html'; return; }
    AppleID.auth.signIn().then(function (response) {
      var idToken = response && response.authorization && response.authorization.id_token;
      if (!idToken) { showError(); return; }
      // Apple sends the name only on the very first authorization.
      var fullName = null;
      if (response.user && response.user.name) {
        fullName = [response.user.name.firstName, response.user.name.lastName].filter(Boolean).join(' ') || null;
      }
      completeOAuth('apple', idToken, fullName);
    }).catch(function (err) {
      // Closing the popup is not an error worth showing.
      if (err && err.error === 'popup_closed_by_user') return;
      console.error('[home-signin] Apple sign-in failed:', err);
      showError();
    });
  };

  // Called by the page once checkAuth() has resolved to "guest".
  window.showHomeSignInCard = function () {
    var card = document.getElementById('homeAuthCard');
    if (!card) return;
    card.style.display = '';
    if (window.isCapacitorApp) {
      var g = document.getElementById('homeGoogleBtn');
      if (g) g.style.display = 'none';
    }
    initSdks();
  };
})();

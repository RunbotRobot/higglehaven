      // #1603: owner reported the post-email-verification confirmation
      // modal rendering tiny/unreadable, suspected Gmail-link-specific.
      // Most likely cause: #1504/#1509 (merged 3 days earlier) deliberately
      // stopped locking the whole document to initial-scale=1.0 (it used to
      // carry user-scalable=no/maximum-scale=1.0 site-wide, which blocked
      // pinch-zoom on every text-heavy modal for a legitimate a11y reason —
      // see that issue). Several mobile in-app browsers, including
      // WKWebView-based link viewers like Gmail's on iOS, carry a tab's
      // existing pinch-zoom level into a fresh same-origin navigation
      // instead of resetting to the new page's own initial-scale — so a
      // page reached via an emailed link can land already zoomed out if
      // that browser tab had been pinch-zoomed at some earlier point.
      // Rewriting the viewport meta's content on load (even back to the
      // same value) forces the browser to recompute the effective scale
      // from initial-scale=1.0 instead of whatever it inherited, without
      // re-disabling pinch-zoom for the rest of the session.
      (function () {
        var viewport = document.querySelector('meta[name="viewport"]');
        if (!viewport) return;
        var original = viewport.getAttribute('content');
        viewport.setAttribute('content', original + ', maximum-scale=1');
        requestAnimationFrame(function () {
          viewport.setAttribute('content', original);
        });
      })();

      // #6055: a page opened in the minute after a deploy can be the previous build's page, naming build files
      // (/assets/index-<hash>.js, its stylesheet) that the new deploy no longer holds. They answer 404, nothing of the
      // app runs, and the opening screen stood still on "Opening" with no sentence and no way on. So when a build file
      // fails to load while the page is opening, the page says so and asks for itself again after a few seconds (the
      // next document names the new files), at most twice; if that has not helped it says one plain sentence with Try
      // again. It lives in this file because this is the one script that runs before the build's files are asked for,
      // and is not one of them; a file of its own would cost every open one more request. The notice styles itself
      // (the stylesheet is a build file too, and may be the thing that failed). After the page has loaded it does
      // nothing: a part asked for later in an open tab is never answered with a reload nobody chose.
      (function () {
        var KEY = 'higglehaven.bootReload';
        var WINDOW_MS = 120000;
        var DELAYS_MS = [4000, 12000];
        var acted = false;
        function isBuildFile(el) {
          if (!el || !el.tagName) return false;
          var tag = String(el.tagName).toUpperCase();
          var url = tag === 'SCRIPT' ? el.src : tag === 'LINK' ? el.href : '';
          if (!url) return false;
          try {
            var parsed = new URL(url, location.href);
            return parsed.origin === location.origin && parsed.pathname.indexOf('/assets/') === 0;
          } catch (e) { return false; }
        }
        // How many times this tab has already reloaded itself for this, lately; null when the tab cannot remember
        // (storage refused), in which case it never reloads by itself: a count it cannot keep is a loop.
        function reloadsSoFar() {
          try {
            var record = JSON.parse(sessionStorage.getItem(KEY) || 'null');
            return record && Date.now() - Number(record.at) <= WINDOW_MS ? Number(record.count) || 0 : 0;
          } catch (e) { return null; }
        }
        function remember(count) {
          try { sessionStorage.setItem(KEY, JSON.stringify({ count: count, at: Date.now() })); return true; } catch (e) { return false; }
        }
        function show(sentence, offerRetry) {
          if (!document.body) { document.addEventListener('DOMContentLoaded', function () { show(sentence, offerRetry); }); return; }
          var notice = document.createElement('div');
          notice.id = 'boot-notice';
          notice.setAttribute('role', 'alert');
          var s = notice.style;
          s.position = 'fixed'; s.left = '0'; s.top = '0'; s.right = '0'; s.bottom = '0'; s.zIndex = '1000';
          s.display = 'flex'; s.flexDirection = 'column'; s.alignItems = 'center'; s.justifyContent = 'center';
          s.gap = '16px'; s.padding = '24px'; s.boxSizing = 'border-box'; s.textAlign = 'center';
          s.background = '#eef4e0'; s.color = 'rgb(22, 36, 10)'; s.font = '1rem/1.5 sans-serif';
          var text = document.createElement('p');
          text.id = 'boot-notice-text';
          text.textContent = sentence;
          text.style.margin = '0'; text.style.maxWidth = '22em';
          notice.appendChild(text);
          if (offerRetry) {
            var retry = document.createElement('button');
            retry.id = 'boot-notice-retry';
            retry.type = 'button';
            retry.textContent = 'Try again';
            var b = retry.style;
            b.padding = '10px 20px'; b.border = '0'; b.borderRadius = '999px'; b.background = '#6ca42e';
            b.color = 'rgb(22, 36, 10)'; b.font = '600 1rem/1.2 sans-serif';
            retry.addEventListener('click', function () {
              try { sessionStorage.removeItem(KEY); } catch (e) { /* the reload still happens */ }
              location.reload();
            });
            notice.appendChild(retry);
          }
          document.body.appendChild(notice);
        }
        window.addEventListener('error', function (event) {
          if (acted || document.readyState === 'complete' || !isBuildFile(event.target)) return;
          acted = true;
          var count = reloadsSoFar();
          if (count !== null && count < DELAYS_MS.length && remember(count + 1)) {
            show('higglehaven was updated a moment ago. Getting the new version.', false);
            setTimeout(function () { location.reload(); }, DELAYS_MS[count]);
            return;
          }
          show('higglehaven was updated a moment ago, and this page could not get the new version. Try again in a minute.', true);
        }, true);
      })();

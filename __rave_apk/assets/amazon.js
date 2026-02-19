(function () {
  document.addEventListener('click', function (event) {
    try {
      // Match VideoServer patterns:
      var patterns = [
        /primevideo\.com\/watch\?gti=([^&]+)/i,
        /amazon[^/]*\/watch\?(?:asin|gti)=([^&]+)/i
      ];

      // Cross-browser path (Shadow DOM aware if available)
      var path;
      if (event.composedPath) { // Chrome ~53+
        path = event.composedPath();
      } else {
        path = [];
        var el = event.target;
        while (el) { path.push(el); el = el.parentElement; }
      }

      // Find an <a> whose href matches either pattern
      var anchorTag = null;
      for (var i = 0; i < path.length; i++) {
        var node = path[i];
        if (node && node.tagName && node.tagName.toUpperCase() === 'A') {
          var hrefAttr = node.getAttribute('href') || '';
          for (var j = 0; j < patterns.length; j++) {
            if (patterns[j].test(hrefAttr)) { anchorTag = node; break; }
          }
          if (anchorTag) break;
        }
      }
      if (!anchorTag) return;

      var href = anchorTag.href; // absolute URL
      var id = null;
      for (var k = 0; k < patterns.length; k++) {
        var m = href.match(patterns[k]);
        if (m) { id = m[1]; break; }
      }
      if (!id) { if (console && console.warn) console.warn('No valid ID in URL:', href); return; }

      // Don’t navigate; hand off to native
      if (event.preventDefault) event.preventDefault();
      if (window.JSInterface && window.JSInterface.onPlayClicked) {
        window.JSInterface.onPlayClicked(href);
      }
    } catch (_) { /* swallow to avoid breaking page handlers */ }
  }, true); // capture phase grabs it before site handlers
})();

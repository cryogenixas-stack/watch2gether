(function() {
  var currentUrl = location.href;
  if (window.crunchyrollHistoryHooked) return;
  window.crunchyrollHistoryHooked = true;

  // Monkey‑patch pushState and replaceState
  function notify() {
    if (currentUrl === location.href) return; // No change
    currentUrl = location.href;
    window.JSInterface.pageChanged(location.href);
  }

  const origPush = history.pushState;
  history.pushState = function(state, title, url) {
    const result = origPush.apply(this, arguments);
    notify();
    return result;
  };

  const origReplace = history.replaceState;
  history.replaceState = function(state, title, url) {
    const result = origReplace.apply(this, arguments);
    notify();
    return result;
  };

  // Also catch back/forward
  window.addEventListener('popstate', notify);
})();
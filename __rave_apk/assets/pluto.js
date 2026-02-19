(function () {
  console.log("pluto.js loaded");

  var currentUrl = window.location.href;
  setInterval(function() {
      if (currentUrl != window.location.href) {
          currentUrl = window.location.href;
          window.JSInterface.pageChanged(window.location.href);
      }
  }, 100);

  function observeSplashContainerRemoval() {
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        mutation.removedNodes.forEach(function (removedNode) {
          if (
            removedNode.nodeType === 1 &&
            removedNode.matches('div[class^="splashContainer"]')
          ) {
            console.log("splashContainer removed");
            window.JSInterface.splashFinished();
            observer.disconnect();
          }
        });
      });
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }
  observeSplashContainerRemoval();
})();

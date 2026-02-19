(function() {
    var currentUrl = window.location.href;
    var lastCookies = document.cookie;
    setInterval(function() {
        if (currentUrl != window.location.href) {
            console.log("RAVE: Page changed")
            currentUrl = window.location.href;
            window.JSInterface.pageChanged(window.location.href);
        }
        if (lastCookies != document.cookie) {
            console.log("RAVE: Cookies changed")
            lastCookies = document.cookie;
            window.JSInterface.onCookiesChanged();
        }
    }, 100);
})();
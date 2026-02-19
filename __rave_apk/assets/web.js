(function() {
    var currentUrl = window.location.href;
    setInterval(function() {
        if (currentUrl != window.location.href) {
            console.log("RAVE: Page changed")
            currentUrl = window.location.href;
            window.JSInterface.pageChanged(window.location.href);
        }
    }, 100);
})();
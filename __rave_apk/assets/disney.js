(function() {
    console.log("disney.js loaded");
    var currentUrl = window.location.href;
    setInterval(function() {
        if (currentUrl != window.location.href) {
            currentUrl = window.location.href;
            window.JSInterface.pageChanged(window.location.href);
            var pinInput = document.getElementsByClassName("form-input-digit__input");
            if (pinInput) {
                for (var i = 0; i < pinInput.length; i++) {
                    if (pinInput[i]) {
                        if (i == 0) {
                            pinInput[i].blur();
                        }
                        pinInput[i].removeAttribute("readonly");
                    }
                }
            }
        }
    }, 100);
})();
(function() {
	console.log("googlePhotos.js loaded");

    function addStyle(styleString) {
        const style = document.createElement('style');
        style.textContent = styleString;
        document.head.append(style);
    }

    addStyle(`
        html, div:not([data-initial-search-value]):not([role="listbox"]):not([role="navigation"]), c-wiz {
        	color: white !important;
        	background-color: transparent !important;
        }

        svg {
        	fill: white !important;
        }

        a svg {
        	fill: black !important;
        }

        body {
        	background-color: transparent !important;
        }

        div[data-initial-search-value][data-initial-search-value][data-initial-search-value] {
        	background-color: rgba(255, 255, 255, 0.9) !important;
        	border: 0px !important;
        	-webkit-backdrop-filter: blur(10px) !important;
        }

        div[data-initial-search-value][data-initial-search-value][data-initial-search-value] input {
        	background-color: transparent !important;
        }

        div[data-initial-search-value] svg {
        	fill: gray !important;
        }

        div[role="menu"][role="menu"][role="menu"] {
        	background-color: rgba(255, 255, 255, 0.9) !important;
        	-webkit-backdrop-filter: blur(10px) !important;
        }

        div[role="menu"][role="menu"][role="menu"] div {
           	padding: 0px !important;
           	color: black !important;
        }

        div[role="navigation"][role="navigation"][role="navigation"] {
        	background-color: rgba(255, 255, 255, 0.9) !important;
        	-webkit-backdrop-filter: blur(10px) !important;
        }

        div[role="navigation"][role="navigation"][role="navigation"] div {
        	color: black !important;
        }

        div[role="listbox"][role="listbox"][role="listbox"][role="listbox"] {
        	background-color: rgba(255, 255, 255, 0.9) !important;
        	padding: 0px !important;
        	-webkit-backdrop-filter: blur(10px) !important;
        }

        div[role="listbox"][role="listbox"][role="listbox"][role="listbox"] div {
        	padding: 0px !important;
        	color: black !important;
        }

        div[role="listbox"][role="listbox"][role="listbox"][role="listbox"] span {
        	color: rgba(64, 64, 64, 1) !important; !important;
        }


        input {
        	background-color: rgba(255, 255, 255, 0.9) !important;
        	-webkit-backdrop-filter: blur(10px) !important;
        }

        h1, h2, h3, h4 {
        	color: white !important;
        }
    `);

	 var currentUrl = window.location.href;
     setInterval(function() {
         if (currentUrl != window.location.href) {
             console.log("RAVE: Page changed")
             currentUrl = window.location.href;
             window.JSInterface.pageChanged(window.location.href);
         }
     }, 100);

})();
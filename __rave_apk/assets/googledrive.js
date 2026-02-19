(function() {
  // ——— Helpers ———

  // Extract your userId from the __initData blob
  function getUserId() {
    const firstLevel = __initData[0];
    const secondLevelKey = Object.keys(firstLevel)[0];
    const secondLevel = firstLevel[secondLevelKey][27];
    const thirdLevelKey = Object.keys(secondLevel)[0];
    return secondLevel[thirdLevelKey][17];
  }

  // Extract your API key from the __initData blob
  function getAPIKey() {
    const firstLevel = __initData[0];
    const secondLevelKey = Object.keys(firstLevel)[0];
    const secondLevel = firstLevel[secondLevelKey][9];
    const thirdLevelKey = Object.keys(secondLevel)[0];
    const thirdLevel = secondLevel[thirdLevelKey][32];
    const fourthLevelKey = Object.keys(thirdLevel)[0];
    return thirdLevel[fourthLevelKey][36];
  }

  // Trim off the type prefix from link titles
  function replaceItemText(el) {
    if (el.role !== "link" || !el.ariaLabel) return false;
    const labelReg = /(?<type>[^\s]+)\s(?<title>.+)/;
    const match = el.ariaLabel.match(labelReg);
    const title = match?.groups?.title;
    const hasTextChild = el.childNodes[0] instanceof Text;
    if (!hasTextChild || !title || title === el.textContent) return false;
    el.textContent = title;
    return true;
  }

  // ——— 1) Fix existing links on the page ———
  document
    .querySelectorAll('[role="link"][aria-label]')
    .forEach(replaceItemText);

  // ——— 2) Observe for new links and fix them too ———
  const mainPage = document.getElementById('drive_mobile_main_page');
  if (mainPage) {
    const observer = new MutationObserver((mutations) => {
      for (const { addedNodes } of mutations) {
        for (const node of addedNodes) {
          if (node.role === "link" && node.ariaLabel) {
            replaceItemText(node);
          } else if (
            node.parentElement?.role === "link" &&
            node.parentElement.ariaLabel
          ) {
            replaceItemText(node.parentElement);
          }
        }
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true
    });
  }

  // ——— 3) Keep track of resourceKeys from items:list ———
  const fileIdToResourcekey = new Map();

  // ——— 4) Intercept window.fetch ———
  const originalFetch = window.fetch;
  window.fetch = async function(resource, init) {
    const url = (resource && resource.url) || resource;
    try {
      const response = await originalFetch.apply(this, arguments);

      // — Log every response —
      const status = response.status;
      const headers = JSON.stringify(Object.fromEntries(response.headers.entries()));

      // — If this is an items:list call, populate our map —
      if (url.includes("items:list")) {
        response.clone().json().then(json => {
          try {
            const items = json[0];
            if (Array.isArray(items)) {
              for (const item of items) {
                const id = item[0];
                const resourcekey = item[139];
                if (id && resourcekey) {
                  fileIdToResourcekey.set(id, resourcekey);
                }
              }
            }
          } catch (e) {
            console.error("GoogleDriveSelection fetch JSON parse error", e);
          }
        }).catch(e => {
          console.error("GoogleDriveSelection fetch JSON read error", e);
        });
      }

      return response;
    } catch (error) {
      throw error;
    }
  };

  // ——— 5) Intercept XMLHttpRequest ———
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url, async, user, password) {
    this._method = method;
    this._url = url;
    return originalXHROpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    const xhr = this;

    // — If items:list, rewrite its request body to include video+folder filters —
    if (xhr._url?.includes("items:list") && body) {
      try {
        const parsed = JSON.parse(body);
        const listParams = parsed[0];

        let searchFilters = listParams[19] ?? "";
        if (!searchFilters.includes(" type:video"))  searchFilters += " type:video";
        if (!searchFilters.includes(" type:folder")) searchFilters += " type:folder";

        // Ensure params[2] exists
        listParams[2] = listParams[2] ?? [["", 0]];

        // The full typeFilter array:
        const typeFilter = [
          ["application/x-shockwave-flash",0],
          ["application/vnd.google-gsuite.encrypted; content=\"application/x-shockwave-flash\"",0],
          ["video/3gpp",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/3gpp\"",0],
          ["video/avi",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/avi\"",0],
          ["video/dv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/dv\"",0],
          ["video/flv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/flv\"",0],
          ["video/mkv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mkv\"",0],
          ["video/mp2p",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mp2p\"",0],
          ["video/mp2t",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mp2t\"",0],
          ["video/mp4",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mp4\"",0],
          ["video/mpeg",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mpeg\"",0],
          ["video/mpv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/mpv\"",0],
          ["video/ogg",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/ogg\"",0],
          ["video/quicktime",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/quicktime\"",0],
          ["video/x-flv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-flv\"",0],
          ["video/x-msvideo",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-msvideo\"",0],
          ["video/x-ms-wmv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-ms-wmv\"",0],
          ["video/x-m4v",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-ms-asf\"",0],
          ["video/x-matroska",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-matroska\"",0],
          ["video/x-dv",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/x-dv\"",0],
          ["video/webm",0],
          ["application/vnd.google-gsuite.encrypted; content=\"video/webm\"",0],
          ["application/vnd.google-apps.scenes",0],
          ["application/vnd.google-gsuite.encrypted; content=\"application/vnd.google-apps.scenes\"",0],
          ["application/vnd.google-apps.flix",0],
          ["application/vnd.google-gsuite.encrypted; content=\"application/vnd.google-apps.flix\"",0],
          ["application/vnd.google-apps.vid",0],
          ["application/vnd.google-gsuite.encrypted; content=\"application/vnd.google-apps.vid\"",0],
          ["application/vnd.google-apps.folder",0]
        ];

        listParams[8] = typeFilter;
        listParams[19] = searchFilters.trim();
        arguments[0] = JSON.stringify(parsed);
      } catch (e) {
        console.error("GoogleDriveSelection XHR send modify error", e);
      }
    }

    // Wrap onreadystatechange for logging & mapping
    const originalOnReadyStateChange = xhr.onreadystatechange;
    xhr.onreadystatechange = function() {
      if (xhr.readyState === 4) {
        const headers = xhr.getAllResponseHeaders();
        const responseBody = xhr.responseText || xhr.response || "";

        // — If items:list, update map —
        if (xhr._url?.includes("items:list")) {
          try {
            const parsed = JSON.parse(responseBody);
            const items = parsed[0];
            if (Array.isArray(items)) {
              for (const item of items) {
                const id = item[0];
                const resourcekey = item[139];
                if (id && resourcekey) {
                  fileIdToResourcekey.set(id, resourcekey);
                }
              }
            }
          } catch (e) {
            console.error("GoogleDriveSelection XHR parse error", e);
          }
        }
      }
      if (originalOnReadyStateChange) {
        originalOnReadyStateChange.apply(xhr, arguments);
      }
    };

    return originalXHRSend.apply(this, arguments);
  };

  // ——— 6) Video‐click handler ———
  document.addEventListener('click', (event) => {
    const path = event.composedPath();
    if (path.find(elem => elem.dataset?.target === "detail")) return;

    const found = path.find(elem => {
      if (elem.dataset?.target !== "doc") return false;
      event.preventDefault();
      event.stopPropagation();
      return !!elem.querySelector(
        '[src^="https://drive-thirdparty.googleusercontent.com"][src*="/type/video/"]'
      );
    });
    if (!found) return;

    const userId = getUserId();
    if (userId == null) {
      console.error("GoogleDriveSelection userId not found");
      return;
    }

    const id = found.dataset.id;
    if (!id) return;

    const img = found.querySelector(`img[src*="${id}"]`);
    const resourceKey = fileIdToResourcekey.get(id) ?? (img && new URL(img.src).searchParams.get("resourcekey"));

    const hashEntry = Object.entries(window).find(([, fn]) =>
      typeof fn === "function" && fn.toString().includes("SAPISIDHASH")
    );
    if (!hashEntry) {
      console.error("GoogleDriveSelection hashFunc not found");
      return;
    }
    const hashFn = hashEntry[1];
    const hash = hashFn();
    const timestampHash = hashFn([{ key: "u", value: userId }]);

    window.JSInterface.handleVideoClick(JSON.stringify({
      id,
      resourceKey,
      timestampHash,
      hash,
      apiKey: getAPIKey()
    }));
  }, true);

})();

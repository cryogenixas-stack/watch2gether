/**
 * Apple Sign-In Form Interception
 *
 * Intercepts form submissions to the Firebase auth handler redirect URL
 * and captures the form data (including user info on first auth) before
 * it's submitted. Sends data to Android via JS interface.
 */
(function() {
    if (window._appleFormInterceptorInstalled) {
        console.log('[AppleAuth] Form interceptor already installed');
        return;
    }
    window._appleFormInterceptorInstalled = true;

    console.log('[AppleAuth] Installing form interceptor...');

    var REDIRECT_URI = 'https://wemesh-inc-84382.firebaseapp.com/__/auth/handler';
    var intercepted = false;

    /**
     * Check if form action matches our redirect URI
     */
    function isRedirectForm(form) {
        if (!form || !form.action) return false;
        return form.action.indexOf(REDIRECT_URI) !== -1 ||
               form.action.indexOf('firebaseapp.com/__/auth/handler') !== -1;
    }

    /**
     * Extract all form data as an object
     */
    function extractFormData(form) {
        var data = {};
        var formData = new FormData(form);
        formData.forEach(function(value, key) {
            data[key] = value;
        });
        return data;
    }

    /**
     * Build auth response object from form data
     */
    function buildAuthResponse(formData) {
        var response = {
            authorization: {}
        };

        // Extract authorization data
        if (formData.id_token) {
            response.authorization.id_token = formData.id_token;
        }
        if (formData.code) {
            response.authorization.code = formData.code;
            response.authorization.grant_code = formData.code;
        }
        if (formData.state) {
            response.authorization.state = formData.state;
        }

        // Extract user data (only present on first authorization!)
        if (formData.user) {
            try {
                response.user = JSON.parse(formData.user);
                console.log('[AppleAuth] Found user data in form!');
            } catch (e) {
                console.log('[AppleAuth] Failed to parse user data: ' + e.message);
            }
        }

        return response;
    }

    /**
     * Send auth data to Android
     */
    function sendToAndroid(authResponse) {
        if (typeof Android !== 'undefined' && Android.onAppleSignInSuccess) {
            var jsonString = JSON.stringify(authResponse);
            console.log('[AppleAuth] Sending to Android: ' + jsonString.substring(0, 100) + '...');
            Android.onAppleSignInSuccess(jsonString);
            return true;
        } else {
            console.log('[AppleAuth] Android interface not available');
            return false;
        }
    }

    /**
     * Handle form submission
     */
    function handleFormSubmit(form, event) {
        if (intercepted) {
            console.log('[AppleAuth] Already intercepted, ignoring');
            return;
        }

        if (!isRedirectForm(form)) {
            console.log('[AppleAuth] Not a redirect form, allowing normal submit');
            return;
        }

        console.log('[AppleAuth] Intercepting form submission to redirect URI');
        intercepted = true;

        // Prevent actual form submission
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        // Extract and process form data
        var formData = extractFormData(form);
        console.log('[AppleAuth] Form fields: ' + Object.keys(formData).join(', '));

        var authResponse = buildAuthResponse(formData);

        // Validate we have the essential data
        if (!authResponse.authorization.id_token) {
            console.log('[AppleAuth] No id_token in form data');
            if (typeof Android !== 'undefined' && Android.onAppleSignInError) {
                Android.onAppleSignInError(JSON.stringify({
                    error: 'missing_token',
                    error_description: 'No id_token in Apple response'
                }));
            }
            return;
        }

        // Send to Android
        sendToAndroid(authResponse);
    }

    // =============================================================
    // Method 1: Override HTMLFormElement.submit()
    // =============================================================
    var originalSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function() {
        console.log('[AppleAuth] Form.submit() called, action: ' + this.action);
        if (isRedirectForm(this)) {
            handleFormSubmit(this, null);
            return; // Don't call original submit
        }
        return originalSubmit.apply(this, arguments);
    };

    // =============================================================
    // Method 2: Listen for submit events
    // =============================================================
    document.addEventListener('submit', function(event) {
        var form = event.target;
        console.log('[AppleAuth] Submit event, action: ' + (form.action || 'none'));
        if (isRedirectForm(form)) {
            handleFormSubmit(form, event);
        }
    }, true); // Use capture phase

    // =============================================================
    // Method 3: MutationObserver to catch dynamically added forms
    // =============================================================
    var observer = new MutationObserver(function(mutations) {
        mutations.forEach(function(mutation) {
            mutation.addedNodes.forEach(function(node) {
                if (node.nodeName === 'FORM' && isRedirectForm(node)) {
                    console.log('[AppleAuth] Detected redirect form added to DOM');
                    // Override submit on this specific form
                    node.addEventListener('submit', function(e) {
                        handleFormSubmit(node, e);
                    }, true);
                }
            });
        });
    });

    observer.observe(document.documentElement, {
        childList: true,
        subtree: true
    });

    console.log('[AppleAuth] Form interceptor installed successfully');
})();

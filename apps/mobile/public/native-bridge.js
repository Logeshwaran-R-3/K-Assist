// Native bridge (Capacitor). In the browser preview this is a no-op. Inside
// the Android WebView, Capacitor injects window.Capacitor; we then lazily load
// the UMD plugin builds synced into vendor/ (scripts/android-sync.mjs copies
// them from node_modules) and expose window.KASSIST_NATIVE. Nothing here
// claims a feature works until it is exercised on a device — see
// docs/ANDROID_TEST_REPORT.md.
(function () {
  var cap = window.Capacitor;
  var isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  var api = {
    ready: false,
    isNative: isNative,
    platform: isNative ? cap.getPlatform() : 'web',
    plugins: {},
    async takePhoto(source) {
      var cam = this.plugins.Camera;
      if (!cam) throw new Error('Camera plugin unavailable');
      var photo = await cam.getPhoto({
        source: source === 'gallery' ? 'PHOTOS' : 'CAMERA',
        resultType: 'DATAURL',
        quality: 80,
        allowEditing: false,
      });
      return photo.dataUrl || null;
    },
    async saveTextFile(name, text, directory) {
      var fs = this.plugins.Filesystem;
      if (!fs) throw new Error('Filesystem plugin unavailable');
      // Capacitor 9 Filesystem uses Directory.Documents etc. via numeric/string enum.
      var dir = (fs.Directory && fs.Directory.Documents) || directory || 'DOCUMENTS';
      var res = await fs.writeFile({ path: name, data: text, directory: dir });
      return res.uri || name;
    },
    async enablePush() {
      var push = this.plugins.PushNotifications;
      if (!push) throw new Error('PushNotifications plugin unavailable');
      var perm = await push.requestPermissions();
      if (!perm || perm.receive !== 'granted') return { granted: false, token: null };
      await push.register();
      var token = await new Promise(function (resolve) {
        var timer = setTimeout(function () { resolve(null); }, 8000);
        push.addListener('registration', function (t) { clearTimeout(timer); resolve(t && t.value ? t.value : null); });
        push.addListener('registrationError', function () { clearTimeout(timer); resolve(null); });
      });
      if (token) { try { localStorage.setItem('kassist_push_token', token); } catch (e) { /* private mode */ } }
      return { granted: true, token: token };
    },
    onNetworkChange(cb) {
      var net = this.plugins.Network;
      if (!net || typeof net.addListener !== 'function') return null;
      return net.addListener('networkStatusChange', function (s) { cb({ connected: !!(s && s.connected) }); });
    },
    onAppEvent(cb) {
      var app = this.plugins.App;
      if (!app || typeof app.addListener !== 'function') return null;
      app.addListener('appStateChange', function (s) { cb('state:' + (s && s.isActive)); });
      app.addListener('backButton', function () { cb('back'); });
      return true;
    },
  };
  window.KASSIST_NATIVE = api;
  if (!isNative) return;

  var VENDOR = [
    'vendor/capacitor-core.js',
    'vendor/capacitor-app.js',
    'vendor/capacitor-camera.js',
    'vendor/capacitor-filesystem.js',
    'vendor/capacitor-network.js',
    'vendor/capacitor-push-notifications.js',
  ];
  function load(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = function () { reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
  }
  (async function () {
    try {
      for (var i = 0; i < VENDOR.length; i++) await load(VENDOR[i]);
      api.plugins = (window.Capacitor && window.Capacitor.Plugins) || {};
      // Foreground pushes: Capacitor does not auto-display them while the
      // app is open, so forward them to the app layer as a DOM event; the
      // app inserts them into the inbox and shows a toast.
      try {
        var push0 = api.plugins.PushNotifications;
        if (push0 && typeof push0.addListener === 'function') {
          var fwd = function (n) {
            try {
              window.dispatchEvent(new CustomEvent('kassist:push-received', {
                detail: { title: (n && n.title) || 'K-Assist', body: (n && n.body) || '', data: (n && n.data) || {} },
              }));
            } catch (e) { /* app layer absent */ }
          };
          push0.addListener('pushNotificationReceived', fwd);
          push0.addListener('pushNotificationActionPerformed', function (a) { fwd(a && a.notification ? a.notification : {}); });
        }
      } catch (e) { /* push unavailable; inbox polling still works */ }
      api.ready = true;
      window.dispatchEvent(new CustomEvent('kassist:native-ready', { detail: { platform: api.platform } }));
    } catch (e) {
      api.error = String(e && e.message || e);
      window.dispatchEvent(new CustomEvent('kassist:native-error', { detail: { error: api.error } }));
    }
  })();
})();

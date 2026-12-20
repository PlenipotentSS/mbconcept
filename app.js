/* Studio viewer: password gate + Sweet Home 3D JS Viewer wiring.
 *
 * The model is stored encrypted (d/p.bin, AES-256-GCM, key from PBKDF2-SHA256).
 * After decryption it is handed to the viewer's ZIP cache, so the plaintext
 * model is never fetched over the network or written anywhere.
 */
(function () {
  "use strict";

  var MODEL_VERSION = "v5";           // bump whenever d/p.bin changes
  var PAYLOAD_URL = "d/p.bin?v=" + MODEL_VERSION;
  var ITERATIONS = 600000;            // keep in step with tools/encrypt.mjs
  var HOME_KEY = "studio.sh3d";       // virtual URL the viewer reads from its cache
  var STORE_KEY = "mbv.k";
  var ROTATION_RPM = 0.5;

  var meta = {};                      // decrypted with the model: header text and level names

  var $ = function (id) { return document.getElementById(id); };
  var payloadPromise = null;

  function fetchPayload() {
    if (!payloadPromise) {
      payloadPromise = fetch(PAYLOAD_URL, { cache: "force-cache" }).then(function (r) {
        if (!r.ok) throw new Error("payload " + r.status);
        return r.arrayBuffer();
      });
      payloadPromise.catch(function () { payloadPromise = null; });
    }
    return payloadPromise;
  }

  function decrypt(buf, password) {
    var salt = new Uint8Array(buf, 0, 16);
    var iv = new Uint8Array(buf, 16, 12);
    var ct = new Uint8Array(buf, 28);
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle) return Promise.reject(new Error("This page needs HTTPS to unlock."));
    return subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"])
      .then(function (base) {
        return subtle.deriveKey({ name: "PBKDF2", salt: salt, iterations: ITERATIONS, hash: "SHA-256" },
          base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      })
      .then(function (key) { return subtle.decrypt({ name: "AES-GCM", iv: iv }, key, ct); })
      .then(function (plain) {
        var view = new DataView(plain);
        var metaLen = view.getUint32(0);
        var meta = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 4, metaLen)));
        return { meta: meta, model: plain.slice(4 + metaLen) };
      }, function () { throw new Error("BADPW"); });
  }

  /* ---------- Gate ---------- */

  function readStoredPassword() {
    // A share link may carry the password in the fragment (never sent to the server): #k=...
    var m = /[#&]k=([^&]+)/.exec(location.hash);
    if (m) {
      history.replaceState(null, "", location.pathname + location.search);
      return decodeURIComponent(m[1]);
    }
    try { return localStorage.getItem(STORE_KEY) || sessionStorage.getItem(STORE_KEY); } catch (e) { return null; }
  }

  function storePassword(pw, remember) {
    try {
      sessionStorage.setItem(STORE_KEY, pw);
      if (remember) localStorage.setItem(STORE_KEY, pw); else localStorage.removeItem(STORE_KEY);
    } catch (e) { /* private mode */ }
  }

  function forgetPassword() {
    try { localStorage.removeItem(STORE_KEY); sessionStorage.removeItem(STORE_KEY); } catch (e) {}
  }

  function tryUnlock(pw, remember, fromStore) {
    var btn = $("unlockBtn"), msg = $("gateMsg");
    btn.disabled = true;
    msg.textContent = "";
    btn.textContent = "Opening…";
    return fetchPayload()
      .then(function (buf) { return decrypt(buf, pw); })
      .then(function (res) {
        storePassword(pw, remember);
        start(res);
      })
      .catch(function (err) {
        btn.disabled = false;
        btn.textContent = "Open";
        if (err.message === "BADPW") {
          if (fromStore) forgetPassword(); else msg.textContent = "That password didn’t work.";
        } else {
          msg.textContent = "Couldn’t load: " + err.message;
        }
        $("pw").focus();
      });
  }

  $("gateForm").addEventListener("submit", function (e) {
    e.preventDefault();
    tryUnlock($("pw").value, $("remember").checked, false);
  });

  // Warm the download while the visitor types.
  fetchPayload().catch(function () {});
  var stored = readStoredPassword();
  var wasRemembered = false;
  try { wasRemembered = !!localStorage.getItem(STORE_KEY); } catch (e) {}
  if (stored) tryUnlock(stored, wasRemembered, true);

  /* ---------- Viewer ---------- */

  function setText(id, value) { if (value) $(id).textContent = value; }

  function start(res) {
    meta = res.meta || {};
    setText("brandFirst", meta.brandFirst);
    setText("brandRest", meta.brandRest);
    setText("title", meta.title);
    setText("addr", meta.address);
    if (meta.brandFirst || meta.title) {
      document.title = [meta.brandFirst, meta.brandRest].filter(Boolean).join(" ") + (meta.title ? " — " + meta.title : "");
    }

    $("gate").hidden = true;
    $("bar").hidden = false;
    $("stage").hidden = false;
    $("pw").value = "";

    // Hand the decrypted model to the viewer's ZIP cache under a virtual URL.
    ZIPTools.openedZips[HOME_KEY] = new JSZip(res.model);
    res.model = null;

    var canvas = $("viewerCanvas");
    sizeCanvas();
    window.addEventListener("resize", sizeCanvas);
    window.addEventListener("orientationchange", function () { setTimeout(sizeCanvas, 250); });

    var component = viewHome("viewerCanvas", HOME_KEY, onError, onProgress, {
      roundsPerMinute: ROTATION_RPM,
      navigationPanel: "default",
      activateCameraSwitchKey: true
    });
    waitForHome(component);
  }

  function sizeCanvas() {
    var c = $("viewerCanvas");
    var ratio = Math.min(window.devicePixelRatio || 1, 2);
    var w = c.clientWidth, h = c.clientHeight;
    if (w && h && (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio))) {
      c.width = Math.round(w * ratio);
      c.height = Math.round(h * ratio);
    }
  }

  function onError(err) {
    if (err === "No WebGL") {
      $("loader").classList.add("done");
      $("nogl").hidden = false;
    } else {
      console.error(err);
      $("loaderLabel").textContent = "Couldn’t open the model.";
    }
  }

  function onProgress(part, info, percentage) {
    var pct = 0;
    if (part === HomeRecorder.READING_HOME) pct = percentage * 30;
    else if (part === Node3D.READING_MODEL) pct = 30 + percentage * 70;
    else return;
    $("loaderFill").style.width = Math.round(pct) + "%";
    $("loaderLabel").textContent = part === Node3D.READING_MODEL ? "Loading furniture… " + Math.round(percentage * 100) + "%" : "Reading model…";
    if (part === Node3D.READING_MODEL && percentage === 1) {
      $("viewerCanvas").classList.add("ready");
      $("loader").classList.add("done");
    }
  }

  function waitForHome(component) {
    var tries = 0;
    (function poll() {
      if (component.getHome && component.getHome()) return wire(component);
      if (++tries < 600) setTimeout(poll, 50);
    })();
  }

  function wire(component) {
    var home = component.getHome();
    var prefs = component.getUserPreferences();
    var canvas = $("viewerCanvas");
    canvas.classList.add("ready");

    // Backstop: every level visible, even if one was saved hidden.
    home.getLevels().forEach(function (l) {
      if (l.setVisible) l.setVisible(true);
      if (l.setViewable) l.setViewable(true);
    });

    function levelByName(name) {
      var levels = home.getLevels();
      for (var i = 0; i < levels.length; i++) if (levels[i].getName() === name) return levels[i];
      return null;
    }
    function topLevel() {
      var levels = home.getLevels();
      return levels.length ? levels[levels.length - 1] : null;
    }

    /* View toggle */
    var viewButtons = document.querySelectorAll("[data-view]");
    function syncView() {
      var walk = home.getCamera() === home.getObserverCamera();
      viewButtons.forEach(function (b) { b.classList.toggle("on", (b.dataset.view === "walk") === walk); });
      prefs.setNavigationPanelVisible(walk);
    }
    viewButtons.forEach(function (b) {
      b.addEventListener("click", function () {
        component.startRotationAnimationAfterLoading = false;
        component.stopRotationAnimation();
        home.setCamera(b.dataset.view === "walk" ? home.getObserverCamera() : home.getTopCamera());
        canvas.focus();
      });
    });
    home.addPropertyChangeListener("CAMERA", syncView);
    syncView();

    /* Levels. In the aerial view the viewer shows the selected level and those below it. */
    var levelButtons = document.querySelectorAll("[data-level]");
    function selectLevel(which) {
      var level = which === "ground" ? levelByName(meta.levelGround)
        : which === "mezz" ? levelByName(meta.levelUpper) || topLevel()
        : topLevel();
      if (level) home.setSelectedLevel(level);
      levelButtons.forEach(function (b) { b.classList.toggle("on", b.dataset.level === which); });
    }
    levelButtons.forEach(function (b) {
      b.addEventListener("click", function () { selectLevel(b.dataset.level); canvas.focus(); });
    });
    selectLevel("all");
  }
})();

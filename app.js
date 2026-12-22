/* Studio viewer: password gate + Sweet Home 3D JS Viewer wiring.
 *
 * Each design option is stored encrypted (d/<id>.bin, AES-256-GCM, key from PBKDF2-SHA256),
 * all with the same password. After decryption a model is handed to the viewer's ZIP cache,
 * so the plaintext model is never fetched over the network or written anywhere.
 */
(function () {
  "use strict";

  // Design options, shown as the toggle in the header. The first is the default.
  // Bump `rev` whenever that option's d/<id>.bin changes, so browsers don't keep a cached copy.
  var OPTIONS = [
    { id: "v6", label: "v6 · decided", rev: "1" },
    { id: "v5", label: "v5 · past", rev: "1" }
  ];
  var ITERATIONS = 600000;            // keep in step with tools/encrypt.mjs
  var STORE_KEY = "mbv.k";
  var ROTATION_RPM = 0.5;

  var $ = function (id) { return document.getElementById(id); };
  var password = null;                // kept in memory after unlock, to open the other options
  var meta = {};                      // decrypted with the model: header text and level names
  var payloads = {};                  // id -> Promise<ArrayBuffer>
  var decrypted = {};                 // id -> Promise<{meta, zipKey}>
  var current = null;                 // { id, component, home, prefs }
  var switching = 0;

  function optionById(id) {
    for (var i = 0; i < OPTIONS.length; i++) if (OPTIONS[i].id === id) return OPTIONS[i];
    return null;
  }

  function initialOption() {
    var q = new URLSearchParams(location.search).get("option");
    return optionById(q) ? q : OPTIONS[0].id;
  }

  function fetchPayload(id) {
    if (!payloads[id]) {
      var opt = optionById(id);
      payloads[id] = fetch("d/" + id + ".bin?r=" + opt.rev, { cache: "force-cache" }).then(function (r) {
        if (!r.ok) throw new Error("payload " + r.status);
        return r.arrayBuffer();
      });
      payloads[id].catch(function () { delete payloads[id]; });
    }
    return payloads[id];
  }

  function decrypt(buf, pw) {
    var salt = new Uint8Array(buf, 0, 16);
    var iv = new Uint8Array(buf, 16, 12);
    var ct = new Uint8Array(buf, 28);
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle) return Promise.reject(new Error("This page needs HTTPS to unlock."));
    return subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"])
      .then(function (base) {
        return subtle.deriveKey({ name: "PBKDF2", salt: salt, iterations: ITERATIONS, hash: "SHA-256" },
          base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      })
      .then(function (key) { return subtle.decrypt({ name: "AES-GCM", iv: iv }, key, ct); })
      .then(function (plain) {
        var metaLen = new DataView(plain).getUint32(0);
        var m = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 4, metaLen)));
        return { meta: m, model: plain.slice(4 + metaLen) };
      }, function () { throw new Error("BADPW"); });
  }

  // Decrypt an option once; the plaintext stays in memory only. showOption() registers it in
  // the viewer's ZIP cache each time, because the viewer drops that entry once models are loaded.
  function openOption(id, pw) {
    if (!decrypted[id]) {
      decrypted[id] = fetchPayload(id)
        .then(function (buf) { return decrypt(buf, pw); })
        .then(function (res) {
          return { meta: res.meta, model: res.model, zipKey: "option-" + id + ".sh3d" };
        });
      decrypted[id].catch(function () { delete decrypted[id]; });
    }
    return decrypted[id];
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
    var first = initialOption();
    btn.disabled = true;
    msg.textContent = "";
    btn.textContent = "Opening…";
    return openOption(first, pw)
      .then(function (res) {
        password = pw;
        storePassword(pw, remember);
        start(first, res);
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
  fetchPayload(initialOption()).catch(function () {});
  var stored = readStoredPassword();
  var wasRemembered = false;
  try { wasRemembered = !!localStorage.getItem(STORE_KEY); } catch (e) {}
  if (stored) tryUnlock(stored, wasRemembered, true);

  /* ---------- Page ---------- */

  function setText(id, value) { if (value) $(id).textContent = value; }

  function start(id, res) {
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

    buildOptionToggle();
    bindControls();
    window.addEventListener("resize", sizeCanvas);
    window.addEventListener("orientationchange", function () { setTimeout(sizeCanvas, 250); });

    showOption(id, res);

    // Fetch and decrypt the other options in the background, so switching is quick.
    OPTIONS.forEach(function (o) { if (o.id !== id) openOption(o.id, password).catch(function () {}); });
  }

  function buildOptionToggle() {
    var seg = $("optionSeg");
    seg.innerHTML = "";
    OPTIONS.forEach(function (o) {
      var b = document.createElement("button");
      b.type = "button";
      b.dataset.option = o.id;
      b.textContent = o.label;
      b.addEventListener("click", function () {
        if (!current || current.id === o.id) return;
        var ticket = ++switching;
        setOptionButtons(o.id);
        showLoader("Opening " + o.label + "…");
        openOption(o.id, password).then(function (res) {
          if (ticket === switching) showOption(o.id, res);
        }, function (err) {
          if (ticket !== switching) return;
          $("loaderLabel").textContent = "Couldn’t open " + o.label + ".";
          console.error(err);
        });
      });
      seg.appendChild(b);
    });
    $("optionSeg").hidden = OPTIONS.length < 2;
  }

  function setOptionButtons(id) {
    document.querySelectorAll("[data-option]").forEach(function (b) {
      b.classList.toggle("on", b.dataset.option === id);
    });
  }

  /* ---------- Viewer ---------- */

  // Swap in a fresh canvas so the previous viewer's listeners and GL context go with it.
  function freshCanvas() {
    var old = $("viewerCanvas");
    var c = document.createElement("canvas");
    c.id = "viewerCanvas";
    c.className = "viewerComponent";
    c.tabIndex = 1;
    old.parentNode.replaceChild(c, old);
    return c;
  }

  function showLoader(text) {
    $("loaderFill").style.width = "0";
    $("loaderLabel").textContent = text;
    $("loader").classList.remove("done");
  }

  function showOption(id, res) {
    if (current) {
      try { current.component.dispose(); } catch (e) { console.warn(e); }
      current = null;
    }
    setOptionButtons(id);
    var url = new URL(location.href);
    if (id === OPTIONS[0].id) url.searchParams.delete("option"); else url.searchParams.set("option", id);
    history.replaceState(null, "", url.pathname + url.search);

    showLoader("Reading model…");
    ZIPTools.openedZips[res.zipKey] = new JSZip(res.model);
    freshCanvas();
    sizeCanvas();
    var component = viewHome("viewerCanvas", res.zipKey, onError, onProgress, {
      roundsPerMinute: ROTATION_RPM,
      navigationPanel: "default",
      activateCameraSwitchKey: true
    });
    waitForHome(id, component);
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
    var pct;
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

  function waitForHome(id, component) {
    var tries = 0;
    var ticket = switching;
    (function poll() {
      if (ticket !== switching) { try { component.dispose(); } catch (e) {} return; }
      if (component.getHome && component.getHome()) return attach(id, component);
      if (++tries < 600) setTimeout(poll, 50);
    })();
  }

  function attach(id, component) {
    var home = component.getHome();
    current = { id: id, component: component, home: home, prefs: component.getUserPreferences() };
    $("viewerCanvas").classList.add("ready");

    // Backstop: every level visible, even if one was saved hidden.
    home.getLevels().forEach(function (l) {
      if (l.setVisible) l.setVisible(true);
      if (l.setViewable) l.setViewable(true);
    });

    home.addPropertyChangeListener("CAMERA", syncView);
    syncView();
    selectLevel("all");
  }

  function levelByName(name) {
    var levels = current.home.getLevels();
    for (var i = 0; i < levels.length; i++) if (levels[i].getName() === name) return levels[i];
    return null;
  }

  function topLevel() {
    var levels = current.home.getLevels();
    return levels.length ? levels[levels.length - 1] : null;
  }

  function syncView() {
    if (!current) return;
    var walk = current.home.getCamera() === current.home.getObserverCamera();
    document.querySelectorAll("[data-view]").forEach(function (b) {
      b.classList.toggle("on", (b.dataset.view === "walk") === walk);
    });
    current.prefs.setNavigationPanelVisible(walk);
  }

  // In the aerial view the viewer shows the selected level and those below it.
  function selectLevel(which) {
    if (!current) return;
    var level = which === "ground" ? levelByName(meta.levelGround)
      : which === "mezz" ? levelByName(meta.levelUpper) || topLevel()
      : topLevel();
    if (level) current.home.setSelectedLevel(level);
    document.querySelectorAll("[data-level]").forEach(function (b) {
      b.classList.toggle("on", b.dataset.level === which);
    });
  }

  function bindControls() {
    document.querySelectorAll("[data-view]").forEach(function (b) {
      b.addEventListener("click", function () {
        if (!current) return;
        current.component.startRotationAnimationAfterLoading = false;
        current.component.stopRotationAnimation();
        var home = current.home;
        home.setCamera(b.dataset.view === "walk" ? home.getObserverCamera() : home.getTopCamera());
        $("viewerCanvas").focus();
      });
    });
    document.querySelectorAll("[data-level]").forEach(function (b) {
      b.addEventListener("click", function () { selectLevel(b.dataset.level); $("viewerCanvas").focus(); });
    });
  }
})();

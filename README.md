# Viewer

Static page that shows a Sweet Home 3D model behind a password, published to GitHub Pages by
`.github/workflows/pages.yml` on every push to `main`.

The model is never committed in plain form. `d/p.bin` is the model encrypted with AES-256-GCM
(key from PBKDF2-SHA256, 600k rounds); the page decrypts it in the browser after the password is entered.
This is obfuscation-grade privacy for a public repo, not an access-control system: anyone with the
password can share it, and old encrypted versions stay in git history.

## Update the model

1. Save the web copy of the model from Sweet Home 3D (levels viewable, no background images).
2. `node tools/encrypt.mjs path/to/model.sh3d` (password from `.password` or `PASSWORD=...`;
   header text from `meta.private.json`; both are gitignored).
3. Bump `MODEL_VERSION` in `app.js`, commit, push. Pages redeploys in about a minute.

## Change the password

Re-run step 2 with the new password, bump `MODEL_VERSION`, push. People who ticked
"Remember on this device" get the password prompt again.

A share link can carry the password in the URL fragment, which is never sent to the server:
`https://<site>/#k=<password>`. The page strips it from the address bar after reading it.

## Local test

`python3 -m http.server` then open http://localhost:8000 (the viewer will not load from `file://`).

Viewer: Sweet Home 3D JS Viewer 7.5.2, GNU GPL. Licenses are in `lib/`.

#!/usr/bin/env node
// Encrypts one design option's model (and the page's identifying text) into d/<option>.bin.
//
//   node tools/encrypt.mjs <model.sh3d> <option> [meta.json]     e.g. option = v6
//
// The password is read from the PASSWORD env var, or from .password (gitignored).
// Output layout: salt(16) | iv(12) | AES-256-GCM ciphertext.
// Plaintext layout: uint32 BE meta length | meta JSON (UTF-8) | model bytes.
// Key: PBKDF2-SHA256, ITERATIONS rounds. Keep ITERATIONS in step with app.js.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ITERATIONS = 600000;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const [modelPath, option, metaPath] = process.argv.slice(2);
if (!modelPath || !/^[a-z0-9-]+$/i.test(option || "")) {
  console.error("usage: node tools/encrypt.mjs <model.sh3d> <option> [meta.json]");
  process.exit(1);
}

let password = process.env.PASSWORD;
if (!password && existsSync(join(root, ".password"))) {
  password = readFileSync(join(root, ".password"), "utf8").trim();
}
if (!password) {
  console.error("Set PASSWORD or write it to .password");
  process.exit(1);
}

const metaFile = metaPath || join(root, "meta.private.json");
const meta = existsSync(metaFile) ? readFileSync(metaFile) : Buffer.from("{}");
JSON.parse(meta.toString("utf8")); // fail early on bad JSON

const model = readFileSync(modelPath);
const head = Buffer.alloc(4);
head.writeUInt32BE(meta.length);
const plain = Buffer.concat([head, meta, model]);

const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey(
  { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
  baseKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));

const out = join(root, "d", option + ".bin");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([salt, iv, ct]));
console.log(`Wrote ${out} (${(ct.length / 1048576).toFixed(2)} MB). Now bump that option's rev in app.js (or add it to OPTIONS).`);

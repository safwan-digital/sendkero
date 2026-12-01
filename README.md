# SendKero — site

Free file transfer in the browser. Files travel directly between the sender's
and receiver's open pages; no file is uploaded to or stored on a server.

This folder is the complete static site. All code here is original.

## Files

- `index.html` — the single page (send panel, receive panel, how it works).
- `styles.css` — Midnight & Gold theme (navy `#0B1020`/`#0E1428`, gold
  `#D4AF37`/`#C9A227`, ivory `#F7F2E9`).
- `app.js` — all transfer logic (see protocol below).
- `404.html` — redirects any unknown path back to `./`.
- `.nojekyll` — empty file so GitHub Pages serves the folder as-is.

## Hosting

Static only, built for GitHub Pages. Publish this folder's contents as the
site root (or keep it in a `site/` subfolder and point Pages at it). No build
step, no server-side code.

## Libraries (loaded from CDN, not vendored)

- PeerJS 1.5.4 — `https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js`
  Provides the `Peer` global. Connections use PeerJS's public broker for the
  initial introduction only; file data travels directly between the two
  browsers over the resulting WebRTC data connection.
- qrcodejs 1.0.0 — `https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js`
  Provides the `QRCode` plain-script global used to draw the share-link QR.
  (The `qrcode` npm package targets bundlers/Node-style usage, so the
  browser-global build was chosen instead.)
- Inter font via Google Fonts (display only; system sans fallback).

## How the transfer works

1. Sender picks files and presses "Create my send code". A `Peer` is created
   with ID `sendkero-` + 6 characters from an unambiguous alphabet
   (`abcdefghjkmnpqrstuvwxyz23456789`). On an `unavailable-id` error a fresh
   code is generated and retried (up to 5 attempts).
2. The page shows the code, a share link (`current URL + ?receive=CODE`) with
   a Copy Link button, and a QR code of that link.
3. Receiver opens the link (code is prefilled and joining starts on its own)
   or types the code and presses Connect. The receiver creates its own
   `Peer` and connects to `sendkero-<code>`. Input is normalised: spaces
   stripped, lowercased, full IDs and pasted share links accepted.
4. Protocol over the data connection:
   - Receiver → sender: `{type:'ready'}`
   - For each file, sender → receiver:
     `{type:'meta', name, size, mime, index, total, totalBytes}`, then the
     file as raw `ArrayBuffer` chunks of 64 KB, then
     `{type:'file-done', index}`.
   - Finally sender → receiver: `{type:'all-done'}`.
   - Backpressure: before each chunk the sender waits while the underlying
     channel's `bufferedAmount` (or PeerJS `bufferSize` when that is what is
     exposed) is above ~8 MB; when neither is available it yields with
     `setTimeout(0)` on every chunk.
5. The receiver assembles each file's chunks into a `Blob`, shows overall
   progress and speed, auto-downloads the file once, and keeps a Download
   button per file for another copy.

## Known limits

- Both pages must stay open for the whole transfer; closing either side ends
  it. There is no offline/store-and-forward mode.
- Files are held in memory on both sides while moving (sender reads 64 KB
  slices, but the receiver assembles the whole file as a Blob), so very
  large files depend on the device's free memory — the page says this in
  plain words.
- The PeerJS public broker and public network traversal helpers are shared
  free services; on very restrictive networks a connection may not form.
  The page reports this in plain words ("That code didn't answer…").
- Safari/iOS behaviour with very large files should be checked on a real
  device before wide promotion.

## Local check

```sh
cd site
python3 -m http.server 8000
# open http://localhost:8000 — open it in two tabs/windows to test a send
node --check app.js   # syntax check
```

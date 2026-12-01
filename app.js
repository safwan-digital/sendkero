"use strict";

/* SendKero — original client code.
   Files move directly between the two open pages using the PeerJS library.
   Nothing here uploads a file anywhere else. */

var CHUNK_SIZE = 64 * 1024; // 64 KB per piece
var ID_PREFIX = "sendkero-";
var CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alike letters/digits
var CODE_LENGTH = 6;
var MAX_BUFFERED = 8 * 1024 * 1024; // pause sending while more than ~8 MB is waiting

function $(id) { return document.getElementById(id); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function formatSize(bytes) {
  if (bytes === 0) return "0 B";
  var units = ["B", "KB", "MB", "GB", "TB"];
  var i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  var value = bytes / Math.pow(1024, i);
  return (i === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)) + " " + units[i];
}

function makeCode() {
  var out = "";
  var values = new Uint32Array(CODE_LENGTH);
  window.crypto.getRandomValues(values);
  for (var i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[values[i] % CODE_ALPHABET.length];
  return out;
}

function setStatus(el, text, kind) {
  el.textContent = text || "";
  el.className = "status" + (kind ? " " + kind : "");
}

/* ---------------- Sign-in modal ---------------- */

var modal = $("signInModal");
function openModal() { modal.hidden = false; }
function closeModal() { modal.hidden = true; }
$("signInBtn").addEventListener("click", openModal);
$("modalCloseBtn").addEventListener("click", closeModal);
$("modalOkBtn").addEventListener("click", closeModal);
modal.addEventListener("click", function (e) { if (e.target === modal) closeModal(); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModal(); });

/* ---------------- Sender ---------------- */

var sendFiles = []; // File objects chosen by the sender
var senderPeer = null;
var senderCode = null;
var senderBusy = false;

var dropZone = $("dropZone");
var fileInput = $("fileInput");
var fileList = $("fileList");
var createCodeBtn = $("createCodeBtn");
var sendStatus = $("sendStatus");

function renderSendList() {
  fileList.innerHTML = "";
  sendFiles.forEach(function (file, idx) {
    var li = document.createElement("li");
    var name = document.createElement("span");
    name.className = "file-name";
    name.textContent = file.name;
    var size = document.createElement("span");
    size.className = "file-size";
    size.textContent = formatSize(file.size);
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "remove-btn";
    btn.textContent = "Remove";
    btn.addEventListener("click", function () {
      sendFiles.splice(idx, 1);
      renderSendList();
    });
    li.appendChild(name);
    li.appendChild(size);
    li.appendChild(btn);
    fileList.appendChild(li);
  });
  createCodeBtn.disabled = sendFiles.length === 0 || !!senderPeer;
  if (sendFiles.length === 0) {
    setStatus(sendStatus, "");
  } else if (!senderPeer) {
    var total = sendFiles.reduce(function (s, f) { return s + f.size; }, 0);
    setStatus(sendStatus, sendFiles.length + (sendFiles.length === 1 ? " file" : " files") +
      " ready — " + formatSize(total) + " in total.");
  }
}

function addFiles(list) {
  for (var i = 0; i < list.length; i++) sendFiles.push(list[i]);
  renderSendList();
}

$("browseBtn").addEventListener("click", function (e) {
  e.stopPropagation();
  fileInput.click();
});
dropZone.addEventListener("click", function () { fileInput.click(); });
dropZone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener("change", function () {
  addFiles(fileInput.files);
  fileInput.value = "";
});
["dragenter", "dragover"].forEach(function (evt) {
  dropZone.addEventListener(evt, function (e) {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
});
["dragleave", "drop"].forEach(function (evt) {
  dropZone.addEventListener(evt, function (e) {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
  });
});
dropZone.addEventListener("drop", function (e) {
  if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
});

/* Wait until the outgoing queue has drained a little, so a fast device
   does not swamp a slower one. Uses the live queue size when the
   connection exposes it; otherwise yields briefly on every piece. */
async function waitForDrain(conn) {
  var channel = conn.dataChannel || null;
  if (channel && typeof channel.bufferedAmount === "number") {
    while (channel.bufferedAmount > MAX_BUFFERED) await sleep(25);
  } else if (typeof conn.bufferSize === "number") {
    while (conn.bufferSize > MAX_BUFFERED) await sleep(25);
  } else {
    await sleep(0);
  }
}

function updateSendProgress(sent, total, fileName) {
  var pct = total > 0 ? Math.floor((sent / total) * 100) : 100;
  $("sendProgressBlock").hidden = false;
  $("sendProgressBar").style.width = pct + "%";
  $("sendProgressPct").textContent = pct + "%";
  $("sendProgressLabel").textContent = fileName ? ("Sending " + fileName) : "Sending";
}

async function sendAllFiles(conn) {
  if (senderBusy) return;
  senderBusy = true;
  var files = sendFiles.slice();
  var totalBytes = files.reduce(function (s, f) { return s + f.size; }, 0);
  var sentBytes = 0;
  try {
    for (var index = 0; index < files.length; index++) {
      var file = files[index];
      conn.send({
        type: "meta",
        name: file.name,
        size: file.size,
        mime: file.type || "application/octet-stream",
        index: index,
        total: files.length,
        totalBytes: totalBytes
      });
      updateSendProgress(sentBytes, totalBytes, file.name);
      var offset = 0;
      while (offset < file.size) {
        var slice = file.slice(offset, offset + CHUNK_SIZE);
        var buffer = await slice.arrayBuffer();
        await waitForDrain(conn);
        conn.send(buffer);
        offset += buffer.byteLength;
        sentBytes += buffer.byteLength;
        updateSendProgress(sentBytes, totalBytes, file.name);
      }
      conn.send({ type: "file-done", index: index });
    }
    conn.send({ type: "all-done" });
    updateSendProgress(totalBytes, totalBytes, "");
    $("sendProgressLabel").textContent = "Done";
    setStatus(sendStatus, "Done — everything has been sent. You can close this page now.", "ok");
  } catch (err) {
    setStatus(sendStatus, "Something went wrong while sending. Keep both pages open and try again with a fresh code.", "error");
  } finally {
    senderBusy = false;
  }
}

function wireSenderConnection(conn) {
  conn.on("data", function (data) {
    if (data && typeof data === "object" && data.type === "ready") {
      setStatus(sendStatus, "The other person is here — sending now. Keep this page open until it finishes.");
      sendAllFiles(conn);
    }
  });
  conn.on("close", function () {
    if (!senderBusy) setStatus(sendStatus, "The other person has left. Share the code again when they are ready.");
  });
  conn.on("error", function () {
    setStatus(sendStatus, "The connection dropped. Keep both pages open and try again.", "error");
  });
}

function createSenderPeer(attempt) {
  attempt = attempt || 0;
  senderCode = makeCode();
  var peer = new Peer(ID_PREFIX + senderCode);

  peer.on("open", function () {
    var link = window.location.origin + window.location.pathname + "?receive=" + senderCode;
    $("codeArea").hidden = false;
    $("bigCode").textContent = senderCode;
    $("shareLink").textContent = link;
    $("copyLinkBtn").onclick = function () {
      var done = function () { setStatus(sendStatus, "Link copied. Send it to the other person, then keep this page open."); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(done, done);
      } else { done(); }
    };
    var qrBox = $("qrBox");
    qrBox.innerHTML = "";
    try {
      // QRCode is the plain-script global from the qrcodejs library.
      new QRCode(qrBox, {
        text: link,
        width: 164,
        height: 164,
        correctLevel: QRCode.CorrectLevel.M
      });
    } catch (e) {
      qrBox.textContent = "";
      setStatus(sendStatus, "Your code is ready. The scan picture could not be made, but the code and link above work fine. Keep this page open.");
      return;
    }
    setStatus(sendStatus, "Share the code or the link, then keep this page open until the sending finishes.");
  });

  peer.on("connection", wireSenderConnection);

  peer.on("error", function (err) {
    if (err && err.type === "unavailable-id" && attempt < 5) {
      try { peer.destroy(); } catch (e) {}
      createSenderPeer(attempt + 1);
      return;
    }
    setStatus(sendStatus, "We could not make a code just now. Check your internet and try again.", "error");
    createCodeBtn.disabled = sendFiles.length === 0;
    senderPeer = null;
  });

  senderPeer = peer;
}

createCodeBtn.addEventListener("click", function () {
  if (sendFiles.length === 0 || senderPeer) return;
  if (typeof Peer === "undefined") {
    setStatus(sendStatus, "The page could not load everything it needs. Check your internet and refresh the page.", "error");
    return;
  }
  createCodeBtn.disabled = true;
  setStatus(sendStatus, "Making your code…");
  createSenderPeer(0);
});

/* ---------------- Receiver ---------------- */

var receiveStatus = $("receiveStatus");
var receivedList = $("receivedList");
var receiverState = null;

function normaliseCode(raw) {
  if (!raw) return "";
  var text = String(raw).trim().toLowerCase().replace(/\s+/g, "");
  var marker = "receive=";
  var at = text.indexOf(marker);
  if (at !== -1) text = text.slice(at + marker.length);
  text = text.split("&")[0].split("#")[0];
  if (text.indexOf(ID_PREFIX) === 0) text = text.slice(ID_PREFIX.length);
  text = text.replace(/[^a-z0-9]/g, "");
  return text;
}

function updateReceiveProgress(state, label) {
  var total = state.totalBytes || 0;
  var done = state.completedBytes + (state.current ? state.current.received : 0);
  var pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  $("receiveProgressBlock").hidden = false;
  $("receiveProgressBar").style.width = pct + "%";
  $("receiveProgressPct").textContent = pct + "%";
  $("receiveProgressLabel").textContent = label ||
    (state.current ? ("Receiving " + state.current.meta.name) : "Receiving");
  if (state.startedAt && done > 0) {
    var seconds = (Date.now() - state.startedAt) / 1000;
    if (seconds > 0.5) {
      $("receiveSpeed").textContent = "About " + formatSize(Math.round(done / seconds)) + " per second";
    }
  }
}

function triggerDownload(url, name) {
  var a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function finishFile(state) {
  var current = state.current;
  if (!current) return;
  var blob = new Blob(current.parts, { type: current.meta.mime || "application/octet-stream" });
  var url = URL.createObjectURL(blob);
  state.completedBytes += current.received;
  state.current = null;

  var li = document.createElement("li");
  var name = document.createElement("span");
  name.className = "file-name";
  name.textContent = current.meta.name;
  var size = document.createElement("span");
  size.className = "file-size";
  size.textContent = formatSize(blob.size);
  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-gold btn-small";
  btn.textContent = "Download";
  btn.addEventListener("click", function () { triggerDownload(url, current.meta.name); });
  li.appendChild(name);
  li.appendChild(size);
  li.appendChild(btn);
  receivedList.appendChild(li);

  triggerDownload(url, current.meta.name); // save it straight away, button stays for another copy
  updateReceiveProgress(state, "Saved " + current.meta.name);
}

function handleReceiveData(state, data) {
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    if (!state.current) return;
    var buffer = data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    state.current.parts.push(buffer);
    state.current.received += buffer.byteLength;
    updateReceiveProgress(state);
    return;
  }
  if (!data || typeof data !== "object") return;

  if (data.type === "meta") {
    state.totalBytes = data.totalBytes || state.totalBytes || data.size || 0;
    if (!state.startedAt) state.startedAt = Date.now();
    state.current = { meta: data, parts: [], received: 0 };
    setStatus(receiveStatus, "Receiving " + data.name + " (" + (data.index + 1) + " of " + data.total + ") — keep this page open.");
    updateReceiveProgress(state);
  } else if (data.type === "file-done") {
    finishFile(state);
  } else if (data.type === "all-done") {
    $("receiveProgressBar").style.width = "100%";
    $("receiveProgressPct").textContent = "100%";
    $("receiveProgressLabel").textContent = "Done";
    setStatus(receiveStatus, "Done — everything has arrived. Use the Download buttons if you need another copy.", "ok");
  }
}

function startReceive(rawCode) {
  var code = normaliseCode(rawCode);
  if (!code) {
    setStatus(receiveStatus, "Type the code you were given first.", "error");
    return;
  }
  if (typeof Peer === "undefined") {
    setStatus(receiveStatus, "The page could not load everything it needs. Check your internet and refresh the page.", "error");
    return;
  }
  $("connectBtn").disabled = true;
  receivedList.innerHTML = "";
  setStatus(receiveStatus, "Joining… ask the sender to keep their page open.");

  var state = { current: null, completedBytes: 0, totalBytes: 0, startedAt: 0 };
  receiverState = state;

  var peer = new Peer();
  var opened = false;
  var joinTimer = setTimeout(function () {
    if (!opened) {
      setStatus(receiveStatus, "That code didn't answer. Check the code and ask the sender to keep their page open.", "error");
      $("connectBtn").disabled = false;
      try { peer.destroy(); } catch (e) {}
    }
  }, 20000);

  peer.on("open", function () {
    var conn = peer.connect(ID_PREFIX + code, { reliable: true });
    conn.on("open", function () {
      opened = true;
      clearTimeout(joinTimer);
      setStatus(receiveStatus, "Joined. Waiting for the files — keep this page open.");
      conn.send({ type: "ready" });
    });
    conn.on("data", function (data) { handleReceiveData(state, data); });
    conn.on("close", function () {
      if ($("receiveProgressLabel").textContent !== "Done") {
        setStatus(receiveStatus, "The sender has closed their page, so this has stopped. Ask them to send again with a fresh code.", "error");
      }
      $("connectBtn").disabled = false;
    });
    conn.on("error", function () {
      setStatus(receiveStatus, "The connection dropped. Check the code and try again.", "error");
      $("connectBtn").disabled = false;
    });
  });

  peer.on("error", function (err) {
    clearTimeout(joinTimer);
    $("connectBtn").disabled = false;
    if (err && err.type === "peer-unavailable") {
      setStatus(receiveStatus, "That code didn't answer. Check the code and ask the sender to keep their page open.", "error");
    } else {
      setStatus(receiveStatus, "Something went wrong joining. Check your internet and try again.", "error");
    }
  });
}

$("connectBtn").addEventListener("click", function () {
  startReceive($("codeInput").value);
});
$("codeInput").addEventListener("keydown", function (e) {
  if (e.key === "Enter") startReceive($("codeInput").value);
});

/* Opened from a share link? Fill the code in and start on its own. */
(function () {
  var params = new URLSearchParams(window.location.search);
  var incoming = params.get("receive");
  if (incoming) {
    var code = normaliseCode(incoming);
    if (code) {
      $("codeInput").value = code;
      startReceive(code);
      $("receivePanel").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
})();

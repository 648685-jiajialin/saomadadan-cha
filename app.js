// 扫码打单 · 出库查询（2026-12-06）
// 同事：登录后输入 Ref / 快递单号 / SSCC / 货柜号查询：每一件哪天哪一车出库、那一车的签字单和装车照片。
// 上传人（只有一个）：手机拍照直接上传签字单（靠出库单右上角二维码认车、查缺页）和装车照片。
// 不依赖第三方框架：直接调 Supabase 的接口（登录 / 数据 / 存储），服务器地址见 config.js。
"use strict";

const CFG = window.CHA_CONFIG;
const $app = document.getElementById("app");
const QR_PREFIX = "MIANDAN-OUT";
let SERVER = CFG.servers[0];
let session = null;          // {access_token, refresh_token, expires_at, email, uid}
let isUploader = false;

// ---------------------------------------------------------------- 工具
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
function fmt(ts, withYear) {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d)) return String(ts).slice(0, 16).replace("T", " ");
  return (withYear ? d.getFullYear() + "-" : "") + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
function truckName(r) {
  if (!r) return "";
  const s = r.started_local || "";
  return `${s.slice(5, 7)}月${s.slice(8, 10)}日 ${s.slice(11, 16)} ${r.channel || ""} 车`;
}
function view(html) { $app.innerHTML = html; window.scrollTo(0, 0); }
function setWho() {
  document.getElementById("who").innerHTML = session
    ? `${esc(session.email)}${isUploader ? " · 上传人" : ""} · <a href="#/logout">退出</a>` : "";
}

// ---------------------------------------------------------------- 服务器（直连连不上自动换备用中转）
async function call(path, opts = {}, retry = true) {
  const headers = Object.assign({ apikey: CFG.key }, opts.headers || {});
  if (session && !opts.noAuth) headers.Authorization = "Bearer " + session.access_token;
  let lastErr;
  const order = [SERVER, ...CFG.servers.filter((s) => s !== SERVER)];
  for (const base of order) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts.timeout || 20000);
      const res = await fetch(base + path, Object.assign({}, opts, { headers, signal: ctl.signal }));
      clearTimeout(timer);
      SERVER = base;
      if (res.status === 401 && retry && session && !opts.noAuth && await refresh()) return call(path, opts, false);
      return res;
    } catch (e) { lastErr = e; }
  }
  throw new Error("连不上服务器（" + (lastErr && lastErr.name === "AbortError" ? "超时" : "网络错误") + "），请检查网络后重试");
}
async function json(path, opts) {
  const res = await call(path, opts);
  const txt = await res.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!res.ok) throw new Error((data && (data.message || data.msg || data.error_description || data.error)) || ("错误 " + res.status));
  return data;
}
const db = (path, opts = {}) => json("/rest/v1/" + path, opts);

// ---------------------------------------------------------------- 登录
function saveSession(d) {
  session = { access_token: d.access_token, refresh_token: d.refresh_token,
              expires_at: Date.now() + (d.expires_in || 3600) * 1000, email: d.user ? d.user.email : session.email,
              uid: d.user ? d.user.id : session.uid };
  try { localStorage.setItem("cha.session", JSON.stringify(session)); } catch (e) { /* 无痕模式 */ }
}
async function refresh() {
  try {
    const d = await json("/auth/v1/token?grant_type=refresh_token",
      { method: "POST", noAuth: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token }) });
    saveSession(d);
    return true;
  } catch (e) { logout(); return false; }
}
function logout() {
  session = null; isUploader = false;
  try { localStorage.removeItem("cha.session"); } catch (e) { /* */ }
  setWho();
}
function showLogin(msg) {
  view(`<div class="card"><h2>登录</h2>
    <p class="muted">账号由仓库管理员开通。</p>
    <form id="login"><p><input type="email" name="email" placeholder="邮箱" autocomplete="username" required></p>
    <p><input type="password" name="pw" placeholder="密码" autocomplete="current-password" required></p>
    <button class="primary big" type="submit">登录</button></form>
    ${msg ? `<div class="msg bad">${esc(msg)}</div>` : ""}</div>`);
  document.getElementById("login").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    f.querySelector("button").disabled = true;
    try {
      const d = await json("/auth/v1/token?grant_type=password",
        { method: "POST", noAuth: true, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: f.email.value.trim(), password: f.pw.value }) });
      saveSession(d);
      await whoAmI();
      route();
    } catch (err) {
      showLogin(/invalid/i.test(err.message) ? "邮箱或密码不对" : err.message);
    }
  };
}
async function whoAmI() {
  const rows = await db(`app_admins?select=user_id&user_id=eq.${session.uid}`);
  isUploader = rows.length > 0;
  setWho();
}

// ---------------------------------------------------------------- 首页：查询 + 最近的车 + 上传
async function home() {
  view(`<div class="card"><form id="q" class="row"><input type="search" name="q" placeholder="Ref / 快递单号 / SSCC / 货柜号" autofocus>
      <button class="primary" type="submit">查询</button></form>
      <p class="muted">输入号码的一部分也可以（至少 4 位）。</p></div>
    ${isUploader ? `<div class="card"><h2>上传</h2>
      <button class="primary big" id="up-sheet">📷 拍照上传签字单</button>
      <button class="big" id="up-photo">📷 拍装车照片</button>
      <p class="muted">签字单：拍出库单（司机签过字的），软件读右上角二维码自动认出是哪一车。</p></div>` : ""}
    <div class="card"><h2>最近的车</h2><div id="runs" class="muted">加载中…</div></div>`);
  document.getElementById("q").onsubmit = (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q) location.hash = "#/q/" + encodeURIComponent(q);
  };
  if (isUploader) {
    document.getElementById("up-sheet").onclick = () => pick("cam", (files) => uploadSheet(files[0]));
    document.getElementById("up-photo").onclick = () => choosePhotoRun();
  }
  try {
    const runs = await db("runs?select=*&order=started_at.desc&limit=20");
    document.getElementById("runs").innerHTML = runs.length ? `<ul class="list runs">${runs.map(runLine).join("")}</ul>`
      : "还没有出库记录（电脑上的扫码打单联网后会自动上传）";
  } catch (e) { document.getElementById("runs").innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function runLine(r) {
  const conts = (r.containers || []).join("、");
  return `<li><a href="#/run/${encodeURIComponent(r.id)}"><b>${esc(truckName(r))}</b>
    <span class="muted"> · ${r.pieces} 件${r.dropship ? `（一件代发 ${r.dropship}）` : ""}${conts ? " · " + esc(conts) : ""}${r.ended_at ? "" : " · 进行中"}</span></a></li>`;
}

// ---------------------------------------------------------------- 查询结果
async function search(q) {
  view(`<p><a href="#/">← 返回</a></p><div class="card"><h2>查询：${esc(q)}</h2><div id="res" class="muted">查询中…</div></div>`);
  const box = document.getElementById("res");
  try {
    const rows = await db("rpc/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q }) });
    if (!rows.length) { box.innerHTML = "没有找到。请检查号码，或者这票还没导入 / 还没同步。"; return; }
    const runIds = [...new Set(rows.map((r) => r.run_id).filter(Boolean))];
    const runs = runIds.length ? await db(`runs?select=*&id=in.(${runIds.map((x) => `"${x}"`).join(",")})`) : [];
    const runOf = Object.fromEntries(runs.map((r) => [r.id, r]));
    const qq = q.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    const conts = [...new Set(rows.map((r) => r.container).filter((c) => c && c.toUpperCase() === qq))];
    let html = conts.map((c) => `<div class="msg ok">这是货柜号：<a href="#/c/${encodeURIComponent(c)}">查看货柜 ${esc(c)} 的出库情况 →</a></div>`).join("");
    const byRef = {};
    rows.forEach((r) => (byRef[r.ref + "|" + r.container] = byRef[r.ref + "|" + r.container] || []).push(r));
    html += `<ul class="list">${Object.values(byRef).slice(0, 60).map((ps) => refBlock(ps, runOf)).join("")}</ul>`;
    if (Object.keys(byRef).length > 60) html += `<p class="muted">结果太多，只显示前 60 票，请输入更完整的号码。</p>`;
    box.innerHTML = html;
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function refBlock(ps, runOf) {
  const p0 = ps[0];
  const out = ps.filter((p) => p.outbound_at).length;
  return `<li><div class="ref">${esc(p0.ref || p0.sscc)}</div>
    <div class="muted"><span class="tag">${esc(p0.channel)}</span>${p0.container ? `货柜 <a href="#/c/${encodeURIComponent(p0.container)}">${esc(p0.container)}</a> · ` : ""}
    ${p0.tracking ? "快递单号 " + esc(p0.tracking) + " · " : ""}已出库 ${out}/${p0.total || ps.length}${p0.goods ? " · " + esc(p0.goods) : ""}</div>
    <ul class="pieces">${ps.map((p) => pieceLine(p, runOf[p.run_id])).join("")}</ul></li>`;
}
function pieceLine(p, run) {
  const n = p.total ? `第 ${p.piece}/${p.total} 件` : "1 件";
  if (p.state === "已出库") {
    return `<li><span class="ok">● ${n} 已出库</span> ${fmt(p.outbound_at)}${run ? ` · <a href="#/run/${encodeURIComponent(run.id)}">${esc(truckName(run))}（签字单 / 照片）</a>` : ""}</li>`;
  }
  if (p.state === "盘点确认已出库") return `<li><span class="ok">● ${n} 盘点确认已出库</span>（没走系统出库，没有签字单）</li>`;
  if (p.state === "在库") return `<li><span class="warn">● ${n} 在仓库</span>（${p.printed_at ? "面单已贴 " + fmt(p.printed_at) : ""}）</li>`;
  return `<li><span class="muted">● ${n} ${esc(p.state || "还没打印面单")}</span></li>`;
}

// ---------------------------------------------------------------- 一车：签字单、照片、装了什么
async function runPage(id) {
  view(`<p><a href="#/">← 返回</a></p><div id="run" class="card muted">加载中…</div>`);
  const box = document.getElementById("run");
  try {
    const [runs, pieces, files, drops] = await Promise.all([
      db(`runs?select=*&id=eq.${encodeURIComponent(id)}`),
      db(`pieces?select=ref,container,piece,total,channel&run_id=eq.${encodeURIComponent(id)}&order=container,ref,piece`),
      db(`files?select=*&run_id=eq.${encodeURIComponent(id)}&order=kind,page,uploaded_at`),
      db(`dropship?select=code&run_id=eq.${encodeURIComponent(id)}`)]);
    const r = runs[0];
    if (!r) { box.innerHTML = "没有这一车"; return; }
    const sheets = files.filter((f) => f.kind === "sheet");
    const photos = files.filter((f) => f.kind === "photo");
    const urls = await signed(files.map((f) => f.path));
    const pagesTotal = Math.max(0, ...sheets.map((s) => s.pages || 0));
    const have = new Set(sheets.map((s) => s.page));
    const missing = [];
    for (let i = 1; i <= pagesTotal; i++) if (!have.has(i)) missing.push(i);
    const byCont = {};
    pieces.forEach((p) => { const c = p.container || "（没有柜号）"; (byCont[c] = byCont[c] || new Set()).add(p.ref); });
    const contCount = {};
    pieces.forEach((p) => { const c = p.container || "（没有柜号）"; contCount[c] = (contCount[c] || 0) + 1; });
    box.className = "card";
    box.innerHTML = `<h2>${esc(truckName(r))}</h2>
      <div class="stats"><div><b>${r.pieces}</b><span class="muted">件</span></div>
        <div><b>${r.dropship}</b><span class="muted">一件代发</span></div>
        <div><b>${Object.keys(byCont).length}</b><span class="muted">个货柜</span></div></div>
      <p class="muted">${fmt(r.started_at, true)}${r.ended_at ? " – " + fmt(r.ended_at).slice(6) : " · 进行中"}</p>
      <h3>签字单</h3>
      ${sheets.length ? "" : `<p class="warn">还没有上传签字单</p>`}
      ${missing.length ? `<div class="msg warn">出库单共 ${pagesTotal} 页，还缺第 ${missing.join("、")} 页</div>` : ""}
      <div class="grid">${sheets.map((s) => thumb(urls[s.path], `第 ${s.page || "?"}/${s.pages || "?"} 页 · ${fmt(s.uploaded_at)}`)).join("")}</div>
      <h3>装车照片</h3>
      ${photos.length ? `<div class="grid">${photos.map((s) => thumb(urls[s.path], fmt(s.uploaded_at))).join("")}</div>` : `<p class="muted">没有照片</p>`}
      ${isUploader ? `<p class="row"><button id="add-sheet">📷 上传签字单</button><button id="add-photo">📷 拍装车照片</button></p>` : ""}
      <h3>这一车装的货</h3>
      <ul class="list">${Object.entries(byCont).map(([c, refs]) => `<li><b>${c === "（没有柜号）" ? esc(c) : `<a href="#/c/${encodeURIComponent(c)}">货柜 ${esc(c)}</a>`}</b>
        <span class="muted"> · ${refs.size} 票 ${contCount[c]} 件</span><div class="muted">${[...refs].map(esc).join("　")}</div></li>`).join("")}
        ${drops.length ? `<li><b>一件代发</b> <span class="muted">· ${drops.length} 件</span></li>` : ""}</ul>`;
    if (isUploader) {
      document.getElementById("add-sheet").onclick = () => pick("cam", (fs) => uploadSheet(fs[0], r));
      document.getElementById("add-photo").onclick = () => pick("cam-multi", (fs) => uploadPhotos(fs, r));
    }
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function thumb(url, cap) {
  return url ? `<div><a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" loading="lazy" alt=""></a><div class="cap">${esc(cap)}</div></div>` : "";
}
async function signed(paths) {
  if (!paths.length) return {};
  const res = await json("/storage/v1/object/sign/files", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 3600, paths }) });
  const out = {};
  res.forEach((x) => { if (x.signedURL) out[x.path] = SERVER + "/storage/v1" + x.signedURL; });
  return out;
}

// ---------------------------------------------------------------- 一个货柜：分几车走的、还剩几件
async function containerPage(c) {
  view(`<p><a href="#/">← 返回</a></p><div id="cont" class="card muted">加载中…</div>`);
  const box = document.getElementById("cont");
  try {
    const ps = await db(`pieces?select=ref,piece,total,state,run_id,outbound_at,channel&container=eq.${encodeURIComponent(c)}&order=ref,piece&limit=5000`);
    const runIds = [...new Set(ps.map((p) => p.run_id).filter(Boolean))];
    const runs = runIds.length ? await db(`runs?select=*&id=in.(${runIds.map((x) => `"${x}"`).join(",")})&order=started_at`) : [];
    const shipped = ps.filter((p) => p.state === "已出库" || p.state === "盘点确认已出库").length;
    const stock = ps.filter((p) => p.state === "在库");
    const stockTake = ps.filter((p) => p.state === "盘点确认已出库").length;
    box.className = "card";
    box.innerHTML = `<h2>货柜 ${esc(c)}</h2>
      <div class="stats"><div><b>${ps.length}</b><span class="muted">件</span></div><div><b class="ok">${shipped}</b><span class="muted">已出库</span></div>
      <div><b class="${stock.length ? "warn" : ""}">${ps.length - shipped}</b><span class="muted">没出库</span></div></div>
      <h3>分 ${runs.length} 车走的</h3>
      <ul class="list runs">${runs.map((r) => `<li><a href="#/run/${encodeURIComponent(r.id)}"><b>${esc(truckName(r))}</b>
        <span class="muted"> · 这个货柜 ${ps.filter((p) => p.run_id === r.id).length} 件</span></a></li>`).join("") || "<li class='muted'>还没有出库</li>"}
        ${stockTake ? `<li class="muted">盘点确认已出库 ${stockTake} 件（没走系统出库）</li>` : ""}</ul>
      ${stock.length ? `<h3>还在仓库（${stock.length} 件）</h3><div class="muted">${[...new Set(stock.map((p) => p.ref))].map(esc).join("　")}</div>` : ""}`;
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}

// ---------------------------------------------------------------- 拍照上传
function pick(inputId, cb) {
  const el = document.getElementById(inputId);
  el.value = "";
  el.onchange = () => { if (el.files && el.files.length) cb([...el.files]); };
  el.click();
}
async function loadBitmap(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) {
    return await new Promise((ok, bad) => {
      const img = new Image();
      img.onload = () => ok(img); img.onerror = () => bad(new Error("读不出这张照片"));
      img.src = URL.createObjectURL(file);
    });
  }
}
function toCanvas(bmp, maxSide, crop) {
  const [sx, sy, sw, sh] = crop || [0, 0, bmp.width, bmp.height];
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const cv = document.createElement("canvas");
  cv.width = Math.round(sw * k); cv.height = Math.round(sh * k);
  cv.getContext("2d").drawImage(bmp, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return cv;
}
function readQR(bmp) {
  // 先看整张；读不出再分别看四个角（二维码在出库单右上角，照片可能拍歪、倒着）
  const W = bmp.width, H = bmp.height;
  const tries = [null, [W * .45, 0, W * .55, H * .55], [0, H * .45, W * .55, H * .55], [0, 0, W * .55, H * .55], [W * .45, H * .45, W * .55, H * .55]];
  for (const crop of tries) {
    for (const side of crop ? [1400, 900] : [1600, 2400]) {
      const cv = toCanvas(bmp, side, crop && crop.map(Math.round));
      const data = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height);
      const hit = window.jsQR(data.data, cv.width, cv.height, { inversionAttempts: "dontInvert" });
      if (hit && hit.data) return hit.data;
    }
  }
  return null;
}
function parseQR(text) {
  const p = (text || "").trim().split("|");
  if (p.length !== 4 || p[0] !== QR_PREFIX) return null;
  const [page, pages] = p[3].split("/").map(Number);
  if (!page || !pages) return null;
  return { local_id: Number(p[1]), started_local: p[2], page, pages };
}
async function compress(bmp, maxSide) {
  const cv = toCanvas(bmp, maxSide);
  return await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.8));
}
async function putFile(runId, kind, blob, page, pages) {
  const name = `${runId.replace(/[^0-9A-Za-z_-]/g, "_")}/${kind}${page ? "-p" + page : ""}-${Date.now()}.jpg`;
  const res = await call("/storage/v1/object/files/" + name, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob, timeout: 120000 });
  if (!res.ok) throw new Error("上传失败：" + (await res.text()).slice(0, 200));
  await db("files", { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ run_id: runId, kind, page: page || null, pages: pages || null, path: name }) });
}

async function uploadSheet(file, expectRun) {
  view(`<div class="card"><h2>签字单</h2><div id="st" class="muted">正在读出库单上的二维码…</div></div>`);
  const st = document.getElementById("st");
  try {
    const bmp = await loadBitmap(file);
    const preview = toCanvas(bmp, 900).toDataURL("image/jpeg", 0.7);
    const qr = parseQR(readQR(bmp));
    if (!qr) {
      st.innerHTML = `<div class="msg bad">没认出出库单右上角的二维码。</div>
        <p class="muted">请重拍：整张出库单拍进去、二维码清楚、不反光、别太斜。确认是我们软件打印的出库单。</p>
        <img class="preview" src="${preview}"><p class="row"><button class="primary" id="retry">重拍</button><a class="btn" href="#/">取消</a></p>`;
      document.getElementById("retry").onclick = () => pick("cam", (fs) => uploadSheet(fs[0], expectRun));
      return;
    }
    const runs = await db(`runs?select=*&local_id=eq.${qr.local_id}&started_local=eq.${encodeURIComponent(qr.started_local)}`);
    const run = runs[0];
    if (!run) {
      st.innerHTML = `<div class="msg warn">这张出库单（${esc(qr.started_local.replace("T", " ").slice(0, 16))} 那一车）的数据还没传到线上。</div>
        <p class="muted">电脑上的扫码打单联网后会自动上传，过几分钟再拍。</p><a class="btn" href="#/">返回</a>`;
      return;
    }
    if (expectRun && expectRun.id !== run.id) {
      st.innerHTML = `<div class="msg bad">这张是 ${esc(truckName(run))} 的出库单，不是 ${esc(truckName(expectRun))} 的。</div>
        <p class="row"><button id="go">传到 ${esc(truckName(run))}</button><a class="btn" href="#/run/${encodeURIComponent(expectRun.id)}">取消</a></p>`;
      document.getElementById("go").onclick = () => confirmSheet(bmp, preview, qr, run, st);
      return;
    }
    confirmSheet(bmp, preview, qr, run, st);
  } catch (e) { st.innerHTML = `<div class="msg bad">${esc(e.message)}</div><a class="btn" href="#/">返回</a>`; }
}
async function confirmSheet(bmp, preview, qr, run, st) {
  const old = await db(`files?select=id,page&run_id=eq.${encodeURIComponent(run.id)}&kind=eq.sheet`);
  const dup = old.filter((f) => f.page === qr.page);
  st.innerHTML = `<div class="msg ok">认出来了：<b>${esc(truckName(run))}</b>，出库单第 ${qr.page}/${qr.pages} 页，${run.pieces} 件</div>
    ${dup.length ? `<div class="msg warn">这一页已经传过 ${dup.length} 张。可以替换，也可以再加一张。</div>` : ""}
    <img class="preview" src="${preview}">
    <p class="row">${dup.length ? `<button class="primary" id="replace">替换</button><button id="add">再加一张</button>` : `<button class="primary" id="add">上传</button>`}
    <a class="btn" href="#/">取消</a></p>`;
  const go = async (replace) => {
    st.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await putFile(run.id, "sheet", await compress(bmp, 2200), qr.page, qr.pages);
      if (replace) for (const f of dup) await db(`files?id=eq.${f.id}`, { method: "DELETE" });
      const now = await db(`files?select=page&run_id=eq.${encodeURIComponent(run.id)}&kind=eq.sheet`);
      const have = new Set(now.map((f) => f.page));
      const miss = [];
      for (let i = 1; i <= qr.pages; i++) if (!have.has(i)) miss.push(i);
      st.innerHTML = `<div class="msg ok">已上传：${esc(truckName(run))} 第 ${qr.page}/${qr.pages} 页</div>
        ${miss.length ? `<div class="msg warn">这车的出库单还缺第 ${miss.join("、")} 页</div>` : `<div class="msg ok">这车的出库单 ${qr.pages} 页都齐了</div>`}
        <p class="row">${miss.length ? `<button class="primary" id="next">拍下一页</button>` : ""}<a class="btn" href="#/run/${encodeURIComponent(run.id)}">查看这一车</a></p>`;
      const nx = document.getElementById("next");
      if (nx) nx.onclick = () => pick("cam", (fs) => uploadSheet(fs[0]));
    } catch (e) {
      st.insertAdjacentHTML("beforeend", `<div class="msg bad">${esc(e.message)}</div>`);
      st.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
  };
  const a = document.getElementById("add"), r = document.getElementById("replace");
  if (a) a.onclick = () => go(false);
  if (r) r.onclick = () => go(true);
}

async function choosePhotoRun() {
  view(`<p><a href="#/">← 返回</a></p><div class="card"><h2>装车照片：选是哪一车</h2><div id="pr" class="muted">加载中…</div></div>`);
  const box = document.getElementById("pr");
  try {
    const runs = await db("runs?select=*&order=started_at.desc&limit=15");
    box.innerHTML = runs.length ? `<ul class="list runs">${runs.map((r) => `<li><a href="#" data-id="${esc(r.id)}"><b>${esc(truckName(r))}</b>
      <span class="muted"> · ${r.pieces} 件${(r.containers || []).length ? " · " + esc(r.containers.join("、")) : ""}</span></a></li>`).join("")}</ul>` : "还没有车次";
    box.querySelectorAll("a[data-id]").forEach((a) => (a.onclick = (e) => {
      e.preventDefault();
      const run = runs.find((r) => r.id === a.dataset.id);
      pick("cam-multi", (fs) => uploadPhotos(fs, run));
    }));
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
async function uploadPhotos(files, run) {
  view(`<div class="card"><h2>装车照片 · ${esc(truckName(run))}</h2><div id="ph" class="muted"></div></div>`);
  const box = document.getElementById("ph");
  let ok = 0;
  for (let i = 0; i < files.length; i++) {
    box.textContent = `正在上传第 ${i + 1}/${files.length} 张…`;
    try { await putFile(run.id, "photo", await compress(await loadBitmap(files[i]), 1600)); ok++; }
    catch (e) { box.insertAdjacentHTML("afterend", `<div class="msg bad">第 ${i + 1} 张：${esc(e.message)}</div>`); }
  }
  box.innerHTML = `<div class="msg ok">已上传 ${ok} 张</div><p class="row"><button class="primary" id="more">再拍</button>
    <a class="btn" href="#/run/${encodeURIComponent(run.id)}">查看这一车</a></p>`;
  document.getElementById("more").onclick = () => pick("cam-multi", (fs) => uploadPhotos(fs, run));
}

// ---------------------------------------------------------------- 路由
async function route() {
  const h = decodeURIComponent(location.hash.slice(1) || "/");
  if (h === "/logout") { logout(); location.hash = "#/"; return; }
  if (!session) { showLogin(); return; }
  if (session.expires_at < Date.now() + 60000 && !(await refresh())) { showLogin("登录已过期，请重新登录"); return; }
  if (h.startsWith("/q/")) return search(h.slice(3));
  if (h.startsWith("/run/")) return runPage(h.slice(5));
  if (h.startsWith("/c/")) return containerPage(h.slice(3));
  return home();
}
window.addEventListener("hashchange", route);
(async () => {
  try { session = JSON.parse(localStorage.getItem("cha.session") || "null"); } catch (e) { session = null; }
  if (session) {
    try { await whoAmI(); } catch (e) { if (!(await refresh())) session = null; else await whoAmI().catch(() => {}); }
  }
  setWho();
  route();
})();

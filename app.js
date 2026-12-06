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
let myStatus = "pending";     // pending 待批准 / approved 已批准 / disabled 已停用
let pendingCount = 0;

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
    ? `${isUploader ? `<a href="#/users">账号管理${pendingCount ? ` <span class="pill">${pendingCount}</span>` : ""}</a> · <a href="#/log">访问记录</a> · ` : ""}${esc(session.email)} · <a href="#/logout">退出</a>` : "";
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
// 查数据走服务器端函数：服务器先记一条访问记录，再给数据
const rpc = (fn, args = {}) => db("rpc/" + fn, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) });
const logEvent = (action, target = "", detail = "") => rpc("log_event", { p_action: action, p_target: target, p_detail: detail }).catch(() => {});

// 导出 Excel（CSV，Excel 直接打开；长号码写成 ="…"，不会变成科学计数法）
function exportCsv(name, head, rows, what) {
  const cell = (v) => {
    v = v == null ? "" : String(v);
    if (/^\d{7,}$/.test(v) || /^0\d+/.test(v)) return `="${v}"`;
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const csv = "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = name.replace(/[\\/:*?"<>|]/g, "_") + ".csv";
  document.body.appendChild(a); a.click(); a.remove();
  logEvent("export", what, `${rows.length} 行`);
}
const exportBtn = (id) => `<button class="small-btn" id="${id}">⬇ 导出 Excel</button>`;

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
    <p class="muted">还没有账号？<a href="#/signup">注册新账号</a>，管理员批准后就能查询。</p>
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
      logEvent("login");
      route();
    } catch (err) {
      showLogin(/invalid/i.test(err.message) ? "邮箱或密码不对" : err.message);
    }
  };
}
async function whoAmI() {
  const st = await rpc("my_status");
  isUploader = !!st.uploader;
  myStatus = st.status;
  pendingCount = st.pending || 0;
  setWho();
}

// ---------------------------------------------------------------- 显示用的小部件
const CH = (c) => `<span class="ch ch-${esc((c || "").toLowerCase())}">${esc(c || "—")}</span>`;
const dayTime = (r) => {
  const s = r.started_local || "";
  return `${s.slice(5, 7)}-${s.slice(8, 10)} ${s.slice(11, 16)}`;
};
const span = (a, b) => {
  const x = fmt(a), y = fmt(b);
  return !x ? "" : (!y || y === x ? x : `${x} – ${y.slice(6)}`);
};
// 表头以 # 结尾 = 数字列（右对齐）
const table = (head, rows, cls = "") => `<div class="tw"><table class="tbl ${cls}"><thead><tr>${head.map((h) =>
  h.endsWith("#") ? `<th class="num">${h.slice(0, -1)}</th>` : `<th>${h}</th>`).join("")}</tr></thead>
  <tbody>${rows.join("")}</tbody></table></div>`;
function sheetBadge(r) {
  if (!r.sheet_pages) return `<span class="badge warn">未上传</span>`;
  return r.sheet_have >= r.sheet_pages ? `<span class="badge ok">✓ ${r.sheet_pages} 页</span>`
    : `<span class="badge warn">缺 ${r.sheet_pages - r.sheet_have} 页</span>`;
}

// ---------------------------------------------------------------- 首页：查询 + 最近的车 + 上传
async function home() {
  view(`<section class="card search">
      <form id="q" class="row"><input type="search" name="q" placeholder="输入 Ref、快递单号、SSCC 或货柜号" autofocus>
      <button class="primary" type="submit">查询</button></form>
      <p class="hint">号码输入一部分也可以（至少 4 位）</p></section>
    ${isUploader ? `<section class="card">
      <div class="two"><button class="primary big" id="up-sheet">📷 拍照上传签字单</button>
      <button class="big" id="up-photo">📷 拍装车照片</button></div>
      <p class="hint">签字单：拍司机签过字的出库单，软件读右上角二维码，自动认出是哪一车。</p></section>` : ""}
    <section class="card"><h2>最近的车</h2><div id="runs" class="hint">加载中…</div></section>`);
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
    const runs = await rpc("recent_runs", { lim: 30 });
    document.getElementById("runs").innerHTML = runs.length ? table(["出库时间", "渠道", "件数#", "货柜", "签字单"],
      runs.map((r) => `<tr class="link" data-href="#/run/${encodeURIComponent(r.id)}">
        <td class="nowrap"><b>${esc(dayTime(r))}</b>${r.ended_at ? "" : ` <span class="badge blue">装车中</span>`}</td>
        <td>${CH(r.channel)}</td><td class="num">${r.pieces}${r.dropship ? `<div class="sub">代发 ${r.dropship}</div>` : ""}</td>
        <td class="conts">${(r.containers || []).map(esc).join("<br>") || "—"}</td>
        <td>${sheetBadge(r)}</td></tr>`), "runs")
      : "还没有出库记录（电脑上的扫码打单联网后会自动上传）";
    clickRows();
  } catch (e) { document.getElementById("runs").innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function clickRows() {
  document.querySelectorAll("tr.link").forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));
}

// ---------------------------------------------------------------- 查询结果：一票一张卡片
async function search(q) {
  view(`<p class="back"><a href="#/">← 返回</a></p><h1>查询「${esc(q)}」</h1><div id="res" class="hint">查询中…</div>`);
  const box = document.getElementById("res");
  try {
    const res = await rpc("lookup", { q });
    const rows = res.pieces || [];
    if (!rows.length) { box.innerHTML = `<section class="card">没有找到。请检查号码，或者这票还没导入 / 还没同步。</section>`; return; }
    const runs = res.runs || [];
    const runOf = Object.fromEntries(runs.map((r) => [r.id, r]));
    const qq = q.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    const conts = [...new Set(rows.map((r) => r.container).filter((c) => c && c.toUpperCase() === qq))];
    const byRef = {};
    rows.forEach((r) => (byRef[r.ref + "|" + r.container] = byRef[r.ref + "|" + r.container] || []).push(r));
    const groups = Object.values(byRef);
    box.innerHTML = conts.map((c) => `<a class="card go" href="#/c/${encodeURIComponent(c)}">这是货柜号：查看 <b>货柜 ${esc(c)}</b> 的出库情况 →</a>`).join("")
      + `<div class="bar2"><span class="hint">找到 ${groups.length} 票 ${rows.length} 件${groups.length > 60 ? "，只显示前 60 票，请输入更完整的号码" : ""}</span>${exportBtn("exp")}</div>`
      + groups.slice(0, 60).map((ps) => refCard(ps, runOf)).join("");
    document.getElementById("exp").onclick = () => exportCsv(`查询_${q}`, ["Ref", "货柜", "渠道", "快递单号", "件号", "总件数", "状态", "出库时间", "哪一车", "货物"],
      rows.map((p) => [p.ref, p.container, p.channel, p.tracking, p.piece, p.total, p.state, fmt(p.outbound_at, true),
        runOf[p.run_id] ? `${runOf[p.run_id].started_local.replace("T", " ").slice(0, 16)} ${runOf[p.run_id].channel || ""}` : "", p.goods]), `查询 ${q}`);
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function refCard(ps, runOf) {
  const p0 = ps[0];
  const total = p0.total || ps.length;
  const out = ps.filter((p) => p.state === "已出库" || p.state === "盘点确认已出库").length;
  const status = out >= total ? `<span class="badge ok">全部出库 ${out}/${total}</span>`
    : out ? `<span class="badge warn">已出库 ${out}/${total}</span>` : `<span class="badge">在仓库 / 未出库</span>`;
  const meta = [p0.container && `货柜 <a href="#/c/${encodeURIComponent(p0.container)}">${esc(p0.container)}</a>`,
    p0.tracking && `快递单号 <span class="mono">${esc(p0.tracking)}</span>`, p0.goods && esc(p0.goods)].filter(Boolean);
  return `<section class="card">
    <div class="head"><div><div class="ref">${esc(p0.ref || p0.sscc)}</div><div class="meta">${meta.join("<span class='dot'>·</span>")}</div></div>
      <div class="right">${CH(p0.channel)}${status}</div></div>
    ${table(["件#", "状态", "时间", "哪一车"], ps.map((p) => pieceRow(p, runOf[p.run_id])), "pieces")}</section>`;
}
function pieceRow(p, run) {
  const n = p.total ? `${p.piece}/${p.total}` : "1";
  const st = { "已出库": `<span class="ok">● 已出库</span>`, "盘点确认已出库": `<span class="ok">● 盘点确认出库</span>`,
    "在库": `<span class="warn">● 在仓库</span>`, "未打印": `<span class="muted">● 未打印面单</span>` }[p.state] || esc(p.state);
  const when = p.outbound_at ? fmt(p.outbound_at) : (p.printed_at ? `贴单 ${fmt(p.printed_at)}` : "");
  const truck = run ? `<a href="#/run/${encodeURIComponent(run.id)}">${esc(dayTime(run))} ${esc(run.channel || "")} 车 →</a>`
    : (p.state === "盘点确认已出库" ? `<span class="muted">没走系统出库，无签字单</span>` : "");
  return `<tr><td class="num">${n}</td><td class="nowrap">${st}</td><td class="nowrap">${when}</td><td>${truck}</td></tr>`;
}

// ---------------------------------------------------------------- 一车
async function runPage(id) {
  view(`<p class="back"><a href="#/">← 返回</a></p><div id="run" class="hint">加载中…</div>`);
  const box = document.getElementById("run");
  try {
    const d = await rpc("get_run", { p_id: id });
    if (!d) { box.innerHTML = `<section class="card">没有这一车</section>`; return; }
    const r = d.run, pieces = d.pieces || [], files = d.files || [], drops = d.dropship || [];
    const sheets = files.filter((f) => f.kind === "sheet");
    const photos = files.filter((f) => f.kind === "photo");
    const urls = await signed(files.map((f) => f.path));
    const pagesTotal = Math.max(0, ...sheets.map((s) => s.pages || 0));
    const have = new Set(sheets.map((s) => s.page));
    const missing = [];
    for (let i = 1; i <= pagesTotal; i++) if (!have.has(i)) missing.push(i);
    // 按货柜 → 按票
    const conts = {};
    pieces.forEach((p) => {
      const c = p.container || "（没有柜号）";
      const t = ((conts[c] = conts[c] || {})[p.ref] = conts[c][p.ref] || { ref: p.ref, total: p.total, tracking: p.tracking, pcs: [], first: p.outbound_at, last: p.outbound_at });
      t.pcs.push(p.piece);
      if (p.outbound_at && (!t.first || p.outbound_at < t.first)) t.first = p.outbound_at;
      if (p.outbound_at && (!t.last || p.outbound_at > t.last)) t.last = p.outbound_at;
    });
    const contList = Object.entries(conts);
    const sheetState = !sheets.length ? `<span class="badge warn">还没有上传签字单</span>`
      : missing.length ? `<span class="badge warn">共 ${pagesTotal} 页，缺第 ${missing.join("、")} 页</span>` : `<span class="badge ok">✓ ${pagesTotal} 页齐全</span>`;
    box.innerHTML = `<section class="card">
        <div class="head"><div><h1 class="nomargin">${esc(dayTime(r))} 出库</h1>
          <div class="meta">${fmt(r.started_at, true)}${r.ended_at ? " – " + fmt(r.ended_at).slice(6) : " · 还在装车"}</div></div>
          <div class="right">${CH(r.channel)}</div></div>
        <div class="stats"><div><b>${r.pieces}</b><span>件</span></div><div><b>${contList.length}</b><span>个货柜</span></div>
          <div><b>${r.dropship}</b><span>一件代发</span></div></div></section>
      <section class="card"><div class="head"><h2 class="nomargin">签字单</h2><div class="right">${sheetState}</div></div>
        ${sheets.length ? `<div class="grid">${sheets.map((s) => thumb(urls[s.path], `第 ${s.page || "?"}/${s.pages || "?"} 页 · ${fmt(s.uploaded_at)}`, `签字单第 ${s.page}/${s.pages} 页`)).join("")}</div>` : ""}
        ${isUploader ? `<p><button id="add-sheet">📷 上传签字单</button></p>` : ""}</section>
      <section class="card"><div class="head"><h2 class="nomargin">装车照片</h2><div class="right"><span class="hint">${photos.length} 张</span></div></div>
        ${photos.length ? `<div class="grid">${photos.map((s) => thumb(urls[s.path], fmt(s.uploaded_at), "装车照片")).join("")}</div>` : `<p class="hint">没有照片</p>`}
        ${isUploader ? `<p><button id="add-photo">📷 拍装车照片</button></p>` : ""}</section>
      <section class="card"><div class="head"><h2 class="nomargin">装的货</h2><div class="right">${exportBtn("exp")}</div></div>
        ${contList.map(([c, refs], i) => {
          const list = Object.values(refs);
          const n = list.reduce((a, t) => a + t.pcs.length, 0);
          return `<details class="cont"${i === 0 && contList.length <= 3 ? " open" : ""}><summary>
              <span class="ctitle">${c === "（没有柜号）" ? esc(c) : "货柜 " + esc(c)}</span>
              <span class="hint">${list.length} 票 · ${n} 件</span>
              ${c === "（没有柜号）" ? "" : `<a class="small" href="#/c/${encodeURIComponent(c)}" onclick="event.stopPropagation()">货柜情况 →</a>`}</summary>
            ${table(["Ref", "本车件数#", "快递单号", "出库时间"], list.map((t) => `<tr><td class="ref-sm">${esc(t.ref)}</td>
              <td class="num">${t.pcs.length}${t.total ? `<span class="hint">/${t.total}</span>` : ""}${t.total && t.pcs.length < t.total ? `<div class="sub">第 ${t.pcs.join("、")} 件</div>` : ""}</td>
              <td class="mono">${esc(t.tracking || "—")}</td><td class="nowrap">${esc(span(t.first, t.last))}</td></tr>`))}</details>`;
        }).join("")}
        ${drops.length ? `<details class="cont"><summary><span class="ctitle">一件代发</span><span class="hint">${drops.length} 件</span></summary>
          ${table(["面单条码（SSCC）", "时间"], drops.map((d) => `<tr><td class="mono">${esc(d.code)}</td><td class="nowrap">${fmt(d.at)}</td></tr>`))}</details>` : ""}
      </section>`;
    document.getElementById("exp").onclick = () => exportCsv(`${r.channel || ""}出库_${r.started_local.replace(/[-:]/g, "").replace("T", "_").slice(0, 13)}`,
      ["货柜", "Ref", "件号", "总件数", "快递单号", "出库时间"],
      pieces.map((p) => [p.container, p.ref, p.piece, p.total, p.tracking, fmt(p.outbound_at, true)])
        .concat(drops.map((x) => ["一件代发", "", "", "", x.code, fmt(x.at, true)])), `一车 ${dayTime(r)} ${r.channel || ""}`);
    box.querySelectorAll("a[data-sheet]").forEach((a) => a.addEventListener("click", () => logEvent("sheet", id, a.dataset.sheet)));
    if (isUploader) {
      document.getElementById("add-sheet").onclick = () => pick("cam", (fs) => uploadSheet(fs[0], r));
      document.getElementById("add-photo").onclick = () => pick("cam-multi", (fs) => uploadPhotos(fs, r));
    }
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
function thumb(url, cap, what = "") {
  return url ? `<figure><a href="${esc(url)}" target="_blank" rel="noopener" data-sheet="${esc(what)}"><img src="${esc(url)}" loading="lazy" alt=""></a><figcaption>${esc(cap)}</figcaption></figure>` : "";
}
async function signed(paths) {
  if (!paths.length) return {};
  const res = await json("/storage/v1/object/sign/files", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 3600, paths }) });
  const out = {};
  res.forEach((x) => { if (x.signedURL) out[x.path] = SERVER + "/storage/v1" + x.signedURL; });
  return out;
}

// ---------------------------------------------------------------- 一个货柜：分几车走的、还剩哪些
async function containerPage(c) {
  view(`<p class="back"><a href="#/">← 返回</a></p><div id="cont" class="hint">加载中…</div>`);
  const box = document.getElementById("cont");
  try {
    const d = await rpc("get_container", { p_c: c });
    const ps = (d && d.pieces) || [], runs = (d && d.runs) || [];
    const shipped = ps.filter((p) => p.state === "已出库" || p.state === "盘点确认已出库").length;
    const stockTake = ps.filter((p) => p.state === "盘点确认已出库").length;
    const left = ps.filter((p) => p.state === "在库" || p.state === "未打印");
    const leftRefs = {};
    left.forEach((p) => ((leftRefs[p.ref] = leftRefs[p.ref] || { ref: p.ref, total: p.total, tracking: p.tracking, ch: p.channel, pcs: [], printed: true }).pcs.push(p.piece),
      p.state === "未打印" && (leftRefs[p.ref].printed = false)));
    box.innerHTML = `<section class="card"><div class="head"><h1 class="nomargin">货柜 ${esc(c)}</h1><div class="right">${exportBtn("exp")}</div></div>
        <div class="stats"><div><b>${ps.length}</b><span>件</span></div><div><b class="ok">${shipped}</b><span>已出库</span></div>
        <div><b class="${left.length ? "warn" : ""}">${left.length}</b><span>还没出库</span></div><div><b>${runs.length}</b><span>车</span></div></div></section>
      <section class="card"><h2>分几车走的</h2>
        ${runs.length ? table(["出库时间", "渠道", "本柜件数#", "这车共#", "签字单"], runs.map((r) => `<tr class="link" data-href="#/run/${encodeURIComponent(r.id)}">
          <td class="nowrap"><b>${esc(dayTime(r))}</b></td><td>${CH(r.channel)}</td><td class="num">${ps.filter((p) => p.run_id === r.id).length}</td>
          <td class="num">${r.pieces}</td><td>${sheetBadge(r)}</td></tr>`)) : `<p class="hint">还没有出库</p>`}
        ${stockTake ? `<p class="hint">另有 ${stockTake} 件“盘点确认已出库”（没走系统出库，没有签字单）</p>` : ""}</section>
      ${left.length ? `<section class="card"><h2>还在仓库 / 没出库（${Object.keys(leftRefs).length} 票 ${left.length} 件）</h2>
        ${table(["Ref", "渠道", "件#", "快递单号", "状态"], Object.values(leftRefs).map((t) => `<tr><td class="ref-sm">${esc(t.ref)}</td><td>${CH(t.ch)}</td>
          <td class="num">${t.total ? t.pcs.join("、") + `<span class="hint">/${t.total}</span>` : t.pcs.length}</td><td class="mono">${esc(t.tracking || "—")}</td>
          <td>${t.printed ? `<span class="warn">在仓库</span>` : `<span class="muted">未打印面单</span>`}</td></tr>`))}</section>` : ""}`;
    const runOf = Object.fromEntries(runs.map((r) => [r.id, r]));
    document.getElementById("exp").onclick = () => exportCsv(`货柜_${c}`, ["货柜", "Ref", "渠道", "快递单号", "件号", "总件数", "状态", "出库时间", "哪一车"],
      ps.map((p) => [c, p.ref, p.channel, p.tracking, p.piece, p.total, p.state, fmt(p.outbound_at, true),
        runOf[p.run_id] ? `${runOf[p.run_id].started_local.replace("T", " ").slice(0, 16)} ${runOf[p.run_id].channel || ""}` : ""]), `货柜 ${c}`);
    clickRows();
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

// ---------------------------------------------------------------- 注册（同事自己注册，管理员批准后才能看）
function showSignup(msg) {
  view(`<div class="card"><h2>注册新账号</h2>
    <p class="muted">注册后请在微信里告诉管理员，批准后就能查询。</p>
    <form id="su"><p><input type="text" name="name" placeholder="姓名（管理员看得出是谁）" maxlength="40" required></p>
    <p><input type="email" name="email" placeholder="邮箱（以后用它登录）" autocomplete="username" required></p>
    <p><input type="password" name="pw" placeholder="密码（至少 8 位）" autocomplete="new-password" minlength="8" required></p>
    <p><input type="password" name="pw2" placeholder="再输一次密码" autocomplete="new-password" minlength="8" required></p>
    <button class="primary big" type="submit">注册</button></form>
    ${msg ? `<div class="msg bad">${esc(msg)}</div>` : ""}
    <p class="muted"><a href="#/">← 已有账号，去登录</a></p></div>`);
  document.getElementById("su").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.pw.value !== f.pw2.value) { showSignup("两次输入的密码不一样"); return; }
    f.querySelector("button").disabled = true;
    try {
      const d = await json("/auth/v1/signup", { method: "POST", noAuth: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: f.email.value.trim(), password: f.pw.value, data: { name: f.name.value.trim() } }) });
      if (d && d.access_token) { saveSession(d); await whoAmI(); }
      location.hash = "#/";
      route();
    } catch (err) {
      const m = err.message;
      showSignup(/already|registered|exists/i.test(m) ? "这个邮箱已经注册过了，请直接登录" : /password/i.test(m) ? "密码太简单，请换一个更长的" : m);
    }
  };
}
function showPending() {
  const disabled = myStatus === "disabled";
  view(`<div class="card"><h2>${disabled ? "账号已停用" : "已提交，等管理员批准"}</h2>
    <p>${disabled ? "这个账号已被管理员停用。如有疑问请联系管理员。"
      : `你的账号 <b>${esc(session.email)}</b> 已注册。请在微信里告诉管理员，批准后点下面的按钮就能查询。`}</p>
    ${disabled ? "" : `<button class="primary big" id="again">已经批准了？刷新</button>`}</div>`);
  const b = document.getElementById("again");
  if (b) b.onclick = async () => { await whoAmI(); route(); };
}

// ---------------------------------------------------------------- 账号管理（只有上传人）
const STATUS = { pending: "待批准", approved: "已批准", disabled: "已停用" };
async function usersPage() {
  view(`<p class="back"><a href="#/">← 返回</a></p><h1>账号管理</h1><div id="us" class="hint">加载中…</div>`);
  const box = document.getElementById("us");
  try {
    const users = await db("app_users?select=*&order=created_at.desc");
    const pend = users.filter((u) => u.status === "pending");
    const rest = users.filter((u) => u.status !== "pending");
    const row = (u) => `<tr><td><b>${esc(u.name || "—")}</b></td><td>${esc(u.email)}</td><td class="nowrap">${fmt(u.created_at, true)}</td>
      <td><span class="badge ${u.status === "approved" ? "ok" : u.status === "pending" ? "warn" : ""}">${STATUS[u.status]}</span></td>
      <td class="nowrap">${u.user_id === session.uid ? `<span class="hint">（你自己）</span>`
        : u.status === "pending" ? `<button class="small-btn primary" data-u="${u.user_id}" data-s="approved">批准</button> <button class="small-btn" data-u="${u.user_id}" data-s="rejected">拒绝</button>`
        : u.status === "approved" ? `<button class="small-btn" data-u="${u.user_id}" data-s="disabled">停用</button>`
        : `<button class="small-btn" data-u="${u.user_id}" data-s="approved">恢复</button>`}</td></tr>`;
    box.innerHTML = `<section class="card"><h2>待批准（${pend.length}）</h2>
        ${pend.length ? table(["姓名", "邮箱", "注册时间", "状态", ""], pend.map(row)) : `<p class="hint">没有新的申请</p>`}</section>
      <section class="card"><h2>所有账号（${rest.length}）</h2>${table(["姓名", "邮箱", "注册时间", "状态", ""], rest.map(row))}
        <p class="hint">停用后，这个人就不能再查询了（以后可以恢复）。拒绝 = 删掉这个注册。</p></section>`;
    box.querySelectorAll("button[data-u]").forEach((b) => (b.onclick = async () => {
      const u = users.find((x) => x.user_id === b.dataset.u);
      const act = { approved: "批准", rejected: "拒绝（删除注册）", disabled: "停用" }[b.dataset.s];
      if (!confirm(`${act}：${u.name || ""} ${u.email}？`)) return;
      b.disabled = true;
      try { await rpc("set_user_status", { p_user: b.dataset.u, p_status: b.dataset.s }); await whoAmI(); usersPage(); }
      catch (e) { alert(e.message); b.disabled = false; }
    }));
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}

// ---------------------------------------------------------------- 访问记录（只有上传人能看）
const ACTIONS = { login: "登录", search: "查询", run: "看一车", container: "看货柜", sheet: "看签字单 / 照片", export: "导出", account: "账号管理" };
async function logPage() {
  const today = new Date(), from = new Date(today.getTime() - 30 * 864e5);
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  view(`<p class="back"><a href="#/">← 返回</a></p><h1>访问记录</h1>
    <section class="card"><form id="f" class="filters">
      <label>从 <input type="date" name="from" value="${iso(from)}"></label>
      <label>到 <input type="date" name="to" value="${iso(today)}"></label>
      <label>人 <select name="who"><option value="">全部</option></select></label>
      <label>动作 <select name="act"><option value="">全部</option>${Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
      <button class="primary" type="submit">筛选</button></form></section>
    <section class="card"><div class="head"><div id="cnt" class="hint"></div><div class="right">${exportBtn("exp")}</div></div><div id="rows" class="hint">加载中…</div></section>`);
  const f = document.getElementById("f");
  let last = [];
  const load = async () => {
    const q = [`select=*`, `order=at.desc`, `limit=2000`,
      `at=gte.${new Date(f.from.value + "T00:00:00").toISOString()}`, `at=lte.${new Date(f.to.value + "T23:59:59").toISOString()}`];
    if (f.who.value) q.push(`email=eq.${encodeURIComponent(f.who.value)}`);
    if (f.act.value) q.push(`action=eq.${f.act.value}`);
    try {
      last = await db("access_log?" + q.join("&"));
      const emails = [...new Set(last.map((r) => r.email))].sort();
      if (f.who.options.length === 1) emails.forEach((e) => f.who.add(new Option(e, e)));
      document.getElementById("cnt").textContent = `${last.length} 条${last.length >= 2000 ? "（只显示最近 2000 条，请缩小范围）" : ""}`;
      document.getElementById("rows").innerHTML = last.length ? table(["时间", "人", "动作", "内容", "说明"], last.map((r) => `<tr>
        <td class="nowrap">${fmt(r.at, true)}</td><td>${esc(r.email)}</td><td class="nowrap">${esc(ACTIONS[r.action] || r.action)}</td>
        <td>${linkTarget(r)}</td><td class="hint">${esc(r.detail)}</td></tr>`)) : "这段时间没有记录";
    } catch (e) { document.getElementById("rows").innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
  };
  const linkTarget = (r) => r.action === "run" || r.action === "sheet" ? `<a href="#/run/${encodeURIComponent(r.target)}">${esc(r.action === "run" ? r.detail || r.target : r.target)}</a>`
    : r.action === "container" ? `<a href="#/c/${encodeURIComponent(r.target)}">货柜 ${esc(r.target)}</a>`
    : r.action === "search" ? `<a href="#/q/${encodeURIComponent(r.target)}">${esc(r.target)}</a>` : esc(r.target);
  f.onsubmit = (e) => { e.preventDefault(); load(); };
  document.getElementById("exp").onclick = () => exportCsv(`访问记录_${f.from.value}_${f.to.value}`, ["时间", "人", "动作", "内容", "说明"],
    last.map((r) => [fmt(r.at, true), r.email, ACTIONS[r.action] || r.action, r.target, r.detail]), "访问记录");
  load();
}

// ---------------------------------------------------------------- 路由
async function route() {
  const h = decodeURIComponent(location.hash.slice(1) || "/");
  if (h === "/logout") { logout(); location.hash = "#/"; return; }
  if (!session) { if (h === "/signup") showSignup(); else showLogin(); return; }
  if (session.expires_at < Date.now() + 60000 && !(await refresh())) { showLogin("登录已过期，请重新登录"); return; }
  if (!isUploader && myStatus !== "approved") return showPending();
  if (h === "/users" && isUploader) return usersPage();
  if (h.startsWith("/q/")) return search(h.slice(3));
  if (h.startsWith("/run/")) return runPage(h.slice(5));
  if (h.startsWith("/c/")) return containerPage(h.slice(3));
  if (h === "/log" && isUploader) return logPage();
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

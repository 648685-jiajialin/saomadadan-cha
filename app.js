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
let isSigner = false;         // 签字机（PDA）：首页是“待签字”（2026-12-09）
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
let navGen = 0;                                   // 每画一个新页面 +1：异步回来时页面已经换了，就不再动它
function view(html) { navGen++; $app.innerHTML = html; window.scrollTo(0, 0); }
function setWho() {
  document.getElementById("who").innerHTML = session
    ? `${isSigner || isUploader ? `<a href="#/load">装车拍照</a> · <a href="#/sign">待签字</a> · ` : ""}${isUploader ? `<a href="#/users">账号管理${pendingCount ? ` <span class="pill">${pendingCount}</span>` : ""}</a> · <a href="#/log">访问记录</a> · ` : ""}${esc(session.email)} · <a href="#/logout">退出</a>` : "";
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
  throw new Error(lastErr && lastErr.name === "AbortError" ? "连接超时" : "连不上服务器");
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
  session = null; isUploader = false; isSigner = false;
  try { localStorage.removeItem("cha.session"); } catch (e) { /* */ }
  setWho();
}
function showLogin(msg) {
  view(`<div class="card"><h2>登录</h2>
    <form id="login"><p><input type="email" name="email" placeholder="邮箱" autocomplete="username" required></p>
    <p><input type="password" name="pw" placeholder="密码" autocomplete="current-password" required></p>
    <button class="primary big" type="submit">登录</button></form>
    ${msg ? `<div class="msg bad">${esc(msg)}</div>` : ""}
    <p class="foot"><a href="#/signup">注册新账号</a></p></div>`);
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
  isSigner = !!st.signer;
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
      <form id="q" class="row"><input type="search" name="q" placeholder="Ref / 快递单号 / SSCC / 货柜号" autofocus>
      <button class="primary" type="submit">查询</button></form>
</section>
    ${isUploader ? `<section class="card">
      <div class="two"><button class="primary big" id="up-sheet">上传签字单</button>
      <button class="big" id="up-photo">上传装车照片</button></div></section>` : ""}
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
      : "暂无";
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
    if (!rows.length) { box.innerHTML = `<section class="card">没有找到</section>`; return; }
    const runs = res.runs || [];
    const runOf = Object.fromEntries(runs.map((r) => [r.id, r]));
    const qq = q.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    const conts = [...new Set(rows.map((r) => r.container).filter((c) => c && c.toUpperCase() === qq))];
    const byRef = {};
    const key = (r) => r.ref ? r.ref + "|" + r.container : "d|" + r.sscc;     // 无面单记录：按面单底部条码分
    rows.forEach((r) => (byRef[key(r)] = byRef[key(r)] || []).push(r));
    const groups = Object.values(byRef);
    box.innerHTML = conts.map((c) => `<a class="card go" href="#/c/${encodeURIComponent(c)}"><b>货柜 ${esc(c)}</b> →</a>`).join("")
      + `<div class="bar2"><span class="hint">找到 ${groups.length} 票 ${rows.length} 件${groups.length > 60 ? "（显示前 60 票）" : ""}</span>${exportBtn("exp")}</div>`
      + groups.slice(0, 60).map((ps) => refCard(ps, runOf)).join("");
    document.getElementById("exp").onclick = () => exportCsv(`查询_${q}`, ["Ref", "货柜", "渠道", "面单底部条码", "快递单号", "件号", "总件数", "状态", "出库时间", "哪一车", "货物"],
      rows.map((p) => [p.ref, p.container, p.channel, p.sscc, p.tracking, p.piece, p.total, p.state, fmt(p.outbound_at, true),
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
  const st = { "已出库": `<span class="ok">● 已出库</span>`, "盘点确认已出库": `<span class="ok">● 盘点出库</span>`,
    "在库": `<span class="warn">● 在仓库</span>`, "未打印": `<span class="muted">● 未打印</span>` }[p.state] || esc(p.state);
  const when = p.outbound_at ? fmt(p.outbound_at) : (p.printed_at ? `贴单 ${fmt(p.printed_at)}` : "");
  const truck = run ? `<a href="#/run/${encodeURIComponent(run.id)}">${esc(dayTime(run))} ${esc(run.channel || "")} 车 →</a>`
    + (p.row ? ` <a class="rowlink" href="#/run/${encodeURIComponent(run.id)}/row/${p.row.n}">第 ${p.row.n} 排照片</a>` : "")
    : "";
  return `<tr><td class="num">${n}</td><td class="nowrap">${st}</td><td class="nowrap">${when}</td><td>${truck}</td></tr>`;
}

// ---------------------------------------------------------------- 一车
async function runPage(id, rowN = 0) {
  view(`<p class="back"><a href="#/">← 返回</a></p><div id="run" class="hint">加载中…</div>`);
  const box = document.getElementById("run");
  try {
    const d = await rpc("get_run", { p_id: id });
    if (!d) { box.innerHTML = `<section class="card">没有这一车</section>`; return; }
    const r = d.run, pieces = d.pieces || [], files = d.files || [], drops = d.dropship || [];
    const sheets = files.filter((f) => f.kind === "sheet");
    const photos = files.filter((f) => f.kind === "photo");
    const rows = d.rows || [], open = d.open || [];
    const urls = await signed(files.map((f) => f.path).concat(rows.flatMap((x) => x.photos.map((p) => p.path))));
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
    const sheetState = !sheets.length ? `<span class="badge warn">未上传</span>`
      : missing.length ? `<span class="badge warn">缺第 ${missing.join("、")} 页</span>` : `<span class="badge ok">✓ ${pagesTotal} 页</span>`;
    box.innerHTML = `<section class="card">
        <div class="head"><div><h1 class="nomargin">${esc(dayTime(r))} 出库</h1>
          <div class="meta">${fmt(r.started_at, true)}${r.ended_at ? " – " + fmt(r.ended_at).slice(6) : " · 装车中"}</div></div>
          <div class="right">${CH(r.channel)}</div></div>
        <div class="stats"><div><b>${r.pieces}</b><span>件</span></div><div><b>${contList.length}</b><span>个货柜</span></div></div></section>
      <section class="card"><div class="head"><h2 class="nomargin">签字单</h2><div class="right">${sheetState}</div></div>
        ${sheets.length ? `<div class="grid">${sheets.map((s) => thumb(urls[s.path], `第 ${s.page || "?"}/${s.pages || "?"} 页 · ${fmt(s.uploaded_at)}`, `签字单第 ${s.page}/${s.pages} 页`)).join("")}</div>` : ""}
        ${isUploader ? `<p><button id="add-sheet">上传签字单</button></p>` : ""}</section>
      <section class="card"><div class="head"><h2 class="nomargin">装车照片</h2><div class="right"><span class="hint">${photos.length} 张</span></div></div>
        ${photos.length ? `<div class="grid">${photos.map((s) => thumb(urls[s.path], fmt(s.uploaded_at), "装车照片")).join("")}</div>` : ""}
        ${isUploader ? `<p><button id="add-photo">上传照片</button></p>` : ""}</section>
      ${rows.length ? `<section class="card"><div class="head"><h2 class="nomargin">分排照片</h2><div class="right"><span class="hint">${rows.length} 排</span></div></div>
        ${rows.map((x) => `<details class="cont" id="row-${x.n}"${x.n === rowN ? " open" : ""}><summary>
            <span class="ctitle">第 ${x.n} 排</span><span class="hint">${x.items.length} 件 · ${fmt(x.closed)}</span></summary>
          <div class="grid pad">${x.photos.map((p) => thumb(urls[p.path], fmt(p.taken_at), `第 ${x.n} 排`)).join("")}</div>
          ${itemTable(x.items)}</details>`).join("")}
        ${open.length ? `<p class="hint">最后一张照片之后扫的 ${open.length} 件没有照片</p>` : ""}</section>` : ""}
      <section class="card"><div class="head"><h2 class="nomargin">货物明细</h2><div class="right">${exportBtn("exp")}</div></div>
        ${contList.map(([c, refs], i) => {
          const list = Object.values(refs);
          const n = list.reduce((a, t) => a + t.pcs.length, 0);
          return `<details class="cont"${i === 0 && contList.length <= 3 ? " open" : ""}><summary>
              <span class="ctitle">${c === "（没有柜号）" ? esc(c) : "货柜 " + esc(c)}</span>
              <span class="hint">${list.length} 票 · ${n} 件</span>
              ${c === "（没有柜号）" ? "" : `<a class="small" href="#/c/${encodeURIComponent(c)}" onclick="event.stopPropagation()">货柜 →</a>`}</summary>
            ${table(["Ref", "本车件数#", "快递单号", "出库时间"], list.map((t) => `<tr><td class="ref-sm">${esc(t.ref)}</td>
              <td class="num">${t.pcs.length}${t.total ? `<span class="hint">/${t.total}</span>` : ""}${t.total && t.pcs.length < t.total ? `<div class="sub">第 ${t.pcs.join("、")} 件</div>` : ""}</td>
              <td class="mono">${esc(t.tracking || "—")}</td><td class="nowrap">${esc(span(t.first, t.last))}</td></tr>`))}</details>`;
        }).join("")}
        ${drops.length ? `<details class="cont"><summary><span class="ctitle">无货柜</span><span class="hint">${drops.length} 件</span></summary>
          ${table(["Ref", "面单条码（SSCC）", "时间"], drops.map((d) => `<tr><td></td><td class="mono">${esc(d.code)}</td><td class="nowrap">${fmt(d.at)}</td></tr>`))}</details>` : ""}
      </section>`;
    document.getElementById("exp").onclick = () => exportCsv(`${r.channel || ""}出库_${r.started_local.replace(/[-:]/g, "").replace("T", "_").slice(0, 13)}`,
      ["货柜", "Ref", "件号", "总件数", "快递单号", "出库时间"],
      pieces.map((p) => [p.container, p.ref, p.piece, p.total, p.tracking, fmt(p.outbound_at, true)])
        .concat(drops.map((x) => ["", "", "", "", x.code, fmt(x.at, true)])), `一车 ${dayTime(r)} ${r.channel || ""}`);
    box.querySelectorAll("a[data-sheet]").forEach((a) => a.addEventListener("click", () => logEvent("sheet", id, a.dataset.sheet)));
    if (rowN && document.getElementById("row-" + rowN)) document.getElementById("row-" + rowN).scrollIntoView({ block: "start" });
    if (isUploader) {
      document.getElementById("add-sheet").onclick = () => pick("cam", (fs) => uploadSheet(fs[0], r));
      document.getElementById("add-photo").onclick = () => pick("cam-multi", (fs) => uploadPhotos(fs, r));
    }
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
// 一排的件：面单底部条码为主（无面单记录的件没有 Ref）
function itemTable(items) {
  return items.length ? table(["面单底部条码", "Ref", "件"], items.map((t) => `<tr><td class="mono">${esc(t.code || "—")}</td>
    <td class="ref-sm">${esc(t.ref || "")}</td><td class="num">${t.total ? `${t.piece}/${t.total}` : ""}</td></tr>`)) : `<p class="hint pad">没有扫到件</p>`;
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
        <div><b class="${left.length ? "warn" : ""}">${left.length}</b><span>未出库</span></div><div><b>${runs.length}</b><span>车</span></div></div></section>
      <section class="card"><h2>出库车次</h2>
        ${runs.length ? table(["出库时间", "渠道", "本柜件数#", "这车共#", "签字单"], runs.map((r) => `<tr class="link" data-href="#/run/${encodeURIComponent(r.id)}">
          <td class="nowrap"><b>${esc(dayTime(r))}</b></td><td>${CH(r.channel)}</td><td class="num">${ps.filter((p) => p.run_id === r.id).length}</td>
          <td class="num">${r.pieces}</td><td>${sheetBadge(r)}</td></tr>`)) : `<p class="hint">暂无</p>`}
        ${stockTake ? `<p class="hint">盘点出库 ${stockTake} 件</p>` : ""}</section>
      ${left.length ? `<section class="card"><h2>未出库（${Object.keys(leftRefs).length} 票 ${left.length} 件）</h2>
        ${table(["Ref", "渠道", "件#", "快递单号", "状态"], Object.values(leftRefs).map((t) => `<tr><td class="ref-sm">${esc(t.ref)}</td><td>${CH(t.ch)}</td>
          <td class="num">${t.total ? t.pcs.join("、") + `<span class="hint">/${t.total}</span>` : t.pcs.length}</td><td class="mono">${esc(t.tracking || "—")}</td>
          <td>${t.printed ? `<span class="warn">在仓库</span>` : `<span class="muted">未打印</span>`}</td></tr>`))}</section>` : ""}`;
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
  view(`<div class="card"><h2>签字单</h2><div id="st" class="muted">识别中…</div></div>`);
  const st = document.getElementById("st");
  try {
    const bmp = await loadBitmap(file);
    const preview = toCanvas(bmp, 900).toDataURL("image/jpeg", 0.7);
    const qr = parseQR(readQR(bmp));
    if (!qr) {
      st.innerHTML = `<div class="msg bad">没识别到二维码，请重拍</div>
        <img class="preview" src="${preview}"><p class="row"><button class="primary" id="retry">重拍</button><a class="btn" href="#/">取消</a></p>`;
      document.getElementById("retry").onclick = () => pick("cam", (fs) => uploadSheet(fs[0], expectRun));
      return;
    }
    const runs = await db(`runs?select=*&local_id=eq.${qr.local_id}&started_local=eq.${encodeURIComponent(qr.started_local)}`);
    const run = runs[0];
    if (!run) {
      st.innerHTML = `<div class="msg warn">${esc(qr.started_local.replace("T", " ").slice(0, 16))} 这一车还没同步，稍后再试</div><a class="btn" href="#/">返回</a>`;
      return;
    }
    if (expectRun && expectRun.id !== run.id) {
      st.innerHTML = `<div class="msg bad">这是 ${esc(truckName(run))} 的出库单</div>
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
  st.innerHTML = `<div class="msg ok"><b>${esc(truckName(run))}</b> · 第 ${qr.page}/${qr.pages} 页 · ${run.pieces} 件</div>
    ${dup.length ? `<div class="msg warn">这一页已上传过</div>` : ""}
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
      st.innerHTML = `<div class="msg ok">已上传 · 第 ${qr.page}/${qr.pages} 页</div>
        ${miss.length ? `<div class="msg warn">缺第 ${miss.join("、")} 页</div>` : ""}
        <p class="row">${miss.length ? `<button class="primary" id="next">下一页</button>` : ""}<a class="btn" href="#/run/${encodeURIComponent(run.id)}">查看</a></p>`;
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
  view(`<p><a href="#/">← 返回</a></p><div class="card"><h2>选择车次</h2><div id="pr" class="muted">加载中…</div></div>`);
  const box = document.getElementById("pr");
  try {
    const runs = await db("runs?select=*&order=started_at.desc&limit=15");
    box.innerHTML = runs.length ? `<ul class="list runs">${runs.map((r) => `<li><a href="#" data-id="${esc(r.id)}"><b>${esc(truckName(r))}</b>
      <span class="muted"> · ${r.pieces} 件${(r.containers || []).length ? " · " + esc(r.containers.join("、")) : ""}</span></a></li>`).join("")}</ul>` : "暂无";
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
  box.innerHTML = `<div class="msg ok">已上传 ${ok} 张</div><p class="row"><button class="primary" id="more">继续上传</button>
    <a class="btn" href="#/run/${encodeURIComponent(run.id)}">查看</a></p>`;
  document.getElementById("more").onclick = () => pick("cam-multi", (fs) => uploadPhotos(fs, run));
}

// ---------------------------------------------------------------- 注册（同事自己注册，管理员批准后才能看）
function showSignup(msg) {
  view(`<div class="card"><h2>注册新账号</h2>
    <form id="su"><p><input type="text" name="name" placeholder="姓名" maxlength="40" required></p>
    <p><input type="email" name="email" placeholder="邮箱" autocomplete="username" required></p>
    <p><input type="password" name="pw" placeholder="密码（至少 8 位）" autocomplete="new-password" minlength="8" required></p>
    <p><input type="password" name="pw2" placeholder="确认密码" autocomplete="new-password" minlength="8" required></p>
    <button class="primary big" type="submit">注册</button></form>
    ${msg ? `<div class="msg bad">${esc(msg)}</div>` : ""}
    <p class="foot"><a href="#/">登录</a></p></div>`);
  document.getElementById("su").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.pw.value !== f.pw2.value) { showSignup("两次密码不一致"); return; }
    f.querySelector("button").disabled = true;
    try {
      const d = await json("/auth/v1/signup", { method: "POST", noAuth: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: f.email.value.trim(), password: f.pw.value, data: { name: f.name.value.trim() } }) });
      if (d && d.access_token) { saveSession(d); await whoAmI(); }
      location.hash = "#/";
      route();
    } catch (err) {
      const m = err.message;
      showSignup(/already|registered|exists/i.test(m) ? "邮箱已注册" : /password/i.test(m) ? "密码太简单" : m);
    }
  };
}
function showPending() {
  const disabled = myStatus === "disabled";
  view(`<div class="card"><h2>${disabled ? "账号已停用" : "等待批准"}</h2>
    <p class="muted">${esc(session.email)}</p>
    ${disabled ? "" : `<button class="primary big" id="again">刷新</button>`}</div>`);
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
      <td><span class="badge ${u.status === "approved" ? "ok" : u.status === "pending" ? "warn" : ""}">${STATUS[u.status]}</span>${u.can_sign ? ` <span class="badge blue">签字机</span>` : ""}</td>
      <td class="nowrap">${u.user_id === session.uid ? ""
        : u.status === "pending" ? `<button class="small-btn primary" data-u="${u.user_id}" data-s="approved">批准</button> <button class="small-btn" data-u="${u.user_id}" data-s="rejected">拒绝</button>`
        : u.status === "approved" ? `<button class="small-btn" data-u="${u.user_id}" data-sign="${u.can_sign ? "0" : "1"}">${u.can_sign ? "取消签字机" : "设为签字机"}</button> <button class="small-btn" data-u="${u.user_id}" data-s="disabled">停用</button>`
        : `<button class="small-btn" data-u="${u.user_id}" data-s="approved">恢复</button>`}</td></tr>`;
    box.innerHTML = `<section class="card"><h2>待批准（${pend.length}）</h2>
        ${pend.length ? table(["姓名", "邮箱", "注册时间", "状态", ""], pend.map(row)) : `<p class="hint">暂无</p>`}</section>
      <section class="card"><h2>所有账号（${rest.length}）</h2>${table(["姓名", "邮箱", "注册时间", "状态", ""], rest.map(row))}</section>`;
    box.querySelectorAll("button[data-sign]").forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await rpc("set_user_sign", { p_user: b.dataset.u, p_on: b.dataset.sign === "1" }); usersPage(); }
      catch (e) { alert(e.message); b.disabled = false; }
    }));
    box.querySelectorAll("button[data-u][data-s]").forEach((b) => (b.onclick = async () => {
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
const ACTIONS = { login: "登录", search: "查询", run: "车次", container: "货柜", sheet: "签字单 / 照片", export: "导出", account: "账号", sign: "司机签字" };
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
      document.getElementById("cnt").textContent = `${last.length} 条`;
      document.getElementById("rows").innerHTML = last.length ? table(["时间", "人", "动作", "内容", "说明"], last.map((r) => `<tr>
        <td class="nowrap">${fmt(r.at, true)}</td><td>${esc(r.email)}</td><td class="nowrap">${esc(ACTIONS[r.action] || r.action)}</td>
        <td>${linkTarget(r)}</td><td class="hint">${esc(r.detail)}</td></tr>`)) : "暂无";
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

// ---------------------------------------------------------------- 司机签字（PDA，2026-12-09）
// 签字机账号登录后直接打开推送过来的那一车：简洁明细（可展开）→ 司机姓名、手写签名 → 确认。不要车牌号。
// 签名图传到存储桶 sign/ 下，服务器记签字（一车只能签一次）；电脑软件取回签名，换成带签名的出库单。
const deDate = (ts) => { const d = new Date(ts); return isNaN(d) ? "" : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const bi = (de, zh) => `${esc(de)}<span class="zh">${esc(zh)}</span>`;
async function signList() {
  // PDA 直接打开最新推送过来的那一车；没有就显示“没有待签字的车”
  view(`<div id="sl" class="hint">加载中…</div>`);
  const box = document.getElementById("sl");
  try {
    const runs = await rpc("pending_signs");
    if (!runs.length) {
      box.innerHTML = `<section class="card center"><p class="hint">没有待签字的车 · Nichts zu unterschreiben</p><button class="primary big" id="reload">刷新</button></section>`;
      document.getElementById("reload").onclick = pdaWait;
      return waitPush();
    }
    signPage(runs[0].id, runs.length - 1);
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; waitPush(); }
}
async function signPage(id, more = 0) {
  stopLoadTimer();
  view(`<div id="sg" class="hint">加载中…</div>`);
  const box = document.getElementById("sg");
  try {
    const d = await rpc("sign_view", { p_run: id });
    if (!d) { box.innerHTML = `<div class="msg bad">找不到这一车</div>`; return; }
    const r = d.run;
    if (d.signed) {
      box.innerHTML = `<section class="card"><div class="msg ok">${bi("Bereits unterschrieben", "已签字")} · ${esc(d.signed.driver)}</div><button id="back">返回</button></section>`;
      document.getElementById("back").onclick = pdaWait;
      return;
    }
    const groups = {};
    (d.pieces || []).forEach((p) => {
      const g = groups[p.container || ""] = groups[p.container || ""] || {};
      (g[p.ref] = g[p.ref] || { ref: p.ref, tracking: p.tracking, n: 0 }).n++;
    });
    const conts = Object.keys(groups).sort();
    const drops = d.dropship || [];
    const pk = (n) => `${n} ${n === 1 ? "Packstück" : "Packstücke"}`;
    const sd = (n) => `${n} ${n === 1 ? "Sendung" : "Sendungen"}`;
    // 简洁版：每个货柜一行（几票几件）；明细收起来，要看再点开
    const summary = conts.map((c) => {
      const list = Object.values(groups[c]), n = list.reduce((a, t) => a + t.n, 0);
      return `<tr><td>${c ? "Container <b>" + esc(c) + "</b>" : bi("Ohne Container", "无货柜")}</td><td class="num">${sd(list.length)}</td><td class="num"><b>${pk(n)}</b></td></tr>`;
    }).concat(drops.length ? [`<tr><td>${bi("Ohne Container", "无货柜")}</td><td></td><td class="num"><b>${pk(drops.length)}</b></td></tr>`] : []);
    const rows = (list) => list.map((t) => `<tr><td><div class="ref-sm">${esc(t.ref || "—")}</div><div class="mono sub">${esc(t.tracking || "")}</div></td><td class="num big-n">${t.n}</td></tr>`);
    const detail = conts.map((c) => `<h3>${c ? "Container " + esc(c) : bi("Ohne Container", "无货柜")}</h3>${table([`Ref · ${bi("Sendungsnummer", "运单号")}`, bi("Anzahl", "件数") + "#"], rows(Object.values(groups[c])))}`).join("")
      + (drops.length ? `<h3>${bi("Ohne Container", "无货柜")}</h3>${table([`Ref · ${bi("Sendungsnummer", "运单号")}`, bi("Anzahl", "件数") + "#"], rows(drops.map((x) => ({ ref: "", tracking: x.code, n: 1 }))))}` : "");
    box.innerHTML = `${more ? `<p class="hint">还有 ${more} 车待签字</p>` : ""}
      <section class="card sign-view"><h1 class="nomargin">${esc(r.channel || "")} Warenausgang<span class="zh">${esc(r.channel || "")} 出库 · ${deDate(r.started_at)}</span></h1>
        <div class="total">${pk(r.pieces)}<span class="zh">共 ${r.pieces} 件</span></div>
        <table class="tbl summary"><tbody>${summary.join("")}</tbody></table>
        <details class="cont"><summary>Liste anzeigen · 查看明细</summary>${detail}</details>
      </section>
      <section class="card sign-form"><form id="sf">
        <label>${bi("Name des Fahrers", "司机姓名")}<input name="driver" maxlength="60" autocomplete="off" required></label>
        <div class="pad-head"><span>${bi("Unterschrift", "签名")}</span><button type="button" class="small-btn" id="clear">Löschen · 清除</button></div>
        <canvas id="pad" class="pad"></canvas>
        <button class="primary big" type="submit" id="ok">Unterschreiben · 确认签字</button>
        <div id="sm"></div></form></section>`;
    const pad = signaturePad(document.getElementById("pad"));
    document.getElementById("clear").onclick = pad.clear;
    const f = document.getElementById("sf"), sm = document.getElementById("sm");
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!f.driver.value.trim()) { sm.innerHTML = `<div class="msg bad">${bi("Bitte Namen eintragen", "请填司机姓名")}</div>`; return; }
      if (pad.empty()) { sm.innerHTML = `<div class="msg bad">${bi("Bitte unterschreiben", "请签名")}</div>`; return; }
      const btn = document.getElementById("ok");
      btn.disabled = true;
      sm.innerHTML = `<div class="msg">上传中…</div>`;
      try {
        const blob = await pad.png();
        const name = `sign/${id.replace(/[^0-9A-Za-z_-]/g, "_")}-${Date.now()}.png`;
        const res = await call("/storage/v1/object/files/" + name, { method: "POST", headers: { "Content-Type": "image/png" }, body: blob, timeout: 60000 });
        if (!res.ok) throw new Error("上传失败：" + (await res.text()).slice(0, 200));
        await rpc("sign_run", { p_run: id, p_driver: f.driver.value.trim(), p_path: name });
        view(`<section class="card center"><div class="msg ok big">${bi("Unterschrieben ✓", "已签字")}</div>
          <p class="hint">${esc(truckName(r))} · ${esc(f.driver.value.trim())}</p>
          <button class="primary big" id="next">${more ? "下一车" : "完成"}</button></section>`);
        document.getElementById("next").onclick = pdaWait;
      } catch (err) {
        const m = /already_signed/.test(err.message) ? "这一车已经签过字了" : /run_not_ended/.test(err.message) ? "这一车还没结束" : err.message;
        sm.innerHTML = `<div class="msg bad">${esc(m)}</div>`;
        btn.disabled = false;
      }
    };
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
// 手写签名板：触摸 / 鼠标 / 触控笔都行；导出透明底的 PNG（只取写过字的那一块）
function signaturePad(cv) {
  const ctx = cv.getContext("2d");
  let drawing = false, last = null, inked = false, box = null;
  const fit = () => {
    const r = cv.getBoundingClientRect(), k = window.devicePixelRatio || 1;
    cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.lineWidth = 2.6; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#000";
    inked = false; box = null;
  };
  const pos = (e) => { const r = cv.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return { x: t.clientX - r.left, y: t.clientY - r.top }; };
  const grow = (p) => { box = box ? { x0: Math.min(box.x0, p.x), y0: Math.min(box.y0, p.y), x1: Math.max(box.x1, p.x), y1: Math.max(box.y1, p.y) } : { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; };
  const down = (e) => { e.preventDefault(); drawing = true; last = pos(e); grow(last); ctx.beginPath(); ctx.arc(last.x, last.y, 1.2, 0, 7); ctx.fill(); inked = true; };
  const move = (e) => {
    if (!drawing) return;
    e.preventDefault();
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; grow(p); inked = true;
  };
  const up = () => { drawing = false; };
  cv.addEventListener("touchstart", down, { passive: false }); cv.addEventListener("touchmove", move, { passive: false });
  cv.addEventListener("touchend", up); cv.addEventListener("mousedown", down); cv.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
  fit();
  return {
    clear: () => { ctx.clearRect(0, 0, cv.width, cv.height); fit(); },
    empty: () => !inked,
    png: () => new Promise((ok) => {
      const k = window.devicePixelRatio || 1, m = 8;
      const x0 = Math.max(0, (box.x0 - m) * k), y0 = Math.max(0, (box.y0 - m) * k);
      const w = Math.min(cv.width - x0, (box.x1 - box.x0 + 2 * m) * k), h = Math.min(cv.height - y0, (box.y1 - box.y0 + 2 * m) * k);
      const out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(w)); out.height = Math.max(1, Math.round(h));
      out.getContext("2d").drawImage(cv, x0, y0, w, h, 0, 0, out.width, out.height);
      out.toBlob(ok, "image/png");
    }),
  };
}

// ---------------------------------------------------------------- 装车分排拍照（PDA，2026-12-10）
// 电脑照常扫出库；每装完一排，PDA 拍一张。上一张之后、这一张之前扫的件就是这一排（按面单底部条码）。
let loadTimer = null, loadBusy = false, loadNotice = null, serverOffset = 0, loadUrls = {}, loadKey = "", loadSeq = 0;
function stopLoadTimer() { if (loadTimer) { clearInterval(loadTimer); loadTimer = null; } }
async function pdaHome() {
  // PDA 首页：电脑推送过来要签字的 → 签字；还在装的车 → 拍照；都没有 → 等着（推送一到自己跳过去）
  stopLoadTimer();
  try {
    const signs = await rpc("pending_signs");
    if (signs.length) return pdaSign(signs[0].id, signs.length - 1);
    const runs = (await rpc("loading_runs")).filter((r) => !r.ended_at);
    if (runs.length) return loadList(runs);
  } catch (e) { /* 下面等着重试 */ }
  return signList();
}
// 去签字之前：最后一排还没拍照 → 先拍最后一排，拍完自动去签字（每一排都要有照片）
async function pdaSign(id, more = 0) {
  const g = navGen;
  let v;
  try { v = await rpc("load_view", { p_run: id }); } catch (e) {          // 连不上：等着重试，不跳过最后一排
    if (g !== navGen) return;
    view(`<section class="card center"><p class="hint">连不上服务器，正在重试</p></section>`);
    return waitPush();
  }
  if (g !== navGen) return;
  return v && (v.open || []).length ? loadPage(id) : signPage(id, more);
}
// 签完 / 返回：签字机回首页等下一车；电脑账号回待签字
function pdaWait() { return isSigner && !isUploader ? pdaHome() : signList(); }
// 等推送：每 5 秒看一次，电脑点了结束装车（或开始装新的一车）就自己跳过去
function waitPush() {
  stopLoadTimer();
  const here = $app.firstElementChild;
  let asking = false;                                     // 上一次还没回来：这次不问（不叠着问）
  loadTimer = setInterval(async () => {
    if (loadBusy || $app.firstElementChild !== here) return stopLoadTimer();
    if (asking) return;
    asking = true;
    try {
      const signs = await rpc("pending_signs");
      if ($app.firstElementChild !== here) return;
      if (signs.length) return pdaSign(signs[0].id, signs.length - 1);
      if (isSigner && !isUploader && (await rpc("loading_runs")).some((r) => !r.ended_at) && $app.firstElementChild === here) return pdaHome();
    } catch (e) { /* 下次再看 */ } finally { asking = false; }
  }, 5000);
}
async function loadList(runs) {
  view(`<div id="ll" class="hint">加载中…</div>`);
  const box = document.getElementById("ll");
  try {
    runs = runs || await rpc("loading_runs");
    if (runs.length === 1) return loadPage(runs[0].id);
    if (!runs.length) {
      box.innerHTML = `<section class="card center"><p class="hint">现在没有正在装的车</p><button class="primary big" id="reload">刷新</button>
        <p><a href="#/sign">待签字</a></p></section>`;
      document.getElementById("reload").onclick = () => loadList();
      return waitPush();
    }
    box.innerHTML = `<section class="card"><h2>选择车次</h2><ul class="list runs">${runs.map((r) => `<li><a href="#" data-id="${esc(r.id)}"><b>${esc(truckName(r))}</b>
      <span class="muted"> · ${r.pieces} 件${r.ended_at ? " · 已结束" : ""}</span></a></li>`).join("")}</ul></section>`;
    box.querySelectorAll("a[data-id]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); loadPage(a.dataset.id); }));
  } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
async function loadPage(id) {
  loadNotice = null;
  loadKey = "";
  view(`<div id="ld" class="hint">加载中…</div>`);
  const g = navGen;
  await loadRefresh(id);
  if (g !== navGen && !document.getElementById("ld")) return;      // 已经去了别的页面（比如签字）：不装定时器
  stopLoadTimer();
  loadTimer = setInterval(() => { if (!loadBusy && document.getElementById("ld")) loadRefresh(id); }, 5000);   // 电脑边扫边传
}
async function loadRefresh(id) {
  const box = document.getElementById("ld");
  if (!box) return;
  const seq = ++loadSeq;                      // 拍照 / 删除之后，晚到的旧数据不要再画
  try {
    const v = await rpc("load_view", { p_run: id });
    if (seq !== loadSeq || loadBusy) return;
    if (!v) { box.innerHTML = `<div class="msg bad">找不到这一车</div>`; return; }
    serverOffset = Date.parse(v.now) - Date.now();
    if (v.run.ended_at && v.run.push_at && !(v.open || []).length) {   // 电脑点了结束装车、最后一排也拍了：自动转到签字
      const signs = await rpc("pending_signs");
      if (seq !== loadSeq || loadBusy || !document.getElementById("ld")) return;
      if (signs.some((r) => r.id === id)) { stopLoadTimer(); return signPage(id, signs.length - 1); }
    }
    const key = JSON.stringify([v.run, v.rows, v.open]);
    if (key === loadKey && document.getElementById("shoot")) return;    // 没变化：不重画（展开的排不会收起）
    loadKey = key;
    renderLoad(v);
  } catch (e) { if (!loadBusy) box.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
}
function codeList(items) {
  return `<ul class="codes">${items.map((t) => `<li><span class="mono">${esc(t.code || "—")}</span>${t.ref ? `<span class="sub">${esc(t.ref)}${t.total ? ` · ${t.piece}/${t.total}` : ""}</span>` : ""}</li>`).join("")}</ul>`;
}
async function renderLoad(v) {
  const box = document.getElementById("ld");
  if (!box) return;
  const seq = loadSeq;
  const r = v.run, rows = v.rows || [], open = v.open || [];
  const total = rows.reduce((a, x) => a + x.items.length, 0) + open.length;
  const mine = loadNotice && rows.find((x) => x.photos.some((p) => p.path === loadNotice.path));
  const photo = mine && mine.photos.find((p) => p.path === loadNotice.path);
  const need = rows.flatMap((x) => x.photos.map((p) => p.path)).filter((p) => !loadUrls[p]);
  if (need.length) Object.assign(loadUrls, await signed(need));       // 每 5 秒刷新：照片链接只取一次，图片不重新加载
  if (seq !== loadSeq || !document.getElementById("ld")) return;      // 等链接时有了更新的数据：不画旧的
  const urls = loadUrls;
  const next = rows.length + 1;
  const last = !!(r.ended_at && open.length);              // 电脑已经结束装车，最后一排还没拍
  box.innerHTML = `<section class="card"><div class="head"><div><h1 class="nomargin">${esc(truckName(r))}</h1>
        <div class="meta">已扫 ${total} 件 · 已拍 ${rows.length} 排${r.ended_at ? " · 已结束" : ""}</div></div><div class="right">${CH(r.channel)}</div></div></section>
    ${mine ? `<section class="card"><div class="msg ok">第 ${mine.n} 排：${mine.items.length} 件</div>
        ${thumb(urls[photo.path], fmt(photo.taken_at), `第 ${mine.n} 排`)}${codeList(mine.items)}
        <div class="two"><button id="again">再拍一张（第 ${mine.n} 排）</button><button id="del">删掉这张</button></div></section>` : ""}
    <section class="card"><h2>${last ? "装车已结束 · " : ""}第 ${next} 排 · 已扫 ${open.length} 件</h2>
      ${open.length ? codeList(open) : `<p class="hint">这一排还没扫到件</p>`}
      <button class="primary big" id="shoot">${last ? "拍最后一排" : `拍第 ${next} 排`}</button><div id="lm"></div></section>
    ${rows.length ? `<section class="card"><h2>已拍</h2>${rows.slice().reverse().map((x) => `<details class="cont"><summary>
        <span class="ctitle">第 ${x.n} 排</span><span class="hint">${x.items.length} 件 · ${fmt(x.closed)}</span></summary>
        <div class="grid pad">${x.photos.map((p) => thumb(urls[p.path], fmt(p.taken_at), `第 ${x.n} 排`)).join("")}</div>${codeList(x.items)}</details>`).join("")}</section>` : ""}`;
  document.getElementById("shoot").onclick = () => shootRow(r, false);
  if (mine) {
    document.getElementById("again").onclick = () => shootRow(r, true);
    document.getElementById("del").onclick = () => deleteRowPhoto(r, photo);
  }
}
function shootRow(run, same) {
  pick("cam", async (fs) => {
    const taken = new Date(Date.now() + serverOffset).toISOString();     // 按下拍照的时间（按服务器时间校正）
    const lm = document.getElementById("lm");
    if (loadBusy) return;
    loadBusy = true;
    loadSeq++;
    lockLoad(true);                                                    // 上传中不能再拍 / 删（免得多出一排）
    if (lm) lm.innerHTML = `<div class="msg">上传中…</div>`;
    try {
      const blob = await compress(await loadBitmap(fs[0]), 1600);
      const name = `rows/${run.id.replace(/[^0-9A-Za-z_-]/g, "_")}/${Date.now()}.jpg`;
      const res = await call("/storage/v1/object/files/" + name, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob, timeout: 120000 });
      if (!res.ok) throw new Error("上传失败：" + (await res.text()).slice(0, 200));
      const v = await rpc("add_row_photo", { p_run: run.id, p_path: name, p_same: same, p_taken: taken });
      loadNotice = { path: name };
      loadSeq++;
      loadKey = JSON.stringify([v.run, v.rows, v.open]);
      await renderLoad(v);
      window.scrollTo(0, 0);
      if (v.run.ended_at && v.run.push_at && !(v.open || []).length)      // 最后一排拍好了：看一眼，自动去签字
        setTimeout(() => { if (document.getElementById("ld") && !loadBusy) loadRefresh(run.id); }, 1500);
    } catch (e) {
      lockLoad(false);
      if (lm) lm.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`;
    } finally { loadBusy = false; }
  });
}
async function deleteRowPhoto(run, photo) {
  if (loadBusy || !confirm("删掉这张照片？")) return;
  loadBusy = true;
  loadSeq++;
  lockLoad(true);
  try {
    const d = await rpc("delete_row_photo", { p_id: photo.id });
    if (!d) throw new Error("删不掉（两天以前的照片不能删）");
    call("/storage/v1/object/files", { method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: [photo.path] }) }).catch(() => {});
    loadNotice = null;
    loadSeq++;
    loadKey = JSON.stringify([d.view.run, d.view.rows, d.view.open]);
    await renderLoad(d.view);
  } catch (e) { lockLoad(false); alert(e.message); } finally { loadBusy = false; }
}
function lockLoad(on) {
  ["shoot", "again", "del"].forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = on; });
}

// ---------------------------------------------------------------- 路由
async function route() {
  stopLoadTimer();
  const h = decodeURIComponent(location.hash.slice(1) || "/");
  if (h === "/logout") { logout(); location.hash = "#/"; return; }
  if (!session) { if (h === "/signup") showSignup(); else showLogin(); return; }
  if (session.expires_at < Date.now() + 60000 && !(await refresh())) { showLogin("请重新登录"); return; }
  if (!isUploader && myStatus !== "approved") return showPending();
  if (h === "/users" && isUploader) return usersPage();
  if (h === "/load" && (isSigner || isUploader)) return loadList();
  if (h === "/sign" && (isSigner || isUploader)) return signList();
  if (isSigner && !isUploader && h === "/") return pdaHome();
  if (h.startsWith("/q/")) return search(h.slice(3));
  if (h.startsWith("/run/")) { const [id, n] = h.slice(5).split("/row/"); return runPage(id, Number(n) || 0); }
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

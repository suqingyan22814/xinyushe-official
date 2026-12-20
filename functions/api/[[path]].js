/**
 * 新雨社 · Pages Functions API
 * 路径：/api/*
 * 存储：KV（AUTH 绑定）
 * 数据：GitHub Contents API（GITHUB_TOKEN 环境变量）
 *
 * 环境变量（wrangler secret / Dashboard）：
 *   GITHUB_TOKEN  可写的 fine-grained token（只给本仓库 Contents 读写）
 *   GITHUB_REPO   owner/repo
 *   GITHUB_BRANCH main
 *   GITHUB_DIR    data
 */

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function fail(msg, status = 400) { return json({ ok: false, error: msg }, status); }

/* ---------- UTF-8 base64 ---------- */
function toBase64Utf8(s) {
  const bytes = new TextEncoder().encode(String(s));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function fromBase64Utf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* 用户名：中英文、数字、下划线、连字符，2–20 位 */
function validUsername(u) {
  return /^[\u4e00-\u9fa5A-Za-z0-9_-]{2,20}$/.test(String(u || ''));
}

/* ---------- 密码 ---------- */
async function hashPassword(pass, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function makeSalt() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}
function makeToken() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- KV 读写 ---------- */
async function kvGet(env, key) {
  const v = await env.AUTH.get(key, 'json');
  return v || null;
}
async function kvPut(env, key, val, ttl) {
  const opts = ttl ? { expirationTtl: ttl } : undefined;
  await env.AUTH.put(key, JSON.stringify(val), opts);
}

/* ---------- 密码强度 ----------
 * 至少 8 位，且包含大写、小写、数字、符号中的至少三类
 */
function passwordProblem(pw) {
  const p = String(pw || '');
  if (p.length < 8) return '密码至少 8 位';
  if (p.length > 64) return '密码太长（上限 64 位）';
  let kinds = 0;
  if (/[a-z]/.test(p)) kinds++;
  if (/[A-Z]/.test(p)) kinds++;
  if (/[0-9]/.test(p)) kinds++;
  if (/[^A-Za-z0-9]/.test(p)) kinds++;
  if (kinds < 3) return '密码需包含大写字母、小写字母、数字、符号中的至少三类';
  if (/^(.)\1+$/.test(p)) return '密码不能是同一个字符重复';
  if (/^(0123|1234|abcd|qwer|asdf|password|admin)/i.test(p)) return '密码过于简单';
  return null;
}

/* ---------- 审计日志 ---------- */
async function auditLog(env, actor, action, detail) {
  try {
    const at = Date.now();
    const key = 'audit:' + at + ':' + Math.random().toString(36).slice(2, 8);
    await env.AUTH.put(key, JSON.stringify({
      actor: actor || '匿名', action, detail: detail || '', at
    }), { expirationTtl: 90 * 24 * 3600 });
  } catch (e) {}
}

/* ---------- 角色等级 ----------
 * owner  最高管理员（仅你本人，不可被他人移除）
 * super  超级管理员（全部数据 + 管理编辑/只读）
 * editor 管理（日常数据）
 * viewer 只读
 */
const RANK = { owner: 4, super: 3, editor: 2, viewer: 1 };
function rank(r) { return RANK[r] || 0; }
function isStaff(u) { return u && rank(u.role) >= 3; }
function canManage(actor, targetRole) {
  if (!actor) return false;
  if (actor.role === 'owner') return true;
  if (actor.role === 'super') return rank(targetRole) <= 2;
  return false;
}
function canGrant(actor, role) {
  if (!actor) return false;
  if (actor.role === 'owner') return role !== 'owner';
  if (actor.role === 'super') return role === 'editor' || role === 'viewer';
  return false;
}

/* ---------- 会话 ---------- */
async function authUser(request, env) {
  const h = request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const sess = await kvGet(env, 'session:' + m[1]);
  if (!sess) return null;
  if (sess.expires && Date.now() > sess.expires) {
    await env.AUTH.delete('session:' + m[1]);
    return null;
  }
  const user = await kvGet(env, 'user:' + sess.username);
  if (!user || user.status !== 'active') return null;
  return { token: m[1], user };
}

function publicUser(u) {
  return {
    username: u.username,
    role: u.role,
    joined: u.created,
    note: u.note || '',
    displayName: u.displayName || '',
    avatar: u.avatar || ''
  };
}

/* ---------- GitHub 代理 ---------- */
async function ghApi(env, path, opts = {}) {
  const repo = env.GITHUB_REPO;
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'xinyushe-worker'
  };
  if (opts.body) headers['Content-Type'] = 'application/json';
  const res = await fetch('https://api.github.com' + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) {}
  if (!res.ok) {
    const err = new Error((data && data.message) || ('GitHub ' + res.status));
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------- 登录节流（按 IP） ---------- */
const FAIL_WINDOW = 10 * 60;      // 10 分钟内累计
const FAIL_LIMIT = 5;             // 5 次锁定
const LOCK_SECONDS = 15 * 60;     // 锁 15 分钟

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP')
      || request.headers.get('X-Forwarded-For')
      || 'unknown';
}

async function readFail(env, ip) {
  const rec = await env.AUTH.get('fail:' + ip, 'json');
  if (!rec) return { count: 0, locked: false, retry: 0 };
  if (rec.lockedUntil && Date.now() < rec.lockedUntil) {
    return { count: rec.count || 0, locked: true, retry: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  return { count: rec.count || 0, locked: false, retry: 0 };
}

async function bumpFail(env, ip) {
  const key = 'fail:' + ip;
  let rec = await env.AUTH.get(key, 'json') || { count: 0, first: Date.now() };
  if (Date.now() - rec.first > FAIL_WINDOW * 1000) { rec.count = 0; rec.first = Date.now(); }
  rec.count = (rec.count || 0) + 1;
  rec.lockedUntil = rec.count >= FAIL_LIMIT ? Date.now() + LOCK_SECONDS * 1000 : 0;
  await env.AUTH.put(key, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS });
  return { count: rec.count, locked: !!rec.lockedUntil, retry: rec.lockedUntil ? LOCK_SECONDS : 0 };
}

async function clearFail(env, ip) {
  await env.AUTH.delete('fail:' + ip);
}

/* ---------- 业务 ---------- */
async function handleRegister(ctx, body) {
  const { env } = ctx;
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const reason = String(body.reason || '').slice(0, 200);
  if (!validUsername(username)) return fail('用户名需 2–20 位，可用中英文、数字、下划线');
  const pwErr = passwordProblem(password);
  if (pwErr) return fail(pwErr);
  if (await kvGet(env, 'user:' + username)) return fail('该用户名已被占用', 409);
  if (await kvGet(env, 'request:' + username)) return fail('该用户名的申请已在处理中', 409);
  const avatar = String(body.avatar || '');
  if (avatar && avatar.length > AVATAR_MAX) return fail('头像太大，请换一张小一点的', 413);
  const salt = makeSalt();
  const req = {
    username, reason,
    salt,
    passHash: await hashPassword(password, salt),
    displayName: String(body.displayName || '').slice(0, 24),
    avatar,
    status: 'pending',
    created: Date.now()
  };
  await kvPut(env, 'request:' + username, req);
  return json({ ok: true, message: '申请已提交，等待超级管理员审批' });
}

async function handleLogin(ctx, body) {
  const { env } = ctx;
  const ip = clientIp(ctx.request);
  const gate = await readFail(env, ip);
  if (gate.locked) {
    return json({
      ok: false,
      error: '尝试次数过多，请 ' + Math.ceil(gate.retry / 60) + ' 分钟后再试',
      locked: true,
      retryAfter: gate.retry
    }, 429);
  }
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const user = await kvGet(env, 'user:' + username);
  if (!user) {
    const req = await kvGet(env, 'request:' + username);
    if (req && req.status === 'pending') return fail('申请尚在审批中', 403);
    const st = await bumpFail(env, ip);
    return json({ ok: false, error: '账号或密码不正确', left: Math.max(0, FAIL_LIMIT - st.count) }, 401);
  }
  if (user.status !== 'active') {
    await bumpFail(env, ip);
    return fail('账号已被停用', 403);
  }
  const h = await hashPassword(password, user.salt);
  if (h !== user.passHash) {
    const st = await bumpFail(env, ip);
    if (st.locked) {
      return json({ ok: false, error: '尝试次数过多，已锁定 15 分钟', locked: true, retryAfter: st.retry }, 429);
    }
    return json({ ok: false, error: '账号或密码不正确', left: Math.max(0, FAIL_LIMIT - st.count) }, 401);
  }
  await clearFail(env, ip);
  user.lastLogin = Date.now();
  await kvPut(env, 'user:' + username, user);
  const token = makeToken();
  const expires = Date.now() + 7 * 24 * 3600 * 1000;
  const ua = String(ctx.request.headers.get('User-Agent') || '').slice(0, 200);
  await kvPut(env, 'session:' + token, {
    username, expires, ip, ua,
    created: Date.now(),
    lastSeen: Date.now()
  }, 7 * 24 * 3600);
  return json({ ok: true, token, user: publicUser(user) });
}

async function handleMe(ctx) {
  if (!ctx.auth) return fail('未登录', 401);
  return json({ ok: true, user: publicUser(ctx.auth.user) });
}

async function handleLogout(ctx) {
  if (!ctx.auth) return json({ ok: true });
  await ctx.env.AUTH.delete('session:' + ctx.auth.token);
  return json({ ok: true });
}

async function handleMembers(ctx) {
  const list = await ctx.env.AUTH.list({ prefix: 'user:' });
  const out = [];
  for (const k of list.keys) {
    const u = await kvGet(ctx.env, k.name);
    if (u && u.status === 'active') out.push(publicUser(u));
  }
  out.sort((a, b) => (a.joined || 0) - (b.joined || 0));
  return json({ ok: true, members: out });
}

async function handleRequests(ctx) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const list = await ctx.env.AUTH.list({ prefix: 'request:' });
  const out = [];
  for (const k of list.keys) {
    const r = await kvGet(ctx.env, k.name);
    if (r && r.status === 'pending') out.push({ username: r.username, reason: r.reason, created: r.created });
  }
  out.sort((a, b) => a.created - b.created);
  return json({ ok: true, requests: out });
}

async function handleApprove(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const action = body.action === 'reject' ? 'reject' : 'approve';
  const req = await kvGet(ctx.env, 'request:' + username);
  if (!req) return fail('申请不存在', 404);
  if (action === 'reject') {
    await ctx.env.AUTH.delete('request:' + username);
    return json({ ok: true, message: '已拒绝 ' + username });
  }
  const want = body.role || 'editor';
  if (!canGrant(ctx.auth.user, want)) return fail('无权授予该角色', 403);
  const role = want;
  await kvPut(ctx.env, 'user:' + username, {
    username,
    salt: req.salt,
    passHash: req.passHash,
    role,
    status: 'active',
    created: Date.now(),
    approvedBy: ctx.auth.user.username,
    note: req.reason || '',
    displayName: req.displayName || '',
    avatar: req.avatar || ''
  });
  await ctx.env.AUTH.delete('request:' + username);
  await auditLog(ctx.env, ctx.auth.user.username, '批准申请', username + ' / ' + role);
  return json({ ok: true, message: '已批准 ' + username + '（' + role + '）' });
}

async function handleCreateUser(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const role = ['owner','super','editor','viewer'].indexOf(body.role) >= 0 ? body.role : 'editor';
  if (!canGrant(ctx.auth.user, role)) return fail('无权创建该等级的账号', 403);
  if (!validUsername(username)) return fail('用户名需 2–20 位，可用中英文、数字、下划线');
  const pwErr = passwordProblem(password);
  if (pwErr) return fail(pwErr);
  if (await kvGet(ctx.env, 'user:' + username)) return fail('该用户名已存在', 409);
  const salt = makeSalt();
  await kvPut(ctx.env, 'user:' + username, {
    username, salt,
    passHash: await hashPassword(password, salt),
    role, status: 'active',
    created: Date.now(),
    approvedBy: ctx.auth.user.username,
    note: body.note || '后台创建'
  });
  await auditLog(ctx.env, ctx.auth.user.username, '创建账号', username + ' / ' + role);
  return json({ ok: true, message: '已创建 ' + username + '（' + role + '）' });
}

async function handleListUsers(ctx) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const list = await ctx.env.AUTH.list({ prefix: 'user:' });
  const out = [];
  for (const k of list.keys) {
    const u = await kvGet(ctx.env, k.name);
    if (u) out.push({
      ...publicUser(u), status: u.status,
      approvedBy: u.approvedBy || '',
      deletedAt: u.deletedAt || 0,
      lastLogin: u.lastLogin || 0,
      scope: u.scope || []
    });
  }
  out.sort((a, b) => (a.joined || 0) - (b.joined || 0));
  return json({ ok: true, users: out });
}

async function handleSetStatus(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const me = ctx.auth.user;
  if (username === me.username) return fail('不能对自己执行此操作');
  const u = await kvGet(ctx.env, 'user:' + username);
  if (!u) return fail('用户不存在', 404);
  if (!canManage(me, u.role)) return fail('无权操作等级不低于自己的账号', 403);
  if (body.action === 'delete') {
    // 软删除：保留 30 天，可恢复
    u.status = 'deleted';
    u.deletedAt = Date.now();
    u.deletedBy = me.username;
    await kvPut(ctx.env, 'user:' + username, u, { expirationTtl: 30 * 24 * 3600 });
    await auditLog(ctx.env, me.username, '删除账号（可恢复）', username);
    return json({ ok: true, message: '已移除 ' + username + '（30 天内可恢复）' });
  }
  if (body.action === 'restore') {
    u.status = 'active';
    u.deletedAt = 0;
    u.deletedBy = '';
    await kvPut(ctx.env, 'user:' + username, u);
    await auditLog(ctx.env, me.username, '恢复账号', username);
    return json({ ok: true, message: '已恢复 ' + username });
  }
  u.status = body.action === 'disable' ? 'disabled' : 'active';
  await kvPut(ctx.env, 'user:' + username, u);
  await auditLog(ctx.env, me.username, u.status === 'active' ? '启用账号' : '停用账号', username);
  return json({ ok: true, message: '已' + (u.status === 'active' ? '启用' : '停用') + ' ' + username });
}

async function handleResetPassword(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const me = ctx.auth.user;
  const pwErr = passwordProblem(password);
  if (pwErr) return fail(pwErr);
  const u = await kvGet(ctx.env, 'user:' + username);
  if (!u) return fail('用户不存在', 404);

  if (username === me.username) {
    // 改自己的密码：必须验证原密码
    const oldPass = String(body.oldPassword || '');
    if (!oldPass) return fail('请输入原密码', 400);
    const h = await hashPassword(oldPass, u.salt);
    if (h !== u.passHash) return fail('原密码不正确', 403);
  } else if (!canManage(me, u.role)) {
    return fail('无权重置该账号的密码', 403);
  }
  const salt = makeSalt();
  u.salt = salt;
  u.passHash = await hashPassword(password, salt);
  await kvPut(ctx.env, 'user:' + username, u);
  await auditLog(ctx.env, me.username, username === me.username ? '修改自己的密码' : '重置他人密码', username);
  return json({ ok: true, message: '已重置 ' + username + ' 的密码' });
}

/* ---------- 版本历史 ---------- */
async function handleHistory(ctx, file) {
  if (!ctx.auth) return fail('未登录', 401);
  const dir = ctx.env.GITHUB_DIR || 'data';
  const list = await ghApi(ctx.env,
    `/repos/${ctx.env.GITHUB_REPO}/commits?path=${encodeURIComponent(dir + '/' + file)}&per_page=30`);
  const out = (list || []).map(c => ({
    sha: c.sha,
    short: c.sha.slice(0, 7),
    message: (c.commit && c.commit.message || '').split('\n')[0],
    date: c.commit && c.commit.author && c.commit.author.date,
    author: c.commit && c.commit.author && c.commit.author.name
  }));
  return json({ ok: true, commits: out });
}

async function handleVersion(ctx, file, ref) {
  if (!ctx.auth) return fail('未登录', 401);
  const dir = ctx.env.GITHUB_DIR || 'data';
  const data = await ghApi(ctx.env,
    `/repos/${ctx.env.GITHUB_REPO}/contents/${dir}/${file}?ref=${encodeURIComponent(ref)}`);
  const bin = atob((data.content || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return json({ ok: true, ref, sha: data.sha, text: new TextDecoder('utf-8').decode(bytes) });
}

/* ---------- 个人资料（中文名 + 头像） ---------- */
const AVATAR_MAX = 120 * 1024;   // 约 120KB 的 dataURL

async function handleProfile(ctx, body) {
  if (!ctx.auth) return fail('未登录', 401);
  const me = ctx.auth.user;
  const name = String(body.displayName || '').trim().slice(0, 24);
  const avatar = String(body.avatar || '');
  if (avatar && avatar.length > AVATAR_MAX) return fail('头像太大，请换一张小一点的', 413);
  if (avatar && !/^data:image\/(png|jpeg|webp);base64,/.test(avatar)) return fail('头像格式不正确');
  const rec = await kvGet(ctx.env, 'user:' + me.username);
  if (!rec) return fail('用户不存在', 404);
  rec.displayName = name;
  rec.avatar = avatar;
  await kvPut(ctx.env, 'user:' + me.username, rec);
  return json({ ok: true, message: '资料已更新', user: publicUser(rec) });
}

async function handleAdminProfile(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const rec = await kvGet(ctx.env, 'user:' + username);
  if (!rec) return fail('用户不存在', 404);
  if (body.displayName !== undefined) rec.displayName = String(body.displayName).trim().slice(0, 24);
  if (body.avatar !== undefined) {
    const avatar = String(body.avatar || '');
    if (avatar && avatar.length > AVATAR_MAX) return fail('头像太大', 413);
    rec.avatar = avatar;
  }
  await kvPut(ctx.env, 'user:' + username, rec);
  return json({ ok: true, message: '已更新 ' + username + ' 的资料' });
}

/* ---------- 后台图标 ---------- */
async function handleGetAdmLogo(ctx) {
  const rec = await kvGet(ctx.env, 'admin:logo');
  return json({ ok: true, data: (rec && rec.data) || '' });
}
async function handlePutAdmLogo(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const data = String(body.data || '');
  if (data && !/^data:image\/(png|jpeg|webp);base64,/.test(data)) return fail('格式不正确');
  if (data.length > 300 * 1024) return fail('图片太大（上限约 300KB）', 413);
  await kvPut(ctx.env, 'admin:logo', { data, updated: Date.now(), by: ctx.auth.user.username });
  await auditLog(ctx.env, ctx.auth.user.username, '更换后台图标', data ? '已更换' : '已恢复默认');
  return json({ ok: true, data, message: '后台图标已更新' });
}

/* ---------- 站点 logo ---------- */
async function handleGetLogo(ctx) {
  const rec = await kvGet(ctx.env, 'site:logo');
  if (!rec || !rec.data) {
    return new Response('not found', { status: 404 });
  }
  const m = String(rec.data).match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  if (!m) return new Response('bad logo', { status: 500 });
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, {
    headers: {
      'Content-Type': m[1],
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

async function handlePutLogo(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const data = String(body.data || '');
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(data)) return fail('格式不正确');
  if (data.length > 400 * 1024) return fail('图片太大（上限约 400KB）', 413);
  await kvPut(ctx.env, 'site:logo', { data, updated: Date.now(), by: ctx.auth.user.username });
  return json({ ok: true, message: '站点 logo 已更新' });
}

/* ---------- 细粒度授权 ---------- */
async function handleSetScope(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim().toLowerCase();
  const u = await kvGet(ctx.env, 'user:' + username);
  if (!u) return fail('用户不存在', 404);
  if (!canManage(ctx.auth.user, u.role)) return fail('无权修改该账号的权限', 403);
  const list = Array.isArray(body.scope) ? body.scope : [];
  u.scope = list.filter(x => DAILY_ALLOW.indexOf(x) >= 0);
  await kvPut(ctx.env, 'user:' + username, u);
  await auditLog(ctx.env, ctx.auth.user.username, '修改数据授权', username + ' → ' + (u.scope.join('、') || '全部日常数据'));
  return json({ ok: true, message: '已更新授权：' + (u.scope.join('、') || '全部日常数据'), scope: u.scope });
}

/* ---------- 登录设备管理 ---------- */
async function handleSessions(ctx) {
  if (!ctx.auth) return fail('未登录', 401);
  const me = ctx.auth.user.username;
  const isStaff = rank(ctx.auth.user.role) >= 3;
  const list = await ctx.env.AUTH.list({ prefix: 'session:', limit: 1000 });
  const out = [];
  for (const k of list.keys) {
    const s = await kvGet(ctx.env, k.name);
    if (!s) continue;
    if (!isStaff && s.username !== me) continue;
    out.push({
      token: k.name.replace('session:', '').slice(0, 8) + '…',
      full: isStaff || s.username === me ? k.name.replace('session:', '') : '',
      username: s.username,
      ip: s.ip || '',
      ua: s.ua || '',
      created: s.created || 0,
      lastSeen: s.lastSeen || 0,
      current: k.name === 'session:' + ctx.auth.token
    });
  }
  out.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  return json({ ok: true, sessions: out });
}

async function handleRevokeSession(ctx, body) {
  if (!ctx.auth) return fail('未登录', 401);
  const target = String(body.token || '');
  if (!target) return fail('缺少 token');
  const rec = await kvGet(ctx.env, 'session:' + target);
  if (!rec) return fail('会话不存在', 404);
  const isStaff = rank(ctx.auth.user.role) >= 3;
  if (!isStaff && rec.username !== ctx.auth.user.username) return fail('无权下线他人设备', 403);
  if (target === ctx.auth.token) return fail('不能用这个接口下线自己当前的会话，请点退出');
  await ctx.env.AUTH.delete('session:' + target);
  await auditLog(ctx.env, ctx.auth.user.username, '下线设备', rec.username + ' · ' + (rec.ip || ''));
  return json({ ok: true, message: '已下线该设备' });
}

/* ---------- 审计查询 ---------- */
async function handleAudit(ctx, url) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '60', 10) || 60, 200);
  const list = await ctx.env.AUTH.list({ prefix: 'audit:', limit: 200 });
  const keys = list.keys.map(k => k.name).sort().reverse().slice(0, limit);
  const out = [];
  for (const k of keys) {
    const v = await kvGet(ctx.env, k);
    if (v) out.push(v);
  }
  return json({ ok: true, logs: out });
}

/* ---------- 史书全本（登录后可见） ---------- */
async function handleHistoryFull(ctx) {
  if (!ctx.auth) return fail('请先登录后查看全本原文', 401);
  const rec = await kvGet(ctx.env, 'history:full');
  if (!rec || !rec.volumes) return fail('全本原文尚未导入', 404);
  return json({ ok: true, edition: rec.edition || '', volumes: rec.volumes });
}

/* ---------- 数据读写代理 ---------- */
const DAILY_ALLOW = ['site', 'news', 'timeline', 'events', 'zones', 'people',
  'surveys', 'faq', 'groups', 'emergency', 'banner', 'mod-list', 'mod-timeline', 'wiki', 'org'];

async function handleDataGet(ctx, file) {
  if (!ctx.auth) return fail('未登录', 401);
  const dir = ctx.env.GITHUB_DIR || 'data';
  const data = await ghApi(ctx.env, `/repos/${ctx.env.GITHUB_REPO}/contents/${dir}/${file}?ref=${encodeURIComponent(ctx.env.GITHUB_BRANCH || 'main')}`);
  const bin = atob((data.content || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return json({ ok: true, file, sha: data.sha, text: new TextDecoder('utf-8').decode(bytes) });
}

async function handleDataPut(ctx, file, body) {
  if (!ctx.auth) return fail('未登录', 401);
  const role = ctx.auth.user.role;
  const key = String(file).replace(/\.json$/, '');
  if (rank(role) < 3 && DAILY_ALLOW.indexOf(key) < 0) return fail('该文件对当前角色只读', 403);
  if (role === 'viewer') return fail('只读成员不能保存', 403);
  // 细粒度授权：若给该账号单独指定了可编辑文件，只允许这些
  const scope = Array.isArray(ctx.auth.user.scope) ? ctx.auth.user.scope : null;
  if (scope && scope.length && scope.indexOf(key) < 0) {
    return fail('你只被授权编辑：' + scope.join('、'), 403);
  }
  if (key === 'changelog' && role !== 'owner') return fail('更新日志仅网站总长可手动修改', 403);
  const text = String(body.text || '');
  try { JSON.parse(text); } catch (e) { return fail('JSON 语法错误：' + e.message); }
  const dir = ctx.env.GITHUB_DIR || 'data';
  const path = `/repos/${ctx.env.GITHUB_REPO}/contents/${dir}/${file}`;
  const payload = {
    message: body.message ? String(body.message).slice(0, 160) : `更新 ${dir}/${file}（${ctx.auth.user.username}）`,
    content: btoa(String.fromCharCode(...new TextEncoder().encode(text))),
    branch: ctx.env.GITHUB_BRANCH || 'main'
  };
  if (body.sha) payload.sha = body.sha;
  const res = await ghApi(ctx.env, path, { method: 'PUT', body: payload });
  await auditLog(ctx.env, ctx.auth.user.username, '提交数据', file + '（' + text.length + ' 字节）');
  if (role !== 'owner' && key !== 'changelog') {
    await appendAutoChangelog(ctx, file, body.message || ('更新 ' + dir + '/' + file));
  }
  return json({ ok: true, sha: res && res.content && res.content.sha, commit: res && res.commit && res.commit.sha });
}

/* ---------- 媒体库（KV 存储图片） ---------- */
function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function safeMediaName(raw, ext) {
  let base = String(raw || '').trim().replace(/\.[A-Za-z0-9]+$/, '');
  base = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!base) base = 'media-' + Date.now().toString(36);
  return base + '.' + ext;
}
async function handleMediaGet(ctx, name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name)) return new Response('bad name', { status: 400 });
  const rec = await kvGet(ctx.env, 'media:' + name);
  if (!rec || !rec.data) return new Response('not found', { status: 404 });
  return new Response(base64ToBytes(rec.data), { status: 200, headers: {
    'Content-Type': rec.contentType || 'image/webp',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Access-Control-Allow-Origin': '*'
  }});
}
async function handleMediaList(ctx) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const list = await ctx.env.AUTH.list({ prefix: 'media:', limit: 200 });
  const items = [];
  for (const k of list.keys) {
    const rec = await kvGet(ctx.env, k.name);
    if (!rec) continue;
    const name = k.name.slice(6);
    items.push({
      name,
      path: '/api/media/' + encodeURIComponent(name),
      size: rec.size || 0,
      contentType: rec.contentType || 'image/webp',
      uploaded: rec.uploaded || 0,
      by: rec.by || ''
    });
  }
  items.sort((a, b) => (b.uploaded || 0) - (a.uploaded || 0));
  return json({ ok: true, items });
}
async function handleMediaUpload(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const m = String(body.data || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return fail('只支持 PNG / JPEG / WebP 图片');
  if (m[2].length > 2 * 1024 * 1024) return fail('图片太大（上限约 1.5MB）', 413);
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const name = safeMediaName(body.name, ext);
  const size = Math.floor(m[2].length * 3 / 4);
  const rec = { data: m[2], contentType: 'image/' + m[1], size, uploaded: Date.now(), by: ctx.auth.user.username };
  await kvPut(ctx.env, 'media:' + name, rec);
  await auditLog(ctx.env, ctx.auth.user.username, '上传媒体', name + '（' + Math.round(size / 1024) + 'KB）');
  return json({ ok: true, name, path: '/api/media/' + encodeURIComponent(name), size, contentType: rec.contentType });
}
async function handleMediaDelete(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const name = String(body.name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name)) return fail('媒体名称不合法');
  await ctx.env.AUTH.delete('media:' + name);
  await auditLog(ctx.env, ctx.auth.user.username, '删除媒体', name);
  return json({ ok: true, message: '已删除 ' + name });
}

/* ---------- 自动更新日志（非网站总长的数据提交） ---------- */
async function appendAutoChangelog(ctx, file, message) {
  try {
    const dir = ctx.env.GITHUB_DIR || 'data';
    const path = `/repos/${ctx.env.GITHUB_REPO}/contents/${dir}/changelog.json`;
    const cur = await ghApi(ctx.env, path, { method: 'GET' });
    let doc = {};
    try { doc = JSON.parse(fromBase64Utf8(cur.content)); } catch (e) {}
    if (!Array.isArray(doc.auto)) doc.auto = [];
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const p2 = n => String(n).padStart(2, '0');
    const stamp = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
    doc.auto.unshift({
      version: '自动',
      date: stamp,
      title: ctx.auth.user.username + ' 更新了 ' + file,
      items: [message || ('提交 ' + dir + '/' + file)]
    });
    doc.auto = doc.auto.slice(0, 100);
    doc.updated = stamp;
    await ghApi(ctx.env, path, { method: 'PUT', body: {
      message: '自动更新日志：' + ctx.auth.user.username + ' 更新 ' + file,
      content: toBase64Utf8(JSON.stringify(doc, null, 2)),
      branch: ctx.env.GITHUB_BRANCH || 'main',
      sha: cur.sha
    } });
  } catch (e) {}
}

/* ---------- 忘记密码 / 重置申请 ---------- */
async function revokeUserSessions(env, username) {
  try {
    const list = await env.AUTH.list({ prefix: 'session:', limit: 1000 });
    for (const k of list.keys) {
      const sess = await kvGet(env, k.name);
      if (sess && sess.username === username) await env.AUTH.delete(k.name);
    }
  } catch (e) {}
}
async function handleForgotPassword(ctx, body) {
  const raw = String(body.username || '').trim();
  if (!raw) return fail('请输入账号');
  const password = String(body.password || '');
  const pwErr = passwordProblem(password);
  if (pwErr) return fail(pwErr);
  let username = raw;
  let u = await kvGet(ctx.env, 'user:' + username);
  if (!u) {
    const lower = raw.toLowerCase();
    if (lower !== raw) { u = await kvGet(ctx.env, 'user:' + lower); if (u) username = lower; }
  }
  if (!u) return fail('账号不存在', 404);
  if (u.status !== 'active') return fail('该账号当前不可用，请联系管理员', 403);
  const salt = makeSalt();
  const rec = {
    username,
    displayName: u.displayName || '',
    salt,
    passHash: await hashPassword(password, salt),
    reason: String(body.reason || '').slice(0, 200),
    created: Date.now()
  };
  await kvPut(ctx.env, 'reset:' + username, rec, 7 * 24 * 3600);
  await auditLog(ctx.env, username, '申请重置密码', rec.reason || '忘记密码');
  return json({ ok: true, message: '已提交密码重置申请，等待超级管理员审批' });
}
async function handleListResets(ctx) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const list = await ctx.env.AUTH.list({ prefix: 'reset:', limit: 200 });
  const out = [];
  for (const k of list.keys) {
    const rec = await kvGet(ctx.env, k.name);
    if (rec) out.push({ username: rec.username, displayName: rec.displayName || '', reason: rec.reason || '', created: rec.created || 0 });
  }
  out.sort((a, b) => (b.created || 0) - (a.created || 0));
  return json({ ok: true, requests: out });
}
async function handleResetApprove(ctx, body) {
  if (!isStaff(ctx.auth && ctx.auth.user)) return fail('需要超级管理员及以上权限', 403);
  const username = String(body.username || '').trim();
  const rec = await kvGet(ctx.env, 'reset:' + username);
  if (!rec) return fail('没有待处理的申请', 404);
  const u = await kvGet(ctx.env, 'user:' + username);
  if (!u) return fail('用户不存在', 404);
  if (!canManage(ctx.auth.user, u.role)) return fail('无权处理该账号的密码重置', 403);
  if (body.action === 'reject') {
    await ctx.env.AUTH.delete('reset:' + username);
    await auditLog(ctx.env, ctx.auth.user.username, '拒绝重置密码', username);
    return json({ ok: true, message: '已拒绝 ' + username + ' 的密码重置申请' });
  }
  if (body.action !== 'approve') return fail('未知操作');
  u.salt = rec.salt;
  u.passHash = rec.passHash;
  u.pwResetAt = Date.now();
  await kvPut(ctx.env, 'user:' + username, u);
  await ctx.env.AUTH.delete('reset:' + username);
  await revokeUserSessions(ctx.env, username);
  await auditLog(ctx.env, ctx.auth.user.username, '批准重置密码', username);
  return json({ ok: true, message: '已重置 ' + username + ' 的密码，旧会话已下线' });
}

/* ---------- 路由 ---------- */
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': url.origin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
    }});
  }

  let body = {};
  if (request.method === 'POST' || request.method === 'PUT') {
    try { body = await request.json(); } catch (e) { body = {}; }
  }

  try {
    if (path === 'ping') return json({ ok: true, now: Date.now() });
    if (path === 'register' && request.method === 'POST') return await handleRegister(context, body);
    if (path === 'login' && request.method === 'POST') return await handleLogin(context, body);
    if (path === 'members') return await handleMembers(context);
    if (path === 'password/forgot' && request.method === 'POST') return await handleForgotPassword(context, body);
    const mMedia = path.match(/^media\/([A-Za-z0-9][A-Za-z0-9._-]{0,80})$/);
    if (mMedia && request.method === 'GET') return await handleMediaGet(context, mMedia[1]);

    const auth = await authUser(request, env);
    context.auth = auth;

    if (path === 'me') return await handleMe(context);
    if (path === 'history/full' && request.method === 'GET') return await handleHistoryFull(context);
    if (path === 'media' && request.method === 'GET') return await handleMediaList(context);
    if (path === 'media/upload' && request.method === 'POST') return await handleMediaUpload(context, body);
    if (path === 'media/delete' && request.method === 'POST') return await handleMediaDelete(context, body);
    if (path === 'logout' && request.method === 'POST') return await handleLogout(context);
    if (path === 'admin/requests') return await handleRequests(context);
    if (path === 'admin/resets' && request.method === 'GET') return await handleListResets(context);
    if (path === 'admin/reset-approve' && request.method === 'POST') return await handleResetApprove(context, body);
    if (path === 'admin/approve' && request.method === 'POST') return await handleApprove(context, body);
    if (path === 'admin/create' && request.method === 'POST') return await handleCreateUser(context, body);
    if (path === 'admin/users') return await handleListUsers(context);
    if (path === 'admin/status' && request.method === 'POST') return await handleSetStatus(context, body);
    if (path === 'admin/password' && request.method === 'POST') return await handleResetPassword(context, body);
    if (path === 'me/profile' && request.method === 'PUT') return await handleProfile(context, body);
    if (path === 'admin/profile' && request.method === 'POST') return await handleAdminProfile(context, body);
    if (path === 'admin/audit' && request.method === 'GET') return await handleAudit(context, url);
    if (path === 'admin/logo' && request.method === 'GET') return await handleGetAdmLogo(context);
    if (path === 'admin/logo' && request.method === 'PUT') return await handlePutAdmLogo(context, body);
    if (path === 'admin/scope' && request.method === 'POST') return await handleSetScope(context, body);
    if (path === 'admin/sessions' && request.method === 'GET') return await handleSessions(context);
    if (path === 'admin/sessions/revoke' && request.method === 'POST') return await handleRevokeSession(context, body);
    if (path === 'site/logo' && request.method === 'GET') return await handleGetLogo(context);
    if (path === 'site/logo' && request.method === 'PUT') return await handlePutLogo(context, body);

    const mHist = path.match(/^admin\/history\/([\w.-]+\.json)$/);
    if (mHist && request.method === 'GET') return await handleHistory(context, mHist[1]);
    const mVer = path.match(/^admin\/version\/([\w.-]+\.json)$/);
    if (mVer && request.method === 'GET') return await handleVersion(context, mVer[1], url.searchParams.get('ref') || 'HEAD');

    const mData = path.match(/^data\/([\w.-]+\.json)$/);
    if (mData) {
      if (request.method === 'GET') return await handleDataGet(context, mData[1]);
      if (request.method === 'PUT') return await handleDataPut(context, mData[1], body);
    }

    return fail('接口不存在：/' + path, 404);
  } catch (e) {
    return fail(e.message || '服务器错误', e.status || 500);
  }
}
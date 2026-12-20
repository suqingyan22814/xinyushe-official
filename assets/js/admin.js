/* 新雨社数据后台 v0.3
 * 账号登录（Pages Functions + KV）· 云端/本地双数据源 · 成员审批
 */
(function () {
    'use strict';

    /* 全局错误可见化：脚本一报错就直接显示出来，不再静默失败 */
    (function () {
        var errLog = [];
        function showErr(text) {
            errLog.push(text);
            var bar = document.getElementById('jsErrorBar');
            if (!bar) {
                bar = document.createElement('div');
                bar.id = 'jsErrorBar';
                bar.className = 'js-error-bar';
                bar.innerHTML =
                    '<div class="js-error-head">' +
                      '<b>后台出错了</b>' +
                      '<span class="js-error-hint">把这段复制发给维护者即可定位</span>' +
                      '<button class="js-error-btn" id="jsErrCopy">复制</button>' +
                      '<button class="js-error-btn" id="jsErrClose">关闭</button>' +
                    '</div>' +
                    '<pre class="js-error-body" id="jsErrBody"></pre>';
                document.body.appendChild(bar);
                bar.querySelector('#jsErrClose').onclick = function () { bar.remove(); };
                bar.querySelector('#jsErrCopy').onclick = function () {
                    var txt = buildErrReport();
                    try {
                        navigator.clipboard.writeText(txt);
                        bar.querySelector('#jsErrCopy').textContent = '已复制';
                    } catch (e) {
                        var ta = document.createElement('textarea');
                        ta.value = txt; document.body.appendChild(ta); ta.select();
                        try { document.execCommand('copy'); bar.querySelector('#jsErrCopy').textContent = '已复制'; } catch (e2) {}
                        ta.remove();
                    }
                };
            }
            var body = bar.querySelector('#jsErrBody');
            if (body) body.textContent = errLog.slice(-6).join('\n\n');
        }
        function buildErrReport() {
            var ua = navigator.userAgent || '';
            return '=== 新雨社后台错误报告 ===\n' +
                '时间：' + new Date().toLocaleString() + '\n' +
                '页面：' + location.href + '\n' +
                '账号：' + ((state && state.user && state.user.username) || '未登录') + '\n' +
                '设备：' + ua.slice(0, 120) + '\n' +
                '--- 错误 ---\n' + errLog.join('\n\n');
        }
        window.__buildErrReport = buildErrReport;
        window.addEventListener('error', function (e) {
            showErr('脚本错误：' + (e.message || '') + '\n' +
                String(e.filename || '').split('/').pop() + ':' + (e.lineno || '') + ':' + (e.colno || ''));
        });
        window.addEventListener('unhandledrejection', function (e) {
            var r = e.reason;
            showErr('异步错误：' + (r && r.message ? r.message : String(r)));
        });
        window.__showAdminError = showErr;
    })();

    var API = '../api';
    var TOKEN_KEY = 'xinyushe-admin-token';
    var FAIL_KEY = 'xinyushe-admin-fails';
    var FAIL_LIMIT = 5;
    var FILE_LIST = ['site', 'banner', 'news', 'timeline', 'people', 'zones', 'events',
        'mod-list', 'mod-timeline', 'wiki', 'faq', 'history-volumes', 'org',
        'surveys', 'emergency', 'groups', 'archive', 'changelog', 'theme', 'ui'];
    /* 角色定义：owner=网站总长 > super=超级管理员 > editor=管理 > viewer=只读 */
    var ROLE_NAME = { owner: '网站总长', super: '超级管理员', editor: '管理', viewer: '只读' };
    var ROLE_RANK = { owner: 4, super: 3, editor: 2, viewer: 1 };

    var DAILY_ALLOW = ['site', 'news', 'timeline', 'events', 'zones', 'people',
        'surveys', 'faq', 'groups', 'emergency', 'banner', 'mod-list', 'mod-timeline', 'wiki', 'org'];

    var state = {
        token: null,
        user: null,
        mode: 'cloud',
        files: [],
        current: null,
        original: '',
        local: {},
        requests: [],
        users: []
    };

    function $(id) { return document.getElementById(id); }
    function hide(el, v) { if (el) el.classList.toggle('hide', !!v); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /* 中文对话框：替代浏览器原生的英文 OK/Cancel */
    function dialog(opts) {
        return new Promise(function (resolve) {
            var mask = document.createElement('div');
            mask.className = 'xy-dialog-mask';
            var box = document.createElement('div');
            box.className = 'xy-dialog';
            var title = document.createElement('h3');
            title.textContent = opts.title || '提示';
            box.appendChild(title);
            if (opts.body) {
                var p = document.createElement('p');
                p.textContent = opts.body;
                box.appendChild(p);
            }
            var input = null;
            if (opts.input) {
                input = document.createElement('input');
                input.type = opts.inputType || 'text';
                input.placeholder = opts.placeholder || '';
                input.value = opts.value || '';
                box.appendChild(input);
            }
            var row = document.createElement('div');
            row.className = 'xy-dialog-btns';
            var cancel = document.createElement('button');
            cancel.className = 'btn';
            cancel.textContent = opts.cancelText || '取消';
            var ok = document.createElement('button');
            ok.className = 'btn primary';
            ok.textContent = opts.okText || '确定';
            if (opts.danger) ok.classList.add('danger');
            row.appendChild(cancel);
            row.appendChild(ok);
            box.appendChild(row);
            mask.appendChild(box);
            document.body.appendChild(mask);
            if (input) setTimeout(function () { input.focus(); }, 30);
            function close(v) { mask.remove(); resolve(v); }
            cancel.addEventListener('click', function () { close(null); });
            ok.addEventListener('click', function () {
                close(opts.input ? (input.value || '') : true);
            });
            if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') close(input.value || ''); });
            document.addEventListener('keydown', function esc(e) {
                if (e.key === 'Escape') { document.removeEventListener('keydown', esc); close(null); }
            });
        });
    }

    function log(msg, tone) {
        var box = $('logList');
        if (!box) return;
        var li = document.createElement('li');
        var t = new Date();
        var p2 = n => String(n).padStart(2, '0');
        var color = tone === 'err' ? ' style="color:var(--seal)"' : tone === 'ok' ? ' style="color:var(--ok)"' : '';
        li.innerHTML = '<time>' + p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds()) +
            '</time><span' + color + '>' + esc(msg) + '</span>';
        box.insertBefore(li, box.firstChild);
        while (box.children.length > 120) box.removeChild(box.lastChild);
    }

    function msg(text, tone) {
        var el = $('editMsg');
        el.textContent = text || '';
        el.className = 'adm-msg' + (tone ? ' ' + tone : '');
    }

    /* ---------- API ---------- */
    function api(path, opts) {
        opts = opts || {};
        var headers = { 'Content-Type': 'application/json' };
        if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
        return fetch(API + path, {
            method: opts.method || 'GET',
            headers: headers,
            body: opts.body ? JSON.stringify(opts.body) : undefined
        }).then(function (r) {
            return r.text().then(function (txt) {
                var data = null;
                try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
                if (!r.ok || (data && data.ok === false)) {
                    var err = new Error((data && data.error) || ('HTTP ' + r.status));
                    err.status = r.status;
                    err.data = data || {};
                    if (r.status === 401 && path !== '/login') {
                        try { localStorage.removeItem(TOKEN_KEY); } catch (e2) {}
                        state.token = null; state.user = null;
                        showScreen('loginScreen');
                        var le = $('loginErr');
                        if (le) le.textContent = '登录已过期，请重新登录';
                    }
                    throw err;
                }
                return data;
            });
        });
    }

    /* ---------- 登录 / 申请 ---------- */
    function showScreen(id) {
        ['loginScreen', 'applyScreen', 'resetScreen'].forEach(function (k) { hide($(k), k !== id); });
    }

    function doLogin() {
        var u = $('loginUser').value.trim().toLowerCase();
        var p = $('loginPass').value;
        if (!u || !p) { $('loginErr').textContent = '请填写账号和密码'; return; }
        $('loginBtn').disabled = true;
        $('loginErr').textContent = '登录中…';
        api('/login', { method: 'POST', body: { username: u, password: p } })
            .then(function (r) {
                state.token = r.token;
                state.user = r.user;
                try { localStorage.setItem(TOKEN_KEY, r.token); localStorage.removeItem(FAIL_KEY); } catch (e) {}
                enterApp();
            })
            .catch(function (e) {
                $('loginBox').classList.add('shake');
                setTimeout(function () { $('loginBox').classList.remove('shake'); }, 320);
                var d = e.data || {};
                if (e.status === 429) {
                    var sec = d.retryAfter || 900;
                    $('loginErr').textContent = '尝试次数过多，已锁定 ' + Math.ceil(sec / 60) + ' 分钟';
                    $('loginBtn').disabled = true;
                    var left = sec;
                    var timer = setInterval(function () {
                        left -= 1;
                        if (left <= 0) {
                            clearInterval(timer);
                            $('loginBtn').disabled = false;
                            $('loginErr').textContent = '';
                            return;
                        }
                        $('loginErr').textContent = '尝试次数过多，还需 ' + Math.ceil(left / 60) + ' 分钟';
                    }, 1000);
                    log('登录被锁定 ' + Math.ceil(sec / 60) + ' 分钟', 'err');
                    return;
                }
                $('loginErr').textContent = d.left !== undefined
                    ? (e.message + '（还可再试 ' + d.left + ' 次）')
                    : e.message;
                bumpFail(e.message);
            })
            .then(function () { $('loginBtn').disabled = false; });
    }

    // 连续输错：达到 5 次转入彩蛋页
    function bumpFail(reason) {
        var n = 0;
        try { n = parseInt(localStorage.getItem(FAIL_KEY) || '0', 10) || 0; } catch (e) {}
        n += 1;
        try { localStorage.setItem(FAIL_KEY, String(n)); } catch (e) {}
        log('登录失败 ' + n + ' 次：' + reason, 'err');
        if (n >= FAIL_LIMIT) {
            try { localStorage.removeItem(FAIL_KEY); } catch (e) {}
            $('loginErr').textContent = '尝试次数过多，正在核验访问来源…';
            setTimeout(function () { location.href = 'index.html?trap=1'; }, 700);
            return;
        }
        var left = FAIL_LIMIT - n;
        $('loginErr').textContent = (reason || '账号或密码不正确') + '（再错 ' + left + ' 次将触发访问核验）';
    }

    var applyAvatarData = '';

    function doApply() {
        var u = $('applyUser').value.trim();
        var displayName = $('applyName').value.trim();
        var p = $('applyPass').value;
        var reason = $('applyReason').value.trim();
        if (!u || !p) { $('applyErr').textContent = '账号和密码都要填'; return; }
        if (!/^[\u4e00-\u9fa5A-Za-z0-9_-]{2,20}$/.test(u)) {
            $('applyErr').textContent = '账号需 2–20 位，可用中英文、数字、下划线';
            return;
        }
        var pwBad = passwordProblem(p);
        if (pwBad) { $('applyErr').textContent = pwBad; return; }
        $('applyBtn').disabled = true;
        $('applyErr').textContent = '提交中…';
        api('/register', { method: 'POST', body: {
            username: u, password: p, reason: reason,
            displayName: displayName, avatar: applyAvatarData
        } })
            .then(function (r) {
                $('applyErr').textContent = r.message || '已提交，等待审批';
                log('提交编辑权限申请：' + u, 'ok');
                setTimeout(function () { showScreen('loginScreen'); $('loginErr').textContent = '申请已提交，等超级管理员审批'; }, 1400);
            })
            .catch(function (e) { $('applyErr').textContent = e.message; })
            .then(function () { $('applyBtn').disabled = false; });
    }

    function doResetRequest() {
        var u = $('resetUser').value.trim();
        var p = $('resetPass').value;
        var p2 = $('resetPass2').value;
        var reason = $('resetReason').value.trim();
        var err = $('resetErr');
        err.style.color = '';
        if (!u || !p) { err.textContent = '账号和新密码都要填'; return; }
        if (p !== p2) { err.textContent = '两次输入的新密码不一致'; return; }
        var pwBad = passwordProblem(p);
        if (pwBad) { err.textContent = pwBad; return; }
        $('resetBtn').disabled = true;
        err.textContent = '提交中…';
        api('/password/forgot', { method: 'POST', body: { username: u, password: p, reason: reason } })
            .then(function () {
                err.style.color = '#2e7d32';
                err.textContent = '申请已提交，等待超级管理员审批。审批通过后即可用新密码登录。';
                $('resetPass').value = '';
                $('resetPass2').value = '';
            })
            .catch(function (e) { err.textContent = e.message; })
            .then(function () { $('resetBtn').disabled = false; });
    }

    function enterApp() {
        try {
            enterAppInner();
        } catch (e) {
            if (window.__showAdminError) {
                window.__showAdminError('登录后初始化失败：' + (e && e.message ? e.message : e) +
                    '\nstate.user = ' + JSON.stringify(state.user));
            }
            console.error(e);
        }
    }

    function enterAppInner() {
        if (!state.user || !state.user.role) { showScreen('loginScreen'); return; }
        hide($('loginScreen'), true);
        hide($('applyScreen'), true);
        $('appRoot').classList.remove('hide');
        var u = state.user;
        var badge = $('roleBadge');
        var label = ROLE_NAME[u.role] || u.role;
        badge.textContent = (u.displayName || u.username) + ' · ' + label;
        badge.className = 'role-badge ' + u.role;
        var isStaff = (ROLE_RANK[u.role] || 0) >= 3;
        $('appSub').textContent = u.role === 'owner'
            ? '网站总长 · 全部权限，且可以移除任何其他人'
            : u.role === 'super'
                ? '超级管理员 · 全部数据 + 管理编辑与只读成员'
                : (u.role === 'viewer' ? '只读 · 可查看不可保存' : '管理 · 日常数据维护');
        log('登录成功：' + u.username + '（' + label + '）', 'ok');
        hide($('cardCreate'), !isStaff);
        hide($('cardRequests'), !isStaff);
        var self = $('selfName');
        if (self) self.textContent = (u.displayName ? u.displayName + '（' + u.username + '）' : u.username);
        renderMyProfile();
        applyRoleOptions();
        loadAdmLogo();
        hide($('cardLogo'), !isStaff);
        loadFileList();
        openFromQuery();
    }

    // 主页「✎ 编辑」跳转过来时自动打开对应文件
    function openFromQuery() {
        var file = null;
        try { file = new URLSearchParams(location.search).get('file'); } catch (e) {}
        if (!file) return;
        var key = String(file).replace(/\.json$/, '');
        if (FILE_LIST.indexOf(key) < 0) return;
        setTimeout(function () {
            var role = state.user && state.user.role;
            if (role !== 'super' && DAILY_ALLOW.indexOf(key) < 0) {
                log('该文件对当前角色只读：' + key, 'err');
                return;
            }
            openFile(key);
            log('从主页跳转，已打开 ' + key, 'ok');
        }, 240);
    }

    function doLogout() {
        api('/logout', { method: 'POST' }).catch(function () {});
        try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
        setTimeout(function () { location.reload(); }, 120);
    }

    function restoreSession() {
        var t = null;
        try { t = localStorage.getItem(TOKEN_KEY); } catch (e) {}
        if (!t) return false;
        state.token = t;
        api('/me').then(function (r) {
            if (!r || !r.user || !r.user.role) throw new Error('会话数据不完整');
            state.user = r.user;
            enterApp();
        }).catch(function (e) {
            // 关键：失败必须回到登录页，不能停在半残的界面
            try { localStorage.removeItem(TOKEN_KEY); } catch (err) {}
            state.token = null;
            state.user = null;
            showScreen('loginScreen');
            var le = $('loginErr');
            if (le) le.textContent = '登录已过期，请重新登录';
            log('会话失效：' + (e && e.message ? e.message : '未知'), 'err');
        });
        return true;
    }

    /* ---------- 文件列表 ---------- */
    function loadFileList() {
        if (state.mode === 'local') { loadLocal(); return; }
        state.files = FILE_LIST.map(function (k) { return { name: k + '.json', size: 0 }; });
        renderFiles();
        msg('云端模式：点左侧文件载入', '');
    }

    function renderFiles() {
        var ul = $('fileList');
        ul.innerHTML = '';
        if (!state.files.length) {
            ul.innerHTML = '<li style="cursor:default;color:var(--ink-muted)">暂无文件</li>';
            return;
        }
        state.files.forEach(function (f) {
            var name = f.name, key = name.replace(/\.json$/i, '');
            var li = document.createElement('li');
            var role = state.user ? state.user.role : '';
            var locked = role === 'owner' ? false : (key === 'changelog' ? true : (role === 'super' ? false : DAILY_ALLOW.indexOf(key) < 0));
            li.textContent = key + (locked ? ' 🔒' : '');
            if (f.size) {
                var sz = document.createElement('span');
                sz.textContent = (f.size / 1024).toFixed(0) + 'K';
                li.appendChild(sz);
            }
            li.dataset.name = name;
            if (state.current === name) li.className = 'active';
            li.addEventListener('click', function () { openFile(key); });
            ul.appendChild(li);
        });
    }

    /* ---------- 打开 / 保存 ---------- */
    function openFile(key) {
        var name = key + '.json';
        if (state.mode === 'local') {
            var txt = state.local[key];
            if (txt === undefined) { msg('本地数据未载入', 'err'); return; }
            setEditor(name, txt, '本地快照');
            return;
        }
        msg('读取中…');
        api('/data/' + name).then(function (r) {
            var pretty = r.text;
            try { pretty = JSON.stringify(JSON.parse(r.text), null, 2); } catch (e) {}
            state.sha = r.sha;
            setEditor(name, pretty, '云端 · sha ' + String(r.sha).slice(0, 7));
            msg('已载入 ' + (pretty.length / 1024).toFixed(1) + ' KB', 'ok');
        }).catch(function (e) {
            msg('读取失败：' + e.message, 'err');
            log('读取 ' + name + ' 失败：' + e.message, 'err');
        });
    }

    function setEditor(name, text, note) {
        closeForm();
        state.current = name;
        state.original = text;
        $('editor').value = text;
        $('editorTitle').textContent = name + '　·　' + note;
        hide($('diffBox'), true);
        renderFiles();
    }

    function loadLocal() {
        msg('读取本地快照…');
        var jobs = FILE_LIST.map(function (k) {
            return fetch('../data/' + k + '.json', { cache: 'no-store' })
                .then(function (r) { if (!r.ok) throw new Error(k); return r.text(); })
                .then(function (t) {
                    var pretty = t;
                    try { pretty = JSON.stringify(JSON.parse(t), null, 2); } catch (e) {}
                    state.local[k] = pretty;
                    return { name: k + '.json', size: t.length };
                })
                .catch(function () { return null; });
        });
        Promise.all(jobs).then(function (list) {
            state.files = list.filter(Boolean);
            renderFiles();
            msg('本地快照已载入 ' + state.files.length + ' 个文件（不可提交）', 'ok');
        });
    }

    function doSave() {
        if (state.mode === 'local') { msg('本地快照不能提交，请切换到云端', 'err'); return; }
        if (!state.current) { msg('先选择文件', 'err'); return; }
        if (state.user.role === 'viewer') { msg('只读成员不能保存', 'err'); return; }
        var parsed;
        try { parsed = JSON.parse($('editor').value); } catch (e) { msg('语法错误：' + e.message, 'err'); return; }
        var text = JSON.stringify(parsed, null, 2);
        $('btnSave').disabled = true;
        msg('提交中…');
        api('/data/' + state.current, { method: 'PUT', body: { text: text, sha: state.sha } })
            .then(function (r) {
                if (r.sha) state.sha = r.sha;
                state.original = text;
                $('editorTitle').textContent = state.current + '　·　云端 · sha ' + String(r.sha || '').slice(0, 7);
                msg('已提交仓库，部署后生效', 'ok');
                log('提交 ' + state.current + ' · ' + String(r.commit || '').slice(0, 7), 'ok');
            })
            .catch(function (e) {
                msg('提交失败：' + e.message, 'err');
                log('提交失败：' + e.message, 'err');
            })
            .then(function () { $('btnSave').disabled = false; });
    }

    /* ---------- 成员行渲染（筛选与全量共用） ---------- */
    function memberRowHtml(m) {
        if (!state.user || !state.user.username) return '';
        var role = ROLE_NAME[m.role] || m.role;
        var d = new Date(m.joined || Date.now());
        var date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        var isMe = m.username === state.user.username;
        var myRank = ROLE_RANK[state.user.role] || 0;
        var targetRank = ROLE_RANK[m.role] || 0;
        var canManage = state.user.role === 'owner' ? true : (myRank === 3 ? targetRank <= 2 : false);
        var acts = '';
        if (canManage) {
            acts += '<span class="mem-act" data-u="' + esc(m.username) + '" data-a="profile">改资料</span>' +
                    '<span class="mem-act" data-u="' + esc(m.username) + '" data-a="reset">改密</span>';
            if (m.role === 'editor') {
                acts += '<span class="mem-act" data-u="' + esc(m.username) + '" data-a="scope">授权</span>';
            }
            if (!isMe) {
                acts += '<span class="mem-act" data-u="' + esc(m.username) + '" data-a="disable">停用</span>' +
                        '<span class="mem-act danger" data-u="' + esc(m.username) + '" data-a="delete">移除</span>';
            }
        }
        if (isMe) acts = '<span class="mem-me">我</span>' + acts;
        var shown = m.displayName || m.username;
        var av = m.avatar
            ? '<img class="mem-ava" src="' + m.avatar + '" alt="">'
            : '<span class="mem-ava initial">' + esc(shown.slice(0, 1).toUpperCase()) + '</span>';
        var ll = m.lastLogin ? new Date(m.lastLogin) : null;
        var llText = ll ? (ll.getFullYear() + '-' + String(ll.getMonth() + 1).padStart(2, '0') + '-' + String(ll.getDate()).padStart(2, '0')) : '';
        return '<div class="mem-row">' + av + '<b>' + esc(shown) + '</b>' +
            (m.displayName ? '<em>@' + esc(m.username) + '</em>' : '') +
            '<em>' + role + '</em><span class="mem-date">入 ' + date + '</span>' +
            (llText ? '<span class="mem-date">最后 ' + llText + '</span>' : '') + acts + '</div>';
    }

    function bindMemberActions(box) {
        box.querySelectorAll('.mem-act').forEach(function (el) {
            el.addEventListener('click', function () { handleMemberAction(el.dataset.u, el.dataset.a); });
        });
    }

    var SCOPE_FILES = [
        ['news', '公告'], ['timeline', '大事记'], ['events', '事件专题'],
        ['zones', '分区'], ['people', '人物'], ['surveys', '普查表'],
        ['faq', '问答'], ['groups', '群入口'], ['wiki', '百科'],
        ['emergency', '治理看板'], ['site', '站点信息'], ['banner', '横幅'],
        ['mod-list', 'MOD 清单'], ['mod-timeline', 'MOD 年表'], ['org', '组织架构']
    ];

    function handleMemberAction(u, a) {
        if (a === 'scope') {
            var cur = {};
            (state.memberList || []).forEach(function (m) { if (m.username === u) cur = m; });
            var list = (cur.scope || []);
            var html = '<div class="scope-grid">' + SCOPE_FILES.map(function (f) {
                var checked = list.indexOf(f[0]) >= 0 ? ' checked' : '';
                return '<label class="scope-item"><input type="checkbox" value="' + f[0] + '"' + checked + '><span>' + f[1] + '</span></label>';
            }).join('') + '</div>' +
            '<p class="adm-note" style="margin-top:8px">不勾选任何一项 = 允许编辑全部日常数据</p>';
            var mask = document.createElement('div');
            mask.className = 'xy-dialog-mask';
            mask.innerHTML = '<div class="xy-dialog"><h3>数据授权 · ' + esc(u) + '</h3>' +
                '<p>勾选他只能编辑的文件，其他的会变成只读。</p>' + html +
                '<div class="xy-dialog-btns"><button class="btn" data-act="cancel">取消</button>' +
                '<button class="btn primary" data-act="ok">保存授权</button></div></div>';
            document.body.appendChild(mask);
            mask.querySelector('[data-act="cancel"]').onclick = function () { mask.remove(); };
            mask.querySelector('[data-act="ok"]').onclick = function () {
                var picked = [];
                mask.querySelectorAll('input[type=checkbox]:checked').forEach(function (c) { picked.push(c.value); });
                api('/admin/scope', { method: 'POST', body: { username: u, scope: picked } })
                    .then(function (r) {
                        log(r.message, 'ok');
                        mask.remove();
                        dialog({ title: '已保存', body: r.message, okText: '好' });
                        loadMembers();
                    })
                    .catch(function (e) { dialog({ title: '保存失败', body: e.message, okText: '知道了' }); });
            };
            return;
        }
        if (a === 'profile') {
            dialog({
                title: '修改 ' + u + ' 的资料',
                body: '输入新的显示名称（支持中文，留空则清除）',
                input: true,
                placeholder: '例如 青喧（晦雪）',
                okText: '下一步：换头像'
            }).then(function (name) {
                if (name === null) return;
                var picker = document.createElement('input');
                picker.type = 'file';
                picker.accept = 'image/*';
                picker.onchange = function () {
                    readImageAsDataURL(picker.files[0], 160).then(function (avatar) {
                        return api('/admin/profile', { method: 'POST', body: { username: u, displayName: name, avatar: avatar } });
                    }).then(function (r) {
                        log(r.message, 'ok'); loadMembers();
                        dialog({ title: '已更新', body: r.message, okText: '好' });
                    }).catch(function (e) {
                        dialog({ title: '更新失败', body: e.message, okText: '知道了' });
                    });
                };
                picker.click();
            });
            return;
        }
        if (a === 'reset') {
            dialog({
                title: '重置密码', body: '给 ' + u + ' 设置一个新密码（至少 6 位）',
                input: true, placeholder: '输入新密码', okText: '确认重置'
            }).then(function (np) {
                if (!np) return;
                if (np.length < 6) { dialog({ title: '密码太短', body: '至少 6 位', okText: '知道了' }); return; }
                api('/admin/password', { method: 'POST', body: { username: u, password: np } })
                    .then(function (r) {
                        log(r.message, 'ok');
                        dialog({ title: '已重置', body: '把新密码私下告诉 ' + u + '，让他登录后自己改。', okText: '好' });
                    })
                    .catch(function (e) { dialog({ title: '重置失败', body: e.message, okText: '知道了' }); });
            });
            return;
        }
        var isDelete = a === 'delete';
        dialog({
            title: isDelete ? '移除成员' : '停用成员',
            body: isDelete
                ? '确定移除 ' + u + ' 吗？账号与记录一并删除，不可恢复。\n如需保留记录，请改用「停用」。'
                : '确定停用 ' + u + ' 吗？对方会立刻无法登录，数据保留，可随时启用。',
            okText: isDelete ? '确认移除' : '确认停用',
            danger: isDelete
        }).then(function (yes) {
            if (!yes) return;
            if (isDelete) {
                dialog({ title: '再次确认', body: '请输入 DELETE 以确认移除 ' + u, input: true, okText: '确认删除', danger: true })
                    .then(function (word) {
                        if (word === null) return;
                        if (String(word).trim().toUpperCase() !== 'DELETE') {
                            dialog({ title: '已取消', body: '输入不匹配，未执行删除。', okText: '好' });
                            return;
                        }
                        api('/admin/status', { method: 'POST', body: { username: u, action: a } })
                            .then(function (r) { log(r.message, 'ok'); loadMembers(); })
                            .catch(function (e) { dialog({ title: '操作失败', body: e.message, okText: '知道了' }); });
                    });
                return;
            }
            api('/admin/status', { method: 'POST', body: { username: u, action: a } })
                .then(function (r) { log(r.message, 'ok'); loadMembers(); })
                .catch(function (e) { dialog({ title: '操作失败', body: e.message, okText: '知道了' }); });
        });
    }

    /* ---------- 登录设备 ---------- */
    function loadSessions() {
        var box = $('sessionList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/sessions').then(function (r) {
            var list = r.sessions || [];
            $('sessionCount').textContent = list.length;
            if (!list.length) { box.innerHTML = '<p class="adm-note">没有有效会话</p>'; return; }
            box.innerHTML = list.map(function (s) {
                var d = new Date(s.lastSeen || s.created || Date.now());
                var p2 = n => String(n).padStart(2, '0');
                var when = (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
                var dev = String(s.ua || '未知设备');
                var short = dev.length > 40 ? dev.slice(0, 40) + '…' : dev;
                return '<div class="mem-row"><b>' + esc(s.username) + '</b>' +
                    '<span class="mem-date">' + esc(s.ip || '无 IP') + ' · ' + esc(short) + '</span>' +
                    '<em>' + when + '</em>' +
                    (s.current ? '<span class="mem-me">当前</span>'
                        : '<span class="mem-act danger" data-tok="' + esc(s.full) + '">下线</span>') +
                    '</div>';
            }).join('');
            box.querySelectorAll('[data-tok]').forEach(function (el) {
                el.addEventListener('click', function () {
                    dialog({ title: '下线这台设备？', body: '对方会立即退出登录，需要重新输入密码。', okText: '确认下线', danger: true })
                        .then(function (yes) {
                            if (!yes) return;
                            api('/admin/sessions/revoke', { method: 'POST', body: { token: el.dataset.tok } })
                                .then(function (r) { log(r.message, 'ok'); loadSessions(); })
                                .catch(function (e) { dialog({ title: '操作失败', body: e.message, okText: '知道了' }); });
                        });
                });
            });
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }

    /* ---------- 回收站 ---------- */
    function loadTrash() {
        var box = $('trashList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/users').then(function (r) {
            var list = (r.users || []).filter(function (u) { return u.status === 'deleted'; });
            $('trashCount').textContent = list.length;
            if (!list.length) { box.innerHTML = '<p class="adm-note">回收站是空的</p>'; return; }
            box.innerHTML = list.map(function (u) {
                var d = new Date(u.deletedAt || Date.now());
                var p2 = n => String(n).padStart(2, '0');
                var when = (d.getMonth() + 1) + '-' + p2(d.getDate());
                var left = Math.max(0, 30 - Math.floor((Date.now() - (u.deletedAt || Date.now())) / 86400000));
                return '<div class="mem-row"><b>' + esc(u.displayName || u.username) + '</b>' +
                    '<em>@' + esc(u.username) + '</em>' +
                    '<span class="mem-date">' + when + ' 删除 · 还剩 ' + left + ' 天</span>' +
                    '<span class="mem-act ok" data-restore="' + esc(u.username) + '">恢复</span></div>';
            }).join('');
            box.querySelectorAll('[data-restore]').forEach(function (el) {
                el.addEventListener('click', function () {
                    api('/admin/status', { method: 'POST', body: { username: el.dataset.restore, action: 'restore' } })
                        .then(function (r) { log(r.message, 'ok'); loadTrash(); loadMembers(); })
                        .catch(function (e) { dialog({ title: '恢复失败', body: e.message, okText: '知道了' }); });
                });
            });
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }

    /* ---------- 导出全部数据 ---------- */
    function exportAllData() {
        var names = ['site', 'theme', 'ui', 'banner', 'news', 'timeline', 'people', 'zones', 'events', 'mod-list', 'mod-timeline', 'wiki', 'faq', 'org', 'surveys', 'emergency', 'groups', 'archive', 'changelog', 'history-volumes'];
        Promise.all(names.map(function (n) {
            return api('/data/' + n + '.json').then(function (r) {
                return { name: n, ok: true, data: JSON.parse(r.text) };
            }).catch(function (e) { return { name: n, ok: false, error: e.message }; });
        })).then(function (list) {
            var files = {}, bad = [];
            list.forEach(function (x) { if (x.ok) files[x.name] = x.data; else bad.push(x.name + ': ' + x.error); });
            var bundle = {
                exportedAt: new Date().toISOString(),
                source: 'xinyushe-admin',
                files: files
            };
            var blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'xinyushe-data-' + new Date().toISOString().slice(0, 10) + '.json';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
            if (bad.length) msg('部分文件导出失败：' + bad.join('；'), 'err');
            else msg('已导出 ' + Object.keys(files).length + ' 个数据文件', 'ok');
        });
    }

    /* ---------- 发布前体检 ---------- */
    function runHealthCheck() {
        var box = $('healthList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">正在体检…</p>';
        $('healthTime').textContent = '';
        var results = [];
        function add(level, text) { results.push({ level: level, text: text }); }
        var names = ['site', 'theme', 'ui', 'banner', 'news', 'timeline', 'people', 'zones', 'events', 'mod-list', 'mod-timeline', 'wiki', 'faq', 'org', 'surveys', 'emergency', 'groups', 'archive', 'changelog', 'history-volumes'];
        var loads = names.map(function (n) {
            return api('/data/' + n + '.json').then(function (r) {
                return { name: n, ok: true, data: JSON.parse(r.text) };
            }).catch(function (e) { return { name: n, ok: false, error: e.message }; });
        });
        var pageLoads = ['index.html', 'plus.html'].map(function (f) {
            return fetch('../' + f).then(function (r) {
                return r.text().then(function (t) { return { name: f, ok: r.ok, text: t }; });
            }).catch(function (e) { return { name: f, ok: false, error: e.message }; });
        });
        Promise.all([Promise.all(loads), Promise.all(pageLoads)]).then(function (all) {
            var list = all[0], pages = all[1];
            var data = {}, allOk = true;
            list.forEach(function (x) {
                if (x.ok) data[x.name] = x.data;
                else { allOk = false; add('err', '读取/解析失败：' + x.name + '.json（' + x.error + '）'); }
            });
            if (allOk) add('ok', '全部 ' + list.length + ' 个 JSON 文件均可解析');

            var site = data.site || {};
            var survey = site.survey || {};
            if (!site.totalMembers) add('err', 'site.json 缺少 totalMembers');
            if (site.maintainer !== '新雨社群务统筹院') add('warn', 'site.maintainer 当前为「' + (site.maintainer || '空') + '」');
            else add('ok', '维护方：' + site.maintainer);
            var sum = Number(survey.mainZones || 0) + Number(survey.specialZone || 0);
            if (Number(site.totalMembers) !== sum) add('err', '总人数 ' + site.totalMembers + ' 与 survey 两序列之和 ' + sum + ' 不一致');
            else add('ok', '总人数 = 主编区 ' + survey.mainZones + ' ＋ 外部序列 ' + survey.specialZone + ' = ' + sum);

            var th = data.theme || {};
            var validStyle = ['seal', 'glass', 'a11y', 'mixed', 'flat', 'dark', 'swiss'];
            if (validStyle.indexOf(th.defaultStyle) < 0) add('warn', 'theme.json 的 defaultStyle 无效：' + (th.defaultStyle || '空'));
            else add('ok', '默认主题：' + th.defaultStyle + ' / ' + (th.defaultScheme === 'dark' ? '深色' : '浅色') + ' / 字号 ' + (th.defaultSize || 'md') + ' / 面板' + (th.showPanel === false ? '隐藏' : '显示'));

            var ui = data.ui || {};
            if (ui.statsTotal && String(ui.statsTotal) !== String(site.totalMembers)) add('warn', 'ui.json 统计人数（' + ui.statsTotal + '）与 site.totalMembers（' + site.totalMembers + '）不一致');
            else if (ui.statsTotal) add('ok', '站点文案统计人数与 site.totalMembers 一致（' + ui.statsTotal + '）');
            if (!ui.seoTitle || !ui.headerTitle) add('warn', 'ui.json 缺少 SEO 标题或门户标题');
            else add('ok', '站点文案：标题 / 导航 / 统计 / 页脚已配置');

            var sv = data.surveys || {};
            var rows = sv.rows || [];
            if (!rows.length) add('err', 'surveys.json 没有普查行');
            else {
                var last = rows[rows.length - 1];
                var n1 = parseInt(String(last[1]).replace(/\D/g, ''), 10) || 0;
                var n2 = parseInt(String(last[2]).replace(/\D/g, ''), 10) || 0;
                if (n1 !== Number(survey.mainZones) || n2 !== Number(site.totalMembers)) add('err', '普查表最后一行与当前口径不一致：' + last.join(' / '));
                else add('ok', '普查表最新一行：' + last[0] + ' · 主编区 ' + last[1] + ' · 全群系 ' + last[2]);
                if (last[0] !== survey.date) add('warn', '普查表最新日期（' + last[0] + '）与 site.survey.date（' + survey.date + '）不一致');
            }

            var zones = data.zones || {};
            var zoneTotal = 0, openNoUrl = [], badStatus = [], badUrl = [];
            var validStatus = ['open', 'disabled', 'canceled', 'paralyzed', 'banned'];
            Object.keys(zones).forEach(function (k) {
                var z = zones[k] || {};
                var m = String(z.desc || '').match(/^(\d+)\s*人/);
                if (m) zoneTotal += parseInt(m[1], 10);
                if (validStatus.indexOf(z.status) < 0) badStatus.push(k);
                if (z.status === 'open' && !z.url && /^\d+[a-z]?$/i.test(k)) openNoUrl.push(z.name || k);
                if (z.url && !/^https:\/\//.test(z.url)) badUrl.push(z.name || k);
            });
            if (zoneTotal !== Number(survey.mainZones)) add('err', '分区人数合计 ' + zoneTotal + ' 与主编区 ' + survey.mainZones + ' 不一致');
            else add('ok', '分区人数合计 = 主编区 ' + zoneTotal + ' 人');
            if (badStatus.length) add('err', '分区状态值异常：' + badStatus.join('、'));
            else add('ok', '所有分区状态值有效');
            if (openNoUrl.length) add('warn', '开放分区未填群链接：' + openNoUrl.join('、') + '（如该区只靠搜索可不填）');
            else add('ok', '所有开放分区均已配置群链接');
            if (badUrl.length) add('warn', '非 https 群链接：' + badUrl.join('、'));
            ['21', '22'].forEach(function (k) {
                var z = zones[k];
                if (!z || !z.url) add('err', '新分区 ' + k + ' 缺少群链接');
                else add('ok', '新分区 ' + (z.name || k) + ' 已配置群链接');
            });

            var people = data.people || {};
            var pkeys = Object.keys(people);
            var missing = [];
            pkeys.forEach(function (k) { var p = people[k] || {}; if (!p.name || !p.post || !p.img) missing.push(k); });
            if (missing.length) add('warn', '人物条目字段缺失：' + missing.join('、'));
            else add('ok', '人物 ' + pkeys.length + ' 条，姓名/头衔/头像字段齐全');

            var hv = data['history-volumes'] || [];
            if (!Array.isArray(hv) || hv.length < 4) add('warn', '史书卷数为 ' + (hv.length || 0));
            else add('ok', '史书 ' + hv.length + ' 卷可读取');
            if (Array.isArray(hv) && hv.some(function (v) { return v && v.full; })) add('err', '公开史书 JSON 含有 full 全本原文（不应公开）');
            else add('ok', '公开史书不含 full 全本原文');

            var ar = data.archive || {};
            if (!ar.bulletins || !ar.bulletins.length) add('warn', 'archive.json 缺少公报'); else add('ok', '档案公报 ' + ar.bulletins.length + ' 篇');
            var ch = data.changelog || {};
            var chAdmin = (ch.admin || []).length, chSite = (ch.site || []).length, chAuto = (ch.auto || []).length;
            if (!chAdmin && !chSite && !chAuto) add('warn', 'changelog.json 暂无更新日志');
            else add('ok', '更新日志：网站 ' + chSite + ' 条 / 后台 ' + chAdmin + ' 条 / 自动 ' + chAuto + ' 条');

            var oldData = {};
            Object.keys(data).forEach(function (k) { if (k !== 'changelog') oldData[k] = data[k]; });
            var blob = JSON.stringify(oldData);
            ['能管但懒得管', '十六区已解散', '保留常务副总管职务', 'V1.48'].forEach(function (term) {
                if (blob.indexOf(term) >= 0) add('warn', '数据中仍出现旧文案：' + term);
            });

            pages.forEach(function (pg) {
                if (!pg.ok) { add('warn', '读取页面失败：' + pg.name + '（' + (pg.error || '') + '）'); return; }
                var t = pg.text;
                var dead = (t.match(/href="#"/g) || []).length;
                if (dead) add('warn', pg.name + ' 含空链接 href="#"（' + dead + ' 处）'); else add('ok', pg.name + ' 无空链接');
                ['V1.48', '前内务总长'].forEach(function (term) {
                    if (t.indexOf(term) >= 0) add('warn', pg.name + ' 仍出现旧文案：' + term);
                });
                if (pg.name === 'plus.html' && t.indexOf('id="search"') < 0) add('warn', 'plus.html 缺少全站检索区块');
            });

            var errs = results.filter(function (r) { return r.level === 'err'; }).length;
            var warns = results.filter(function (r) { return r.level === 'warn'; }).length;
            var oks = results.filter(function (r) { return r.level === 'ok'; }).length;
            var summary = errs ? '✗ ' + errs + ' 项错误，建议修复后再发布' : (warns ? '⚠ ' + warns + ' 项提醒，发布前请确认' : '✓ 体检通过，可以发布');
            var cls = errs ? 'warn' : (warns ? 'warn' : 'ok');
            box.innerHTML = '<div class="health-summary ' + cls + '">' + summary + ' · 通过 ' + oks + ' / 提醒 ' + warns + ' / 错误 ' + errs + '</div>' +
                results.map(function (r) {
                    var ico = r.level === 'ok' ? '✓' : (r.level === 'warn' ? '!' : '✗');
                    return '<div class="health-item ' + r.level + '"><span class="h-ico">' + ico + '</span><span>' + esc(r.text) + '</span></div>';
                }).join('');
            $('healthTime').textContent = '体检时间：' + new Date().toLocaleString();
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">体检失败：' + esc(e.message || String(e)) + '</p>';
        });
    }

    /* ---------- 更新日志 ---------- */
    function loadChangelog() {
        var box = $('changelogList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/data/changelog.json').then(function (r) {
            var d = null;
            try { d = JSON.parse(r.text || '{}'); } catch (e) {}
            var admin = (d && d.admin) || [];
            var site = (d && d.site) || [];
            var auto = (d && d.auto) || [];
            var total = admin.length + site.length + auto.length;
            $('changelogCount').textContent = total;
            function block(list) {
                if (!list.length) return '<p class="adm-note">暂无记录</p>';
                return list.map(function (e, i) {
                    return '<details class="chg-entry"' + (i === 0 ? ' open' : '') + '>' +
                        '<summary><b>' + esc(e.version || '') + '</b>' +
                        '<span class="chg-date">' + esc(e.date || '') + '</span>' +
                        '<span class="chg-title">' + esc(e.title || '') + '</span></summary>' +
                        '<ul>' + (e.items || []).map(function (it) { return '<li>' + esc(it) + '</li>'; }).join('') + '</ul>' +
                        '</details>';
                }).join('');
            }
            box.innerHTML = '<h3 class="chg-section-title">网站更新日志</h3>' + block(site) +
                '<h3 class="chg-section-title">后台更新日志</h3>' + block(admin) +
                '<h3 class="chg-section-title">自动更新记录</h3>' + block(auto);
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }

    /* ---------- 审计日志 ---------- */
    function renderAudit() {
        var box = $('auditList');
        if (!box) return;
        var logs = state.auditLogs || [];
        var kw = ($('auditSearch') && $('auditSearch').value || '').trim().toLowerCase();
        var list = logs.filter(function (x) {
            if (!kw) return true;
            return ((x.actor || '') + ' ' + (x.action || '') + ' ' + (x.detail || '')).toLowerCase().indexOf(kw) >= 0;
        });
        $('auditCount').textContent = logs.length + (kw && list.length !== logs.length ? ' / ' + list.length : '');
        if (!logs.length) { box.innerHTML = '<p class="adm-note">暂无记录</p>'; return; }
        if (!list.length) { box.innerHTML = '<p class="adm-note">没有符合条件的记录</p>'; return; }
        box.innerHTML = list.map(function (x) {
            var d = new Date(x.at);
            var p2 = function (n) { return String(n).padStart(2, '0'); };
            var when = (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
            return '<div class="mem-row"><b>' + esc(x.actor) + '</b>' +
                '<span class="mem-date">' + esc(x.action) + (x.detail ? ' · ' + esc(x.detail) : '') + '</span>' +
                '<em>' + when + '</em></div>';
        }).join('');
    }
    function loadAudit() {
        var box = $('auditList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/audit?limit=200').then(function (r) {
            state.auditLogs = r.logs || [];
            renderAudit();
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }
    function exportAuditCsv() {
        var logs = state.auditLogs || [];
        if (!logs.length) { msg('没有可导出的操作记录', 'err'); return; }
        var lines = ['时间,账号,动作,详情'];
        logs.forEach(function (x) {
            var d = new Date(x.at);
            var p2 = function (n) { return String(n).padStart(2, '0'); };
            var when = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
            var cell = function (s) { return '"' + String(s || '').replace(/"/g, '""') + '"'; };
            lines.push([when, x.actor, x.action, x.detail || ''].map(cell).join(','));
        });
        var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'xinyushe-audit-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
        msg('已导出 ' + logs.length + ' 条操作记录', 'ok');
    }

    /* ---------- 成员搜索与筛选 ---------- */
    function applyMemberFilter() {
        var box = $('userList');
        if (!box) return;
        var kw = ($('memSearch') && $('memSearch').value || '').trim().toLowerCase();
        var role = $('memFilter') && $('memFilter').value || '';
        var list = (state.memberList || []).filter(function (m) {
            if (role && m.role !== role) return false;
            if (!kw) return true;
            var hay = ((m.username || '') + ' ' + (m.displayName || '')).toLowerCase();
            return hay.indexOf(kw) >= 0;
        });
        var rows = box.querySelectorAll('.mem-row');
        // 重新渲染过滤结果
        var html = list.map(function (m) { return memberRowHtml(m); }).join('');
        if (!rows.length || true) {
            box.innerHTML = html || '<p class="adm-note">没有符合条件的成员</p>';
            bindMemberActions(box);
        }
        var cnt = $('userCount');
        if (cnt) cnt.textContent = (state.memberList || []).length + (list.length !== (state.memberList || []).length ? ' / ' + list.length : '');
    }

    function exportMembers() {
        var list = state.memberList || [];
        if (!list.length) { dialog({ title: '没有可导出的成员', okText: '好' }); return; }
        var head = ['账号', '显示名', '角色', '加入时间', '最后登录', '备注'];
        var lines = [head.join(',')];
        list.forEach(function (m) {
            var d = new Date(m.joined || Date.now());
            var date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
            var ll = m.lastLogin ? new Date(m.lastLogin) : null;
            var lld = ll ? (ll.getFullYear() + '-' + String(ll.getMonth() + 1).padStart(2, '0') + '-' + String(ll.getDate()).padStart(2, '0')) : '';
            lines.push([m.username, m.displayName || '', ROLE_NAME[m.role] || m.role, date, lld, (m.note || '').replace(/,/g, '；')].join(','));
        });
        var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '新雨社成员名单.csv';
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
        log('已导出成员名单（' + list.length + ' 人）', 'ok');
    }

    /* ---------- 图片压缩（前端统一处理，避免上传大文件） ---------- */
    function readImageAsDataURL(file, size) {
        return new Promise(function (resolve, reject) {
            if (!file) return resolve('');
            var fr = new FileReader();
            fr.onload = function () {
                var img = new Image();
                img.onload = function () {
                    var s = Math.min(img.width, img.height);
                    var canvas = document.createElement('canvas');
                    canvas.width = size; canvas.height = size;
                    var ctx = canvas.getContext('2d');
                    ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
                    resolve(canvas.toDataURL('image/webp', 0.85));
                };
                img.onerror = function () { reject(new Error('图片读取失败')); };
                img.src = fr.result;
            };
            fr.onerror = function () { reject(new Error('文件读取失败')); };
            fr.readAsDataURL(file);
        });
    }

    /* ---------- 草稿与定时发布 ---------- */
    function scheduleStatus(item) {
        if (!item) return '';
        if (item.draft === true || item.draft === 'true' || item.draft === 1 || item.draft === '1') return '草稿';
        if (item.publishAt) {
            var t = Date.parse(String(item.publishAt).trim().replace(' ', 'T'));
            if (!isNaN(t)) return (t > Date.now() ? '定时至 ' : '已到点 ') + item.publishAt;
        }
        return '草稿';
    }
    function loadSchedule() {
        var box = $('scheduleList');
        if (!box) return;
        $('scheduleHint').textContent = '';
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        var files = [['news.json', '公告'], ['timeline.json', '大事记'], ['events.json', '事件'], ['banner.json', '横幅']];
        Promise.all(files.map(function (f) {
            return api('/data/' + f[0]).then(function (r) {
                return { file: f[0], label: f[1], sha: r.sha, data: JSON.parse(r.text) };
            }).catch(function (e) { return { file: f[0], label: f[1], error: e.message }; });
        })).then(function (list) {
            state.scheduleFiles = {};
            var rows = [], errs = [];
            list.forEach(function (f) {
                if (f.error) { errs.push(f.file + '：' + f.error); return; }
                state.scheduleFiles[f.file] = { sha: f.sha, data: f.data };
                if (Array.isArray(f.data)) {
                    f.data.forEach(function (item, idx) {
                        if (item && (item.draft || item.publishAt)) rows.push({ file: f.file, label: f.label, idx: idx, item: item });
                    });
                } else if (f.data && typeof f.data === 'object') {
                    Object.keys(f.data).forEach(function (key) {
                        var item = f.data[key];
                        if (item && (item.draft || item.publishAt)) rows.push({ file: f.file, label: f.label, key: key, item: item });
                    });
                }
            });
            if (errs.length) $('scheduleHint').textContent = '部分文件读取失败：' + errs.join('；');
            if (!rows.length) { box.innerHTML = '<p class="adm-note">暂无草稿或定时条目</p>'; state.scheduleRows = []; return; }
            state.scheduleRows = rows;
            box.innerHTML = rows.map(function (r, i) {
                var title = '';
                if (r.file === 'events.json') title = r.item.name || r.key;
                else if (r.file === 'banner.json') title = r.item.text || r.item.src || r.item.alt || '横幅';
                else if (r.file === 'news.json') title = r.item.name || r.item.date || '公告';
                else title = (r.item.date || '') + ' · ' + String(r.item.content || '').slice(0, 24);
                return '<div class="mem-row"><b>[' + esc(r.label) + '] ' + esc(title) + '</b>' +
                    '<span class="mem-date">' + esc(scheduleStatus(r.item)) + '</span>' +
                    '<span class="mem-act" data-sched-pub="' + i + '">立即发布</span>' +
                    '<span class="mem-act danger" data-sched-del="' + i + '">删除</span></div>';
            }).join('');
            box.querySelectorAll('[data-sched-pub]').forEach(function (btn) {
                btn.addEventListener('click', function () { scheduleSetPublished(+btn.dataset.schedPub); });
            });
            box.querySelectorAll('[data-sched-del]').forEach(function (btn) {
                btn.addEventListener('click', function () { scheduleDelete(+btn.dataset.schedDel); });
            });
        });
    }
    function saveScheduleFile(file, cache, message) {
        return api('/data/' + file, { method: 'PUT', body: { text: JSON.stringify(cache.data, null, 2), sha: cache.sha, message: message } }).then(function (r) {
            cache.sha = r.sha;
            return r;
        });
    }
    function scheduleSetPublished(idx) {
        var r = state.scheduleRows && state.scheduleRows[idx];
        if (!r) return;
        var cache = state.scheduleFiles && state.scheduleFiles[r.file];
        if (!cache) return;
        var item = Array.isArray(cache.data) ? cache.data[r.idx] : cache.data[r.key];
        if (!item) return;
        delete item.draft;
        delete item.publishAt;
        saveScheduleFile(r.file, cache, '立即发布草稿/定时（' + state.user.username + '）').then(function () {
            $('scheduleHint').textContent = '✓ 已发布：' + r.file;
            msg('已立即发布，部署后前台生效', 'ok');
            loadSchedule();
        }).catch(function (e) {
            $('scheduleHint').textContent = '✗ ' + e.message;
        });
    }
    function scheduleDelete(idx) {
        var r = state.scheduleRows && state.scheduleRows[idx];
        if (!r) return;
        var cache = state.scheduleFiles && state.scheduleFiles[r.file];
        if (!cache) return;
        dialog({ title: '删除这条草稿/定时内容？', body: r.file + ' · ' + (r.item.name || r.item.text || r.item.date || ''), okText: '删除', danger: true }).then(function (yes) {
            if (!yes) return;
            if (Array.isArray(cache.data)) cache.data.splice(r.idx, 1);
            else delete cache.data[r.key];
            saveScheduleFile(r.file, cache, '删除草稿/定时条目（' + state.user.username + '）').then(function () {
                $('scheduleHint').textContent = '✓ 已删除：' + r.file;
                loadSchedule();
            }).catch(function (e) {
                $('scheduleHint').textContent = '✗ ' + e.message;
            });
        });
    }
    function addScheduledNews() {
        var date = ($('schedDate') && $('schedDate').value.trim()) || '';
        var name = ($('schedName') && $('schedName').value.trim()) || '';
        var at = ($('schedAt') && $('schedAt').value.trim()) || '';
        var hint = $('schedAddHint');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) { if (hint) hint.textContent = '请填写公告日期和标题'; return; }
        if (at && !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(at)) { if (hint) hint.textContent = '定时格式示例：2026-12-21 09:00'; return; }
        if (hint) hint.textContent = '提交中…';
        api('/data/news.json').then(function (r) {
            var news = JSON.parse(r.text);
            if (!Array.isArray(news)) news = [];
            var item = { date: date, name: name };
            if (at) item.publishAt = at.replace('T', ' '); else item.draft = true;
            news.push(item);
            news.sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
            return api('/data/news.json', { method: 'PUT', body: { text: JSON.stringify(news, null, 2), sha: r.sha, message: '添加草稿/定时公告（' + state.user.username + '）' } }).then(function () {
                if (hint) hint.textContent = '✓ 已保存：' + (at ? '定时 ' + at : '草稿');
                if ($('schedName')) $('schedName').value = '';
                if ($('schedAt')) $('schedAt').value = '';
                loadSchedule();
            });
        }).catch(function (e) {
            if (hint) hint.textContent = '✗ ' + e.message;
        });
    }

    /* ---------- 批量处理 ---------- */
    function loadBatchZones() {
        var box = $('batchZones');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/data/zones.json').then(function (r) {
            var zones = JSON.parse(r.text);
            state.batchZones = zones;
            state.batchZonesSha = r.sha;
            var keys = Object.keys(zones).filter(function (k) { return /^\d+[a-z]?$/i.test(k); }).sort(function (a, b) {
                return (parseInt(a, 10) - parseInt(b, 10)) || a.localeCompare(b);
            });
            box.innerHTML = keys.map(function (k) {
                var z = zones[k] || {};
                var m = String(z.desc || '').match(/^(\d+)\s*人/);
                var n = m ? m[1] : '';
                return '<div class="form-row"><div class="form-idx">' + esc(k) + '</div><div class="form-cell">' +
                    '<label class="frow"><span>' + esc(z.name || k) + '（' + esc(z.status || '') + '）</span>' +
                    '<input data-bz="' + esc(k) + '" type="number" min="0" value="' + esc(n) + '" ' + (m ? '' : 'disabled placeholder="无人数"') + '></label></div></div>';
            }).join('') || '<p class="adm-note">没有数字分区</p>';
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }
    function saveBatchZones() {
        if (!state.batchZones) { msg('先读取分区数据', 'err'); return; }
        var zones = state.batchZones;
        var label = ($('batchCensusLabel') && $('batchCensusLabel').value.trim()) || '第十二次普查，2026-12-19 19:20 口径';
        var changed = 0;
        document.querySelectorAll('#batchZones input[data-bz]').forEach(function (el) {
            if (el.disabled) return;
            var k = el.dataset.bz, n = String(el.value || '').trim();
            if (!/^\d+$/.test(n)) return;
            var z = zones[k];
            if (!z) return;
            var num = parseInt(n, 10);
            var oldDesc = String(z.desc || '');
            var newDesc = oldDesc.replace(/^\d+\s*人/, num + '人');
            if (newDesc !== oldDesc) { z.desc = newDesc; changed++; }
            var d = String(z.detail || '');
            var nd = d.replace(/(<h4>当前规模<\/h4>)\s*\d+\s*人（[^）]*）/, function (_, a) { return a + num + ' 人（' + label + '）'; });
            if (nd !== d) z.detail = nd;
        });
        var text = JSON.stringify(zones, null, 2);
        $('batchZonesHint').textContent = '提交中…';
        api('/data/zones.json', { method: 'PUT', body: { text: text, sha: state.batchZonesSha, message: '批量更新分区人数（' + state.user.username + '）' } }).then(function (r) {
            state.batchZonesSha = r.sha;
            $('batchZonesHint').textContent = '✓ 已提交（' + changed + ' 处人数变化），部署后生效';
            msg('分区人数已提交，部署后生效', 'ok');
        }).catch(function (e) {
            $('batchZonesHint').textContent = '✗ ' + e.message;
        });
    }
    function loadBatchSurvey() {
        api('/data/surveys.json').then(function (r) {
            var d = JSON.parse(r.text);
            state.batchSurvey = d;
            state.batchSurveySha = r.sha;
            var rows = d.rows || [];
            var last = rows[rows.length - 1] || ['', '', '', ''];
            if ($('batchSurveyDate')) $('batchSurveyDate').value = last[0] || '';
            if ($('batchSurveyMain')) $('batchSurveyMain').value = last[1] || '';
            if ($('batchSurveyTotal')) $('batchSurveyTotal').value = last[2] || '';
            if ($('batchSurveyNote')) $('batchSurveyNote').value = last[3] || '';
        }).catch(function (e) {
            if ($('batchSurveyHint')) $('batchSurveyHint').textContent = '读取失败：' + e.message;
        });
    }
    function saveBatchSurvey() {
        if (!state.batchSurvey) { msg('普查数据尚未读取', 'err'); return; }
        var d = state.batchSurvey;
        var row = [$('batchSurveyDate').value.trim(), $('batchSurveyMain').value.trim(), $('batchSurveyTotal').value.trim(), $('batchSurveyNote').value.trim()];
        if (!row[0]) { msg('日期不能为空', 'err'); return; }
        if (!Array.isArray(d.rows)) d.rows = [];
        if (d.rows.length) d.rows[d.rows.length - 1] = row; else d.rows.push(row);
        $('batchSurveyHint').textContent = '提交中…';
        api('/data/surveys.json', { method: 'PUT', body: { text: JSON.stringify(d, null, 2), sha: state.batchSurveySha, message: '更新最新一次普查（' + state.user.username + '）' } }).then(function (r) {
            state.batchSurveySha = r.sha;
            $('batchSurveyHint').textContent = '✓ 已提交，部署后生效';
            msg('最新普查行已提交，部署后生效', 'ok');
        }).catch(function (e) {
            $('batchSurveyHint').textContent = '✗ ' + e.message;
        });
    }
    function parseBatchLines(text) {
        var out = [];
        String(text || '').split(/\r?\n/).forEach(function (line) {
            line = line.trim();
            if (!line) return;
            var p = line.split(/\s*\|\s*/);
            if (p.length >= 2) {
                out.push([p[0].trim(), p.slice(1).join(' | ').trim()]);
            } else {
                var m = line.match(/^(\S+)\s+(.+)$/);
                if (m) out.push([m[1].trim(), m[2].trim()]);
            }
        });
        return out;
    }
    function batchAddNews() {
        var lines = parseBatchLines($('batchNewsInput').value);
        if (!lines.length) { msg('请输入至少一行：日期 | 标题', 'err'); return; }
        var invalid = lines.filter(function (p) { return !/^\d{4}-\d{2}-\d{2}$/.test(p[0]) || !p[1]; });
        if (invalid.length) { msg('日期格式应为 YYYY-MM-DD 且标题不能为空', 'err'); return; }
        $('batchNewsHint').textContent = '读取中…';
        api('/data/news.json').then(function (r) {
            var news = JSON.parse(r.text);
            var seen = {};
            news.forEach(function (x) { seen[x.date + '|' + x.name] = true; });
            var added = 0, skipped = 0;
            lines.forEach(function (p) {
                var key = p[0] + '|' + p[1];
                if (seen[key]) { skipped++; return; }
                seen[key] = true;
                news.push({ date: p[0], name: p[1] });
                added++;
            });
            news.sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
            return api('/data/news.json', { method: 'PUT', body: { text: JSON.stringify(news, null, 2), sha: r.sha, message: '批量添加公告（' + state.user.username + '）' } }).then(function (res) {
                $('batchNewsHint').textContent = '✓ 新增 ' + added + ' 条' + (skipped ? '，跳过重复 ' + skipped + ' 条' : '') + '；部署后生效';
                $('batchNewsInput').value = '';
                msg('公告已提交，部署后生效', 'ok');
            });
        }).catch(function (e) {
            $('batchNewsHint').textContent = '✗ ' + e.message;
        });
    }
    function batchAddTimeline() {
        var lines = parseBatchLines($('batchTimelineInput').value);
        if (!lines.length) { msg('请输入至少一行：时期 | 内容', 'err'); return; }
        var invalid = lines.filter(function (p) { return !p[0] || !p[1]; });
        if (invalid.length) { msg('每行都需要时期和内容', 'err'); return; }
        $('batchTimelineHint').textContent = '读取中…';
        api('/data/timeline.json').then(function (r) {
            var timeline = JSON.parse(r.text);
            if (!Array.isArray(timeline)) timeline = [];
            lines.forEach(function (p) { timeline.push({ date: p[0], content: p[1], active: false }); });
            return api('/data/timeline.json', { method: 'PUT', body: { text: JSON.stringify(timeline, null, 2), sha: r.sha, message: '批量添加大事记（' + state.user.username + '）' } }).then(function () {
                $('batchTimelineHint').textContent = '✓ 已添加 ' + lines.length + ' 条；部署后生效';
                $('batchTimelineInput').value = '';
                msg('大事记已提交，部署后生效', 'ok');
            });
        }).catch(function (e) {
            $('batchTimelineHint').textContent = '✗ ' + e.message;
        });
    }

    function readMediaImage(file, maxDim) {
        return new Promise(function (resolve, reject) {
            if (!file) return resolve('');
            var fr = new FileReader();
            fr.onload = function () {
                var img = new Image();
                img.onload = function () {
                    var w = img.width, h = img.height;
                    var scale = Math.min(1, maxDim / Math.max(w, h));
                    var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
                    var canvas = document.createElement('canvas');
                    canvas.width = cw; canvas.height = ch;
                    canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
                    resolve(canvas.toDataURL('image/webp', 0.86));
                };
                img.onerror = function () { reject(new Error('图片读取失败')); };
                img.src = fr.result;
            };
            fr.onerror = function () { reject(new Error('文件读取失败')); };
            fr.readAsDataURL(file);
        });
    }
    function loadMedia() {
        var grid = $('mediaGrid');
        if (!grid) return;
        grid.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/media').then(function (r) {
            var items = r.items || [];
            $('mediaCount').textContent = items.length;
            if (!items.length) { grid.innerHTML = '<p class="adm-note">还没有上传过图片</p>'; return; }
            grid.innerHTML = items.map(function (m) {
                var d = new Date(m.uploaded || Date.now());
                var date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
                return '<div class="media-item"><img src="' + esc(m.path) + '" alt="' + esc(m.name) + '" loading="lazy">' +
                    '<div class="media-name">' + esc(m.name) + '</div>' +
                    '<div class="media-meta">' + Math.round((m.size || 0) / 1024) + ' KB · ' + date + '</div>' +
                    '<div class="media-actions"><button data-copy-media="' + esc(m.path) + '">复制路径</button>' +
                    '<button data-del-media="' + esc(m.name) + '">删除</button></div></div>';
            }).join('');
            grid.querySelectorAll('[data-copy-media]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var text = btn.dataset.copyMedia;
                    try { navigator.clipboard.writeText(text); msg('已复制：' + text, 'ok'); }
                    catch (e) { msg(text, 'warn'); }
                });
            });
            grid.querySelectorAll('[data-del-media]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var name = btn.dataset.delMedia;
                    dialog({ title: '删除这张图片？', body: name, okText: '删除', danger: true }).then(function (yes) {
                        if (!yes) return;
                        api('/media/delete', { method: 'POST', body: { name: name } }).then(function () {
                            msg('已删除 ' + name, 'ok');
                            loadMedia();
                        }).catch(function (e) { msg('删除失败：' + e.message, 'err'); });
                    });
                });
            });
        }).catch(function (e) {
            grid.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }
    function uploadMedia() {
        var input = $('mediaFile');
        var f = input && input.files[0];
        if (!f) { msg('先选择图片', 'err'); return; }
        var hint = $('mediaHint');
        if (hint) hint.textContent = '上传中…';
        readMediaImage(f, 1400).then(function (dataURL) {
            var name = ($('mediaName') && $('mediaName').value.trim()) || ('media-' + Date.now().toString(36));
            return api('/media/upload', { method: 'POST', body: { name: name, data: dataURL } });
        }).then(function (r) {
            if (hint) hint.textContent = '✓ 已上传：' + r.path;
            if (input) input.value = '';
            if ($('mediaName')) $('mediaName').value = '';
            loadMedia();
            msg('图片已上传：' + r.path, 'ok');
        }).catch(function (e) {
            if (hint) hint.textContent = '✗ ' + e.message;
            msg('上传失败：' + e.message, 'err');
        });
    }

    function renderMyProfile() {
        if (!state.user) return;
        var name = state.user.displayName || state.user.username;
        var hint = $('profileHint');
        if (hint) { hint.textContent = '当前：' + name + (state.user.avatar ? '（已设头像）' : '（未设头像）'); hint.className = 'adm-hint'; }
        $('myName').value = state.user.displayName || '';
        var av = $('myAvatar');
        if (state.user.avatar) {
            av.innerHTML = '<img src="' + state.user.avatar + '" alt="">';
        } else {
            av.textContent = name.slice(0, 1).toUpperCase();
        }
    }

    function doSaveProfile() {
        var name = $('myName').value.trim();
        var file = $('myAvatarFile').files[0];
        $('profileHint').textContent = '保存中…';
        var p = file ? readImageAsDataURL(file, 160) : Promise.resolve(state.user.avatar || '');
        p.then(function (avatar) {
            return api('/me/profile', { method: 'PUT', body: { displayName: name, avatar: avatar } });
        }).then(function (r) {
            state.user = r.user;
            renderMyProfile();
        applyRoleOptions();
        loadAdmLogo();
            $('myAvatarFile').value = '';
            $('profileHint').textContent = '已保存';
            log('资料已更新：' + (name || state.user.username), 'ok');
            loadMembers();
        }).catch(function (e) {
            $('profileHint').textContent = e.message;
        });
    }

    function applyAdmLogo(data) {
        var el = $('admLogo');
        if (!el) return;
        if (data) {
            el.innerHTML = '<img src="' + data + '" alt="logo">';
            el.classList.add('has-img');
        } else {
            el.textContent = '雨';
            el.classList.remove('has-img');
        }
        var prev = $('logoPreview');
        if (prev) prev.innerHTML = data ? '<img src="' + data + '" alt="">' : '雨';
    }

    function loadAdmLogo() {
        var cached = null;
        try { cached = localStorage.getItem('xinyushe-adm-logo'); } catch (e) {}
        if (cached) applyAdmLogo(cached);
        api('/admin/logo').then(function (r) {
            if (r && r.data) {
                applyAdmLogo(r.data);
                try { localStorage.setItem('xinyushe-adm-logo', r.data); } catch (e) {}
            }
        }).catch(function () {});
    }

    function doSaveLogo() {
        var file = $('logoFile').files[0];
        if (!file) { $('logoHint').textContent = '请先选择图片'; return; }
        $('logoHint').textContent = '上传中…';
        readImageAsDataURL(file, 128).then(function (data) {
            return api('/admin/logo', { method: 'PUT', body: { data: data } });
        }).then(function (r) {
            var data2 = r.data || '';
            applyAdmLogo(data2);
            try { localStorage.setItem('xinyushe-adm-logo', data2); } catch (e) {}
            var t = new Date();
            var hhmm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
            $('logoHint').textContent = '✓ 已更新 · ' + hhmm;
            $('logoHint').className = 'adm-hint ok';
            $('logoFile').value = '';
            log('后台图标已更新', 'ok');
        }).catch(function (e) {
            $('logoHint').textContent = '✗ ' + e.message;
            $('logoHint').className = 'adm-hint err';
        });
    }

    function doResetLogo() {
        api('/admin/logo', { method: 'PUT', body: { data: '' } })
            .then(function () {
                applyAdmLogo('');
                try { localStorage.removeItem('xinyushe-adm-logo'); } catch (e) {}
                $('logoHint').textContent = '已恢复为「雨」字';
                $('logoHint').className = 'adm-hint ok';
            })
            .catch(function (e) { $('logoHint').textContent = e.message; });
    }

    /* ---------- 表单视图（数组类数据：公告 / 大事记 / 事件） ---------- */
    var FORM_KINDS = {
        news: { label: '公告', type: 'list', fields: [['date', '日期', 'date'], ['name', '标题', 'text'], ['publishAt', '定时发布（留空=立即）', 'text'], ['draft', '草稿（隐藏）', 'bool']] },
        timeline: { label: '大事记', type: 'list', fields: [['date', '时期', 'text'], ['content', '内容', 'textarea'], ['publishAt', '定时发布（留空=立即）', 'text'], ['draft', '草稿（隐藏）', 'bool']] },
        'mod-timeline': { label: 'MOD 年表', type: 'list', fields: [['date', '时间', 'text'], ['name', '项目', 'text']] },
        faq: { label: '常见问答', type: 'list', sort: false, fields: [['question', '问题', 'text'], ['answer', '回答（可用 HTML）', 'textarea']] },
        'mod-list': { label: 'MOD 项目', type: 'list', sort: false, fields: [['name', '项目', 'text'], ['status', '状态', 'text']] },
        banner: { label: '首页横幅', type: 'list', sort: false, imageField: 'src', fields: [['type', '类型（text / image）', 'text'], ['text', '文字内容', 'textarea'], ['src', '图片路径', 'text'], ['alt', '图片说明', 'text']] },
        events: { label: '重大事件专题', type: 'object', keyLabel: '键', fields: [['name', '标题', 'text'], ['desc', '副标题', 'text']], extra: ['text'] },
        surveys: { label: '普查表', type: 'table' },
        theme: {
            label: '主题设置', type: 'kv',
            fields: [
                ['defaultStyle', '默认风格', 'select', [['seal', '印章公文'], ['glass', '玻璃拟态'], ['a11y', '高对比'], ['mixed', '混合'], ['flat', '扁平'], ['dark', '暗黑科技'], ['swiss', '瑞士编辑']]],
                ['defaultScheme', '默认明暗', 'select', [['light', '浅色'], ['dark', '深色']]],
                ['defaultSize', '默认字号', 'select', [['sm', '小'], ['md', '中'], ['lg', '大']]],
                ['defaultMotion', '默认动效', 'select', [['on', '开启'], ['off', '减弱']]],
                ['showPanel', '右下角风格面板', 'bool'],
                ['updated', '更新时间', 'text']
            ]
        },
        ui: {
            label: '站点文案', type: 'kv',
            fields: [
                ['seoTitle', '浏览器标题 / SEO 标题', 'text'],
                ['seoDescription', 'SEO 描述', 'textarea'],
                ['seoKeywords', 'SEO 关键词', 'text'],
                ['ogTitle', '分享标题（og:title）', 'text'],
                ['ogDescription', '分享描述（og:description）', 'textarea'],
                ['headerEyebrow', '页眉小标', 'text'],
                ['headerTitle', '门户主标题', 'text'],
                ['headerSubtitle', '门户副标题', 'text'],
                ['navHome', '导航：首页总览', 'text'],
                ['navHistory', '导航：群系沿革', 'text'],
                ['navHall', '导航：历史馆', 'text'],
                ['navZones', '导航：分区概览', 'text'],
                ['navOrg', '导航：组织架构', 'text'],
                ['navMod', '导航：MOD 开发中心', 'text'],
                ['navPeople', '导航：人物列传', 'text'],
                ['navWiki', '导航：社群百科', 'text'],
                ['navRules', '导航：群务规章', 'text'],
                ['navPlus', '导航：史料规章馆', 'text'],
                ['navContact', '导航：对外合作', 'text'],
                ['statsDateTag', '统计：数据截止标签', 'text'],
                ['statsTotal', '统计：全域在册', 'text'],
                ['statsTotalUnit', '统计：全域在册单位', 'text'],
                ['statsTotalLabel', '统计：全域在册标签', 'text'],
                ['statsTotalSub', '统计：全域在册副标', 'text'],
                ['statsMain', '统计：一区规模', 'text'],
                ['statsMainUnit', '统计：一区单位', 'text'],
                ['statsMainLabel', '统计：一区标签', 'text'],
                ['statsMainSub', '统计：一区副标', 'text'],
                ['statsLines', '统计：治理分线', 'text'],
                ['statsLinesUnit', '统计：治理分线单位', 'text'],
                ['statsLinesLabel', '统计：治理分线标签', 'text'],
                ['statsLinesSub', '统计：治理分线副标', 'text'],
                ['statsZones', '统计：分区构成', 'text'],
                ['statsZonesLabel', '统计：分区构成标签', 'text'],
                ['statsZonesSub', '统计：分区构成副标', 'text'],
                ['statsBreakdownHtml', '统计：分类明细（HTML）', 'textarea'],
                ['statsNote', '统计：口径说明（HTML）', 'textarea'],
                ['footerBottom', '页脚底部文案', 'text'],
                ['updated', '更新时间', 'text']
            ]
        },
        site: {
            label: '站点信息', type: 'kv',
            fields: [
                ['scrollNotice', '顶部滚动公告', 'textarea'],
                ['totalMembers', '全域在册人数', 'text'],
                ['recordNumber', '备案号', 'text'],
                ['chiefManager', '全域总负责人', 'text'],
                ['actingLeader', '代总群主', 'text'],
                ['compilers', '档案编纂', 'text'],
                ['references', '参考资料', 'textarea'],
                ['maintainer', '技术维护', 'text'],
                ['copyright', '版权所有', 'text']
            ]
        },
        people: {
            label: '人物', type: 'object', keyLabel: 'ID',
            fields: [['name', '姓名', 'text'], ['post', '头衔', 'text']],
            extra: ['text'],
            avatar: 'img',
            avatarUpload: true
        },
        zones: {
            label: '分区', type: 'object',
            keyLabel: '区号',
            fields: [['name', '名称', 'text'], ['desc', '规模与定位', 'text'], ['status', '状态', 'select'], ['fullName', '群名', 'text'], ['url', '群链接', 'text']],
            statusOptions: [['open', '正常开放'], ['disabled', '长眠/停用'], ['canceled', '已撤编/封存'], ['paralyzed', '瘫痪']],
            extra: ['detail']
        }
    };

    function toggleForm() {
        var box = $('formBox');
        if (!box.classList.contains('hide')) { closeForm(); return; }
        if (!state.current) { msg('先选择文件', 'err'); return; }
        var key = state.current.replace(/\.json$/, '');
        if (!FORM_KINDS[key]) { msg('该文件暂不支持表单视图，请用 JSON 编辑', 'err'); return; }
        renderForm(key);
    }

    function closeForm() {
        $('formBox').classList.add('hide');
        $('btnFormToggle').classList.remove('active');
        state.formKey = null;
        state.formKind = null;
    }

    function renderForm(key) {
        var kind = FORM_KINDS[key];
        var data;
        try { data = JSON.parse($('editor').value); } catch (e) { msg('JSON 有语法错误，无法切换表单', 'err'); return; }
        state.formKey = key;
        state.formKind = kind;
        $('formBox').classList.remove('hide');
        $('btnFormToggle').classList.add('active');
        if (kind.type === 'table') {
            if (!data || !Array.isArray(data.rows)) { msg('数据结构不符合普查表格式', 'err'); closeForm(); return; }
            state.formObj = JSON.parse(JSON.stringify(data));
            $('formTitle').textContent = kind.label + ' · 共 ' + state.formObj.rows.length + ' 次';
            $('btnFormAdd').style.display = '';
            drawSurveyTable();
            return;
        }
        if (kind.type === 'kv') {
            state.formObj = JSON.parse(JSON.stringify(data));
            $('formTitle').textContent = kind.label + ' · 顶部公告、人数、备案与版权';
            $('btnFormAdd').style.display = 'none';
            drawKvForm();
            return;
        }
        if (kind.type === 'object') {
            if (Array.isArray(data)) { msg('数据结构不是对象，无法用这个表单', 'err'); closeForm(); return; }
            state.formObj = JSON.parse(JSON.stringify(data));
            $('formTitle').textContent = kind.label + ' · 共 ' + Object.keys(state.formObj).length + ' 项';
            $('btnFormAdd').style.display = 'none';
            drawObjectRows();
            return;
        }
        if (!Array.isArray(data)) { msg('数据结构不是数组，无法用表单', 'err'); closeForm(); return; }
        state.formData = JSON.parse(JSON.stringify(data));
        $('formTitle').textContent = kind.label + ' · 共 ' + state.formData.length + ' 条（新在上）';
        $('btnFormAdd').style.display = '';
        $('btnFormAdd').style.display = '';
        drawFormRows();
    }

    // 普查表：表格编辑
    function drawSurveyTable() {
        var d = state.formObj;
        var list = $('formList');
        var heads = d.headers || ['日期', '主编区合计', '全群系在册', '备注'];
        var rows = d.rows || [];
        var html = '<div class="sv-form"><table class="sv-form-table"><thead><tr>' +
            heads.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
            '<th></th></tr></thead><tbody>' +
            rows.map(function (r, i) {
                return '<tr>' + heads.map(function (_, j) {
                    return '<td><input data-i="' + i + '" data-j="' + j + '" value="' + esc(r[j] == null ? '' : r[j]) + '"></td>';
                }).join('') + '<td><button class="form-del" data-del="' + i + '">✕</button></td></tr>';
            }).join('') + '</tbody></table></div>';
        list.innerHTML = html;

        list.querySelectorAll('input').forEach(function (el) {
            el.addEventListener('input', function () {
                var i = +el.dataset.i, j = +el.dataset.j;
                state.formObj.rows[i][j] = el.value;
                syncObjToJson();
            });
        });
        list.querySelectorAll('[data-del]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var i = +btn.dataset.del;
                dialog({ title: '删除这一次普查？', body: (state.formObj.rows[i] || []).join(' · '), okText: '删除', danger: true })
                    .then(function (yes) {
                        if (!yes) return;
                        state.formObj.rows.splice(i, 1);
                        $('formTitle').textContent = '普查表 · 共 ' + state.formObj.rows.length + ' 次';
                        drawSurveyTable();
                        syncObjToJson();
                    });
            });
        });
    }

    function addSurveyRow() {
        if (!state.formObj || !state.formObj.rows) return;
        var cols = (state.formObj.headers || []).length || 4;
        var row = new Array(cols).fill('');
        row[0] = new Date().toISOString().slice(0, 10);
        state.formObj.rows.push(row);
        $('formTitle').textContent = '普查表 · 共 ' + state.formObj.rows.length + ' 次';
        drawSurveyTable();
        syncObjToJson();
    }

    // 站点信息：键值表单
    function drawKvForm() {
        var kind = state.formKind;
        var list = $('formList');
        list.innerHTML = kind.fields.map(function (f) {
            var key = f[0], label = f[1], type = f[2];
            var val = state.formObj[key] == null ? '' : String(state.formObj[key]);
            if (type === 'textarea') {
                return '<div class="form-row"><div class="form-cell">' +
                    '<label class="frow"><span>' + label + '</span>' +
                    '<textarea rows="3" data-k="' + key + '">' + esc(val) + '</textarea></label></div></div>';
            }
            if (type === 'select') {
                var opts = (f[3] || []).map(function (o) {
                    return '<option value="' + esc(o[0]) + '"' + (val === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
                }).join('');
                return '<div class="form-row"><div class="form-cell">' +
                    '<label class="frow"><span>' + label + '</span>' +
                    '<select data-k="' + key + '">' + opts + '</select></label></div></div>';
            }
            if (type === 'bool') {
                var bv = (state.formObj[key] === true || state.formObj[key] === 'true') ? 'true' : 'false';
                return '<div class="form-row"><div class="form-cell">' +
                    '<label class="frow"><span>' + label + '</span>' +
                    '<select data-k="' + key + '" data-bool="1">' +
                    '<option value="true"' + (bv === 'true' ? ' selected' : '') + '>显示</option>' +
                    '<option value="false"' + (bv === 'false' ? ' selected' : '') + '>隐藏</option></select></label></div></div>';
            }
            return '<div class="form-row"><div class="form-cell">' +
                '<label class="frow"><span>' + label + '</span>' +
                '<input data-k="' + key + '" value="' + esc(val) + '"></label></div></div>';
        }).join('');
        list.querySelectorAll('input,textarea,select').forEach(function (el) {
            var h = function () {
                state.formObj[el.dataset.k] = el.dataset.bool === '1' ? (el.value === 'true') : el.value;
                syncObjToJson();
            };
            el.addEventListener('input', h);
            el.addEventListener('change', h);
        });
    }

    // 对象类表单：分区（每行一个区）
    function drawObjectRows() {
        var kind = state.formKind;
        var obj = state.formObj;
        var list = $('formList');
        var keys = Object.keys(obj);
        if (!keys.length) { list.innerHTML = '<p class="adm-note">没有条目</p>'; return; }
        list.innerHTML = keys.map(function (k) {
            var row = obj[k] || {};
            var cells = kind.fields.map(function (f) {
                var name = f[0], label = f[1], type = f[2];
                var val = String(row[name] == null ? '' : row[name]).replace(/"/g, '&quot;');
                if (type === 'select') {
                    var opts = (kind.statusOptions || []).map(function (o) {
                        return '<option value="' + o[0] + '"' + (row[name] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
                    }).join('');
                    return '<label class="frow"><span>' + label + '</span><select data-k="' + esc(k) + '" data-f="' + name + '">' + opts + '</select></label>';
                }
                return '<label class="frow"><span>' + label + '</span><input data-k="' + esc(k) + '" data-f="' + name + '" value="' + esc(val) + '"></label>';
            }).join('');
            var extraLabel = state.formKind === FORM_KINDS.people ? '履历' : '详情';
            var extraBtn = (kind.extra || []).length
                ? '<button class="form-del" data-detail="' + esc(k) + '" title="编辑' + extraLabel + '">' + extraLabel + '</button>' : '';
            var ava = '';
            if (kind.avatar && row[kind.avatar]) {
                var avaSrc = /^(https?:|data:|\/)/.test(String(row[kind.avatar])) ? row[kind.avatar] : '../' + row[kind.avatar];
                ava = '<img class="form-ava" src="' + esc(avaSrc) + '" alt="" onerror="this.style.visibility=\'hidden\'">';
            } else if (kind.avatar) {
                ava = '<span class="form-ava blank">' + esc(String(row.name || k).slice(0, 1)) + '</span>';
            }
            var upBtn = kind.avatarUpload ? '<button class="form-del" data-avup="' + esc(k) + '" title="上传新头像">换头像</button>' : '';
            return '<div class="form-row">' + ava + '<div class="form-idx">' + esc(k) + '</div><div class="form-cell">' + cells + '</div>' + extraBtn + upBtn + '</div>';
        }).join('');

        list.querySelectorAll('input,select').forEach(function (el) {
            var h = function () {
                var k = el.dataset.k, f = el.dataset.f;
                if (!state.formObj[k]) return;
                state.formObj[k][f] = el.value;
                syncObjToJson();
            };
            el.addEventListener('input', h);
            el.addEventListener('change', h);
        });
        list.querySelectorAll('[data-avup]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var k = btn.dataset.avup;
                var input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/png,image/jpeg,image/webp';
                input.onchange = function () {
                    var f = input.files[0];
                    if (!f) return;
                    readMediaImage(f, 200).then(function (dataURL) {
                        return api('/media/upload', { method: 'POST', body: { name: k + '-avatar-' + Date.now().toString(36), data: dataURL } });
                    }).then(function (r) {
                        state.formObj[k].img = r.path;
                        syncObjToJson();
                        drawObjectRows();
                        msg('头像已上传：' + r.path + '（记得保存）', 'ok');
                    }).catch(function (e) { msg('头像上传失败：' + e.message, 'err'); });
                };
                input.click();
            });
        });
        list.querySelectorAll('[data-detail]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var k = btn.dataset.detail;
                var fname = (state.formKind.extra || ['detail'])[0];
                var cur = state.formObj[k] && state.formObj[k][fname] || '';
                var box = document.createElement('div');
                box.className = 'form-detail';
                box.innerHTML = '<label class="frow"><span>详情</span><textarea rows="8">' + esc(cur) + '</textarea></label>' +
                    '<div class="form-detail-btns"><button class="btn small" data-act="cancel">取消</button>' +
                    '<button class="btn small primary" data-act="ok">应用</button></div>';
                btn.parentNode.appendChild(box);
                var ta = box.querySelector('textarea');
                ta.focus();
                box.querySelector('[data-act="cancel"]').onclick = function () { box.remove(); };
                box.querySelector('[data-act="ok"]').onclick = function () {
                    state.formObj[k][fname] = ta.value;
                    syncObjToJson();
                    box.remove();
                    msg('详情已修改，记得保存', 'warn');
                };
            });
        });
    }

    function syncObjToJson() {
        $('editor').value = JSON.stringify(state.formObj, null, 2);
        msg('表单已同步到 JSON，记得保存', 'warn');
    }

    function drawFormRows() {
        var kind = FORM_KINDS[state.formKey];
        var list = $('formList');
        if (!state.formData.length) {
            list.innerHTML = '<p class="adm-note">还没有条目，点右上角新增</p>';
            return;
        }
        list.innerHTML = state.formData.map(function (row, i) {
            var cells = kind.fields.map(function (f) {
                var name = f[0], label = f[1], type = f[2];
                var val = String(row[name] == null ? '' : row[name]).replace(/"/g, '&quot;');
                if (type === 'textarea') {
                    return '<label class="frow"><span>' + label + '</span><textarea data-i="' + i + '" data-f="' + name + '" rows="2">' + esc(val) + '</textarea></label>';
                }
                if (type === 'date') {
                    return '<label class="frow date"><span>' + label + '</span><input type="date" data-i="' + i + '" data-f="' + name + '" value="' + esc(val) + '"></label>';
                }
                if (type === 'bool') {
                    var bv = (row[name] === true || row[name] === 'true' || row[name] === 1 || row[name] === '1');
                    return '<label class="frow"><span>' + label + '</span><select data-i="' + i + '" data-f="' + name + '" data-bool="1">' +
                        '<option value="true"' + (bv ? ' selected' : '') + '>隐藏</option>' +
                        '<option value="false"' + (!bv ? ' selected' : '') + '>显示</option></select></label>';
                }
                return '<label class="frow"><span>' + label + '</span><input data-i="' + i + '" data-f="' + name + '" value="' + esc(val) + '"></label>';
            }).join('');
            var imgBtn = kind.imageField ? '<button class="form-del" data-imgup="' + i + '" title="上传图片">换图</button>' : '';
            return '<div class="form-row"><div class="form-idx">' + (i + 1) + '</div><div class="form-cell">' + cells + '</div>' +
                imgBtn + '<button class="form-del" data-i="' + i + '" title="删除这条">✕</button></div>';
        }).join('');

        list.querySelectorAll('input,textarea,select').forEach(function (el) {
            var h = function () {
                var i = +el.dataset.i, f = el.dataset.f;
                state.formData[i][f] = el.dataset.bool === '1' ? (el.value === 'true') : el.value;
                syncFormToJson();
            };
            el.addEventListener('input', h);
            el.addEventListener('change', h);
        });
        if (kind.imageField) {
            list.querySelectorAll('[data-imgup]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var i = +btn.dataset.imgup;
                    var input = document.createElement('input');
                    input.type = 'file';
                    input.accept = 'image/png,image/jpeg,image/webp';
                    input.onchange = function () {
                        var f = input.files[0];
                        if (!f) return;
                        readMediaImage(f, 1400).then(function (dataURL) {
                            return api('/media/upload', { method: 'POST', body: { name: 'banner-' + Date.now().toString(36), data: dataURL } });
                        }).then(function (r) {
                            state.formData[i][kind.imageField] = r.path;
                            syncFormToJson();
                            drawFormRows();
                            msg('图片已上传并引用：' + r.path + '（记得保存）', 'ok');
                        }).catch(function (e) { msg('图片上传失败：' + e.message, 'err'); });
                    };
                    input.click();
                });
            });
        }
        list.querySelectorAll('.form-del').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var i = +btn.dataset.i;
                var t = state.formData[i][kind.fields[1][0]] || '';
                dialog({ title: '删除这一条？', body: String(t).slice(0, 40), okText: '删除', danger: true })
                    .then(function (yes) {
                        if (!yes) return;
                        state.formData.splice(i, 1);
                        $('formTitle').textContent = kind.label + ' · 共 ' + state.formData.length + ' 条（新在上）';
                        drawFormRows();
                        syncFormToJson();
                    });
            });
        });
    }

    function syncFormToJson() {
        // 按日期倒序，新的在上（FAQ / MOD 项目 / 横幅保留原顺序）
        var kind = FORM_KINDS[state.formKey];
        if (kind.sort !== false) {
            state.formData.sort(function (a, b) {
                return String(b[kind.fields[0][0]] || '').localeCompare(String(a[kind.fields[0][0]] || ''));
            });
        }
        $('editor').value = JSON.stringify(state.formData, null, 2);
        msg('表单已同步到 JSON，记得保存', 'warn');
    }

    function addFormRow() {
        var kind = FORM_KINDS[state.formKey];
        if (kind.type === 'table') { addSurveyRow(); return; }
        var row = {};
        kind.fields.forEach(function (f) {
            row[f[0]] = f[2] === 'date' ? new Date().toISOString().slice(0, 10) : (f[2] === 'bool' ? false : '');
        });
        state.formData.unshift(row);
        $('formTitle').textContent = kind.label + ' · 共 ' + state.formData.length + ' 条（新在上）';
        drawFormRows();
        syncFormToJson();
        var first = $('formList').querySelector('input,textarea');
        if (first) first.focus();
    }

    /* ---------- 历史版本 ---------- */
    function toggleHistory() {
        var box = $('historyBox');
        if (!box.classList.contains('hide')) { box.classList.add('hide'); return; }
        if (!state.current) { msg('先选择文件', 'err'); return; }
        if (state.mode === 'local') { msg('本地快照没有版本历史', 'err'); return; }
        box.classList.remove('hide');
        $('historyList').innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/history/' + state.current).then(function (r) {
            var list = r.commits || [];
            if (!list.length) { $('historyList').innerHTML = '<p class="adm-note">暂无提交记录</p>'; return; }
            $('historyList').innerHTML = list.map(function (c, i) {
                var d = new Date(c.date);
                var p2 = n => String(n).padStart(2, '0');
                var when = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) +
                           ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
                return '<div class="hist-row" data-sha="' + esc(c.sha) + '">' +
                    '<span class="hist-sha">' + esc(c.short) + '</span>' +
                    '<span class="hist-msg">' + esc(c.message || '(无提交信息)') + '</span>' +
                    '<span class="hist-date">' + when + '</span>' +
                    (i === 0 ? '<span class="hist-cur">当前</span>' : '<span class="hist-act">载入</span><button class="form-del" data-rollback="' + esc(c.sha) + '" data-short="' + esc(c.short || '') + '" title="一键回滚">回滚</button>') +
                    '</div>';
            }).join('');
            $('historyList').querySelectorAll('.hist-row').forEach(function (row) {
                row.addEventListener('click', function () {
                    loadVersion(row.dataset.sha);
                });
            });
            $('historyList').querySelectorAll('[data-rollback]').forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    e.stopPropagation();
                    doRollback(btn.dataset.rollback, btn.dataset.short || (btn.dataset.rollback || '').slice(0, 7));
                });
            });
        }).catch(function (e) {
            $('historyList').innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }

    function loadVersion(sha) {
        if (!sha || !state.current) return;
        msg('载入历史版本 ' + sha.slice(0, 7) + '…');
        api('/admin/version/' + state.current + '?ref=' + encodeURIComponent(sha)).then(function (r) {
            var pretty = r.text;
            try { pretty = JSON.stringify(JSON.parse(r.text), null, 2); } catch (e) {}
            $('editor').value = pretty;
            hide($('diffBox'), true);
            msg('已载入 ' + sha.slice(0, 7) + ' 版本；点「保存并提交」即回滚到此版本', 'ok');
            log('载入历史版本 ' + state.current + ' @ ' + sha.slice(0, 7), 'ok');
        }).catch(function (e) {
            msg('载入失败：' + e.message, 'err');
        });
    }

    function doRollback(sha, short) {
        if (!state.current || !sha) return;
        if (state.user.role === 'viewer') { msg('只读成员不能回滚', 'err'); return; }
        dialog({ title: '回滚到 ' + short + '？', body: '将直接用该版本覆盖 ' + state.current + ' 并提交一次新提交；之后仍可在历史版本中回滚回来。', okText: '回滚', danger: true })
            .then(function (yes) {
                if (!yes) return;
                msg('读取历史版本…');
                api('/admin/version/' + state.current + '?ref=' + encodeURIComponent(sha)).then(function (r) {
                    var parsed = JSON.parse(r.text);
                    var text = JSON.stringify(parsed, null, 2);
                    return api('/data/' + state.current, { method: 'PUT', body: { text: text, sha: state.sha, message: '回滚 ' + state.current + ' 至 ' + short + '（' + state.user.username + '）' } });
                }).then(function (r) {
                    if (r.sha) state.sha = r.sha;
                    return api('/admin/version/' + state.current + '?ref=' + encodeURIComponent(sha)).then(function (v) {
                        var pretty = v.text;
                        try { pretty = JSON.stringify(JSON.parse(v.text), null, 2); } catch (e) {}
                        $('editor').value = pretty;
                        state.original = pretty;
                        $('editorTitle').textContent = state.current + '　·　云端 · sha ' + String(state.sha || '').slice(0, 7);
                        hide($('diffBox'), true);
                        $('historyBox').classList.add('hide');
                        msg('已回滚并提交：' + short, 'ok');
                        log('回滚 ' + state.current + ' 至 ' + short, 'ok');
                    });
                }).catch(function (e) {
                    msg('回滚失败：' + e.message, 'err');
                    log('回滚失败：' + e.message, 'err');
                });
            });
    }

    function startPreview() {
        if (!state.current) { msg('先选择文件', 'err'); return; }
        try { JSON.parse($('editor').value); } catch (e) { msg('JSON 语法错误，无法预览：' + e.message, 'err'); return; }
        try {
            var old = [];
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && k.indexOf('xinyushe-preview:') === 0) old.push(k);
            }
            old.forEach(function (k) { localStorage.removeItem(k); });
            localStorage.setItem('xinyushe-preview:' + state.current, $('editor').value);
            localStorage.setItem('xinyushe-preview-file', state.current);
        } catch (e) {
            msg('无法写入本地预览：' + e.message, 'err');
            return;
        }
        var target = state.current === 'changelog.json' ? '../changelog.html' : '../index.html';
        window.open(target + '?preview=1', '_blank');
        msg('已在新页面打开前台预览（当前未保存改动）', 'ok');
    }

    /* ---------- 编辑器工具 ---------- */
    function doFormat() {
        try { $('editor').value = JSON.stringify(JSON.parse($('editor').value), null, 2); msg('已格式化', 'ok'); }
        catch (e) { msg('JSON 语法错误：' + e.message, 'err'); }
    }
    function doCheck() {
        try {
            var d = JSON.parse($('editor').value);
            var kind = Array.isArray(d) ? '数组 ' + d.length + ' 项' : '对象 ' + Object.keys(d).length + ' 键';
            msg('语法正确 · ' + kind, 'ok');
        } catch (e) { msg('JSON 语法错误：' + e.message, 'err'); }
    }
    function doDownload() {
        if (!state.current) { msg('先选择文件', 'err'); return; }
        var blob = new Blob([$('editor').value], { type: 'application/json;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = state.current;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
        log('导出 ' + state.current, 'ok');
    }
    function doRevert() {
        if (!state.current) return;
        $('editor').value = state.original;
        hide($('diffBox'), true);
        msg('已还原');
    }
    function doDiff() {
        var box = $('diffBox');
        if (!box.classList.contains('hide')) { hide(box, true); return; }
        var a = state.original.split('\n'), b = $('editor').value.split('\n');
        var out = [], max = Math.max(a.length, b.length);
        for (var i = 0; i < max; i++) {
            if (a[i] === b[i]) { if (out.length && i < 300) out.push('<span class="same">  ' + esc(a[i]) + '</span>'); continue; }
            if (a[i] !== undefined) out.push('<span class="del">- ' + esc(a[i]) + '</span>');
            if (b[i] !== undefined) out.push('<span class="add">+ ' + esc(b[i]) + '</span>');
        }
        box.innerHTML = out.length ? out.join('') : '<span class="same">没有改动</span>';
        box.classList.remove('hide');
    }

    /* ---------- 成员管理 ---------- */
    function loadResetRequests() {
        var box = $('resetReqList');
        if (!box) return;
        box.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/resets').then(function (r) {
            var list = r.requests || [];
            $('resetReqCount').textContent = list.length;
            if (!list.length) { box.innerHTML = '<p class="adm-note">暂无密码重置申请</p>'; return; }
            box.innerHTML = list.map(function (x) {
                var d = new Date(x.created || Date.now());
                var p2 = function (n) { return String(n).padStart(2, '0'); };
                var when = (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
                return '<div class="mem-row"><b>' + esc(x.username) + '</b>' +
                    '<span class="mem-date">' + esc(x.reason || '') + '</span><em>' + when + '</em>' +
                    '<span class="mem-act" data-reset-approve="' + esc(x.username) + '">批准</span>' +
                    '<span class="mem-act danger" data-reset-reject="' + esc(x.username) + '">拒绝</span></div>';
            }).join('');
            box.querySelectorAll('[data-reset-approve]').forEach(function (btn) {
                btn.addEventListener('click', function () { resetReqAction(btn.dataset.resetApprove, 'approve'); });
            });
            box.querySelectorAll('[data-reset-reject]').forEach(function (btn) {
                btn.addEventListener('click', function () { resetReqAction(btn.dataset.resetReject, 'reject'); });
            });
        }).catch(function (e) {
            box.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }
    function resetReqAction(username, action) {
        var label = action === 'approve' ? '批准并重置' : '拒绝';
        dialog({ title: label + '该密码重置申请？', body: username, okText: label, danger: action !== 'approve' }).then(function (yes) {
            if (!yes) return;
            api('/admin/reset-approve', { method: 'POST', body: { username: username, action: action } }).then(function (r) {
                msg(r.message || '已处理', 'ok');
                loadResetRequests();
            }).catch(function (e) {
                msg('处理失败：' + e.message, 'err');
            });
        });
    }

    function loadMembers() {
        if (!state.user || !state.user.role) {
            $('userList').innerHTML = '<p class="adm-note">请先登录</p>';
            return;
        }
        var myRole = state.user.role;
        var isStaff = (ROLE_RANK[myRole] || 0) >= 3;

        api('/members').then(function (r) {
            state.memberList = r.members || [];
            $('userCount').textContent = state.memberList.length;
            var box = $('userList');
            box.innerHTML = state.memberList.map(memberRowHtml).join('') || '<p class="adm-note">还没有成员</p>';
            bindMemberActions(box);
            applyMemberFilter();
        }).catch(function (e) {
            log('读取成员失败：' + e.message, 'err');
            $('userList').innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });

        var reqBox = $('reqList');
        if (!isStaff) {
            reqBox.innerHTML = '<p class="adm-note">需要超级管理员及以上权限</p>';
            $('reqCount').textContent = '—';
            return;
        }
        reqBox.innerHTML = '<p class="adm-note">读取中…</p>';
        api('/admin/requests').then(function (r) {
            state.requests = r.requests || [];
            $('reqCount').textContent = state.requests.length;
            if (!state.requests.length) {
                reqBox.innerHTML = '<p class="adm-note">暂无待审批申请</p>';
                return;
            }
            reqBox.innerHTML = state.requests.map(function (q) {
                return '<div class="mem-row"><b>' + esc(q.username) + '</b>' +
                    '<span class="mem-date">' + esc(q.reason || '未填写理由') + '</span>' +
                    '<span class="mem-act ok" data-u="' + esc(q.username) + '" data-a="approve">批准</span>' +
                    '<span class="mem-act danger" data-u="' + esc(q.username) + '" data-a="reject">拒绝</span></div>';
            }).join('');
            reqBox.querySelectorAll('.mem-act').forEach(function (el) {
                el.addEventListener('click', function () {
                    api('/admin/approve', { method: 'POST', body: { username: el.dataset.u, action: el.dataset.a } })
                        .then(function (r) {
                            dialog({ title: '已处理', body: r.message, okText: '好' });
                            loadMembers();
                        })
                        .catch(function (e) { dialog({ title: '操作失败', body: e.message, okText: '知道了' }); });
                });
            });
        }).catch(function (e) {
            log('读取申请失败：' + e.message, 'err');
            reqBox.innerHTML = '<p class="adm-note">读取失败：' + esc(e.message) + '</p>';
        });
    }


    function doSelfPassword() {
        var oldP = $('selfOldPass').value;
        var p = $('selfPass').value;
        var p2 = $('selfPass2').value;
        var hint = $('selfHint');
        if (!oldP) { hint.textContent = '请输入原密码'; hint.className = 'adm-hint err'; return; }
        var pw2 = passwordProblem(p);
        if (pw2) { hint.textContent = pw2; hint.className = 'adm-hint err'; return; }
        if (p !== p2) { hint.textContent = '两次输入的新密码不一致'; hint.className = 'adm-hint err'; return; }
        if (p === oldP) { hint.textContent = '新密码不能与原密码相同'; hint.className = 'adm-hint err'; return; }
        hint.textContent = '修改中…'; hint.className = 'adm-hint';
        api('/admin/password', { method: 'POST', body: { username: state.user.username, password: p, oldPassword: oldP } })
            .then(function (r) {
                hint.textContent = '✓ 已修改，下次请用新密码登录';
                hint.className = 'adm-hint ok';
                $('selfOldPass').value = ''; $('selfPass').value = ''; $('selfPass2').value = '';
                log('修改了自己的密码', 'ok');
            })
            .catch(function (e) { hint.textContent = '✗ ' + e.message; hint.className = 'adm-hint err'; });
    }

    function applyRoleOptions() {
        var sel = $('newRole');
        if (!sel) return;
        var myRank = ROLE_RANK[state.user.role] || 0;
        Array.prototype.forEach.call(sel.options, function (op) {
            var r = ROLE_RANK[op.value] || 0;
            op.disabled = state.user.role === 'owner' ? op.value === 'owner' : r >= 3;
        });
        if (state.user.role === 'super' && ROLE_RANK[sel.value] >= 3) sel.value = 'editor';
    }

    function passwordProblem(pw) {
        var p = String(pw || '');
        if (p.length < 8) return '密码至少 8 位';
        if (p.length > 64) return '密码太长（上限 64 位）';
        var kinds = 0;
        if (/[a-z]/.test(p)) kinds++;
        if (/[A-Z]/.test(p)) kinds++;
        if (/[0-9]/.test(p)) kinds++;
        if (/[^A-Za-z0-9]/.test(p)) kinds++;
        if (kinds < 3) return '密码需包含大小写字母、数字、符号中至少三类';
        if (/^(.)\1+$/.test(p)) return '密码不能是同一个字符重复';
        return null;
    }

    function genPassword() {
        var lower = 'abcdefghijkmnpqrstuvwxyz';
        var upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        var digit = '23456789';
        var sym = '!@#$%&*?';
        var all = lower + upper + digit + sym;
        var buf = new Uint32Array(16);
        crypto.getRandomValues(buf);
        var out = lower[buf[0] % lower.length] + upper[buf[1] % upper.length] +
                  digit[buf[2] % digit.length] + sym[buf[3] % sym.length];
        for (var i = 4; i < 16; i++) out += all[buf[i] % all.length];
        return out.split('').sort(function () { return Math.random() - 0.5; }).join('');
    }

    function doCreateUser() {
        var u = $('newUser').value.trim().toLowerCase();
        var p = $('newPass').value;
        var role = $('newRole').value;
        if (!/^[a-z0-9_]{3,20}$/.test(u)) { $('createHint').textContent = '账号需 3–20 位小写字母/数字/下划线'; return; }
        var pw1 = passwordProblem(p);
        if (pw1) { $('createHint').textContent = pw1; return; }
        dialog({
            title: '确认创建账号',
            body: '账号：' + u + '\n密码：' + p + '\n角色：' + (ROLE_NAME[role] || role) + '\n\n创建后请把账号密码私下发给对方。',
            okText: '确认创建'
        }).then(function (yes) {
            if (!yes) return;
            doCreateUserConfirmed(u, p, role);
        });
    }

    function doCreateUserConfirmed(u, p, role) {
        $('createHint').textContent = '创建中…';
        api('/admin/create', { method: 'POST', body: { username: u, password: p, role: role } })
            .then(function (r) {
                $('createHint').textContent = r.message;
                log(r.message, 'ok');
                $('newUser').value = ''; $('newPass').value = '';
                loadMembers();
            })
            .catch(function (e) { $('createHint').textContent = e.message; });
    }

    /* ---------- 标签页 ---------- */
    function initTabs() {
        document.querySelectorAll('.adm-tab').forEach(function (btn) {
            btn.addEventListener('click', function () {
                document.querySelectorAll('.adm-tab').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
                var t = btn.dataset.tab;
                hide($('pageData'), t !== 'data');
                hide($('pageMembers'), t !== 'members');
                hide($('pageBatch'), t !== 'batch');
                hide($('pageSchedule'), t !== 'schedule');
                hide($('pageMedia'), t !== 'media');
                hide($('pageHealth'), t !== 'health');
                hide($('pageGuide'), t !== 'guide');
                hide($('pageChangelog'), t !== 'changelog');
                hide($('pageLog'), t !== 'log');
                if (t === 'members') { loadMembers(); loadSessions(); loadTrash(); loadResetRequests(); }
                if (t === 'batch') { loadBatchZones(); loadBatchSurvey(); }
                if (t === 'schedule') { if ($('schedDate') && !$('schedDate').value) $('schedDate').value = new Date().toISOString().slice(0, 10); loadSchedule(); }
                if (t === 'media') loadMedia();
                if (t === 'health') runHealthCheck();
                if (t === 'changelog') loadChangelog();
                if (t === 'log') loadAudit();
            });
        });
    }

    /* ---------- 初始化 ---------- */
    function init() {
        $('loginBtn').addEventListener('click', doLogin);
        $('loginPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
        $('applyBtn').addEventListener('click', doApply);
        $('altBtn').addEventListener('click', function () { showScreen('applyScreen'); });
        $('forgotBtn').addEventListener('click', function () { showScreen('resetScreen'); });
        $('resetBtn').addEventListener('click', doResetRequest);
        $('resetBack').addEventListener('click', function () { showScreen('loginScreen'); });
        $('btnApplyAva').addEventListener('click', function () { $('applyAvaFile').click(); });
        $('applyAvaFile').addEventListener('change', function () {
            var f = this.files[0];
            if (!f) return;
            readImageAsDataURL(f, 160).then(function (data) {
                applyAvatarData = data;
                $('applyAvaPreview').innerHTML = '<img src="' + data + '" alt="">';
            }).catch(function (e) { $('applyErr').textContent = e.message; });
        });
        $('backLogin').addEventListener('click', function () { showScreen('loginScreen'); });
        $('logoutBtn').addEventListener('click', doLogout);
        $('btnCreate').addEventListener('click', doCreateUser);
        if ($('memSearch')) $('memSearch').addEventListener('input', applyMemberFilter);
        if ($('memFilter')) $('memFilter').addEventListener('change', applyMemberFilter);
        if ($('btnExportMembers')) $('btnExportMembers').addEventListener('click', exportMembers);
        if ($('btnReloadAudit')) $('btnReloadAudit').addEventListener('click', loadAudit);
        if ($('auditSearch')) $('auditSearch').addEventListener('input', renderAudit);
        if ($('btnAuditExport')) $('btnAuditExport').addEventListener('click', exportAuditCsv);
        if ($('btnReloadSessions')) $('btnReloadSessions').addEventListener('click', loadSessions);
        if ($('btnReloadTrash')) $('btnReloadTrash').addEventListener('click', loadTrash);
        $('btnSelfPass').addEventListener('click', doSelfPassword);
        $('btnSaveProfile').addEventListener('click', doSaveProfile);
        $('btnPickAvatar').addEventListener('click', function () { $('myAvatarFile').click(); });
        $('btnPickLogo').addEventListener('click', function () { $('logoFile').click(); });
        document.querySelectorAll('.pw-eye').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var el = $(btn.dataset.target);
                if (!el) return;
                el.type = el.type === 'password' ? 'text' : 'password';
                btn.style.opacity = el.type === 'text' ? '1' : '.55';
            });
        });
        $('btnRandPass').addEventListener('click', function () {
            var p = genPassword();
            $('newPass').type = 'text';
            $('newPass').value = p;
            $('createHint').textContent = '已生成，记得复制保存';
            $('createHint').className = 'adm-hint warn';
        });
        $('newRole').addEventListener('change', function () {
            var hints = {
                editor: '管理：可改公告、分区、人物、普查等日常数据',
                viewer: '只读：只能查看，不能保存任何修改',
                super: '超级管理员：全部数据 + 管理编辑与只读成员',
                owner: '网站总长：仅你本人，可移除任何其他人'
            };
            $('roleHint').textContent = hints[this.value] || '';
        });
        $('myAvatarFile').addEventListener('change', function () {
            var f = this.files[0];
            if (!f) return;
            $('myAvatarFileName').textContent = f.name;
            readImageAsDataURL(f, 160).then(function (data) {
                $('myAvatar').innerHTML = '<img src="' + data + '" alt="">';
                $('profileHint').textContent = '新头像已就绪，点右边按钮保存';
                $('profileHint').className = 'adm-hint warn';
            }).catch(function (e) {
                $('profileHint').textContent = e.message;
            });
        });
        $('logoFile').addEventListener('change', function () {
            var f = this.files[0];
            if (!f) return;
            $('logoFileName').textContent = f.name;
            readImageAsDataURL(f, 512).then(function (data) {
                $('logoPreview').innerHTML = '<img src="' + data + '" alt="">';
                $('logoHint').textContent = '新 logo 已就绪，点右边按钮上传';
                $('logoHint').className = 'adm-hint warn';
            }).catch(function (e) {
                $('logoHint').textContent = e.message;
            });
        });
        $('myName').addEventListener('input', function () {
            $('profileHint').textContent = '有未保存的修改';
            $('profileHint').className = 'adm-hint warn';
        });
        $('btnSaveLogo').addEventListener('click', doSaveLogo);
        if ($('btnResetLogo')) $('btnResetLogo').addEventListener('click', doResetLogo);

        $('srcCloud').addEventListener('click', function () {
            state.mode = 'cloud';
            $('srcCloud').classList.add('active'); $('srcLocal').classList.remove('active');
            $('srcNote').innerHTML = '云端模式直接读写仓库，保存后需要部署才会上线。';
            state.current = null; $('editor').value = ''; $('editorTitle').textContent = '选择左侧文件';
            loadFileList();
        });
        $('srcLocal').addEventListener('click', function () {
            state.mode = 'local';
            $('srcLocal').classList.add('active'); $('srcCloud').classList.remove('active');
            $('srcNote').innerHTML = '本地快照只读，用于对照与导出，不能提交。';
            state.current = null; $('editor').value = ''; $('editorTitle').textContent = '选择左侧文件';
            loadFileList();
        });

        $('btnReload').addEventListener('click', loadFileList);
        if ($('btnRunHealth')) $('btnRunHealth').addEventListener('click', runHealthCheck);
        if ($('btnMediaUpload')) $('btnMediaUpload').addEventListener('click', uploadMedia);
        if ($('btnBatchZonesRefresh')) $('btnBatchZonesRefresh').addEventListener('click', loadBatchZones);
        if ($('btnBatchZonesSave')) $('btnBatchZonesSave').addEventListener('click', saveBatchZones);
        if ($('btnBatchSurveySave')) $('btnBatchSurveySave').addEventListener('click', saveBatchSurvey);
        if ($('btnBatchNewsAdd')) $('btnBatchNewsAdd').addEventListener('click', batchAddNews);
        if ($('btnBatchTimelineAdd')) $('btnBatchTimelineAdd').addEventListener('click', batchAddTimeline);
        if ($('btnScheduleRefresh')) $('btnScheduleRefresh').addEventListener('click', loadSchedule);
        if ($('btnSchedAdd')) $('btnSchedAdd').addEventListener('click', addScheduledNews);
        if ($('btnExportAll')) $('btnExportAll').addEventListener('click', exportAllData);
        $('btnFormat').addEventListener('click', doFormat);
        $('btnCheck').addEventListener('click', doCheck);
        $('btnDownload').addEventListener('click', doDownload);
        $('btnRevert').addEventListener('click', doRevert);
        $('btnDiff').addEventListener('click', doDiff);
        $('btnSave').addEventListener('click', doSave);
        $('btnHistory').addEventListener('click', toggleHistory);
        $('btnPreview').addEventListener('click', startPreview);
        $('btnFormToggle').addEventListener('click', toggleForm);
        $('btnFormAdd').addEventListener('click', function () { if (state.formKey) addFormRow(); });
        $('btnHistoryClose').addEventListener('click', function () { $('historyBox').classList.add('hide'); });
        document.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); doSave(); }
        });

        initTabs();
        if (!restoreSession()) showScreen('loginScreen');
        if (location.search.indexOf('debug=1') >= 0) {
            setTimeout(function () {
                var d = document.createElement('pre');
                d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99998;background:#000;color:#0f0;' +
                    'font:11px/1.5 monospace;padding:8px;max-height:35vh;overflow:auto;';
                d.textContent = 'debug\nstate.user = ' + JSON.stringify(state.user, null, 1) +
                    '\ntoken = ' + (state.token ? state.token.slice(0, 8) + '…' : 'null') +
                    '\nROLE_NAME keys = ' + Object.keys(ROLE_NAME || {}).join(',') +
                    '\nappRoot hidden = ' + $('appRoot').classList.contains('hide');
                document.body.appendChild(d);
            }, 1500);
        }
        log('后台就绪');
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
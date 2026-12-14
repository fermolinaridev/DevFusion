// DevFusion — página do celular (Fase 10). Sem bibliotecas; todo texto vindo da máquina entra por
// textContent (nunca como HTML). O token fica num cookie HttpOnly que este script não enxerga.
'use strict';
(function () {
  var SPEND = [['ultra-baixo', 'Ultra baixo'], ['medio', 'Médio'], ['alto', 'Alto'], ['muito-alto', 'Muito alto'], ['ultra', 'Ultra']];
  var STATUS = { running: 'rodando', idle: 'parado', stopped: 'parado', failed: 'falhou', completed: 'concluído', awaiting_approval: 'esperando aprovação', rate_limited: 'limite do plano', disconnected: 'desconectado' };
  var TASK = { draft: 'rascunho', in_progress: 'em andamento', in_review: 'em revisão', approved: 'aprovada', rejected: 'rejeitada', cancelled: 'cancelada' };
  var EFFORT = { low: 'baixo', medium: 'médio', high: 'alto', xhigh: 'muito alto', max: 'máximo' };
  var state = null;
  var es = null;
  var refreshTimer = null;
  var $ = function (id) { return document.getElementById(id); };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function when(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function setConn(text, cls) { var c = $('conn'); c.textContent = text; c.className = 'pill ' + (cls || ''); }
  function msg(text) { $('msg').textContent = text || ''; }

  function api(path, body) {
    var opts = { credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opts.method = 'POST'; opts.headers['Content-Type'] = 'application/json'; opts.headers['X-DevFusion'] = '1'; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, json: j }; });
    });
  }
  function call(channel, arg) {
    return api('/api/call', { channel: channel, arg: arg }).then(function (r) {
      if (r.status === 401) { showPair(); throw new Error('Aparelho não pareado.'); }
      var res = r.json;
      if (!res || !res.ok) throw new Error((res && res.error && res.error.message) || 'Falhou.');
      return res.data;
    });
  }

  // ---------------------------------------------------------------- pareamento
  function showPair(err) {
    if (es) { es.close(); es = null; }
    $('dash').hidden = true; $('pair').hidden = false;
    setConn('não pareado', 'off');
    if (err) $('pair-error').textContent = err;
  }
  $('pair-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    $('pair-error').textContent = '';
    api('/api/pair', { code: $('pair-code').value.trim().toUpperCase(), name: $('pair-name').value.trim() }).then(function (r) {
      if (r.status !== 200 || !r.json.ok) { $('pair-error').textContent = r.json.error || 'Não foi possível parear.'; return; }
      load();
    }, function () { $('pair-error').textContent = 'Sem conexão com a máquina.'; });
  });
  // O QR traz o código depois de "#": o fragmento não vai para o servidor nem para logs. Apagado logo em seguida.
  var m = /[#&]c=([A-Z2-9]{8})/i.exec(location.hash);
  if (m) { $('pair-code').value = m[1].toUpperCase(); history.replaceState(null, '', location.pathname); }

  // ---------------------------------------------------------------- painel
  function load() {
    return api('/api/state').then(function (r) {
      if (r.status === 401) { showPair(); return; }
      if (r.status !== 200) { setConn('erro', 'off'); return; }
      state = r.json;
      $('pair').hidden = true; $('dash').hidden = false;
      render();
      listen();
    }, function () { setConn('sem conexão', 'off'); });
  }
  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(function () { refreshTimer = null; load(); }, 400);
  }
  function listen() {
    if (es) return;
    es = new EventSource('/api/events');
    es.onopen = function () { setConn('ao vivo', 'on'); };
    es.addEventListener('changed', scheduleRefresh);
    es.onerror = function () { setConn('reconectando…', ''); };
  }

  var NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Google Antigravity' };
  var SHORT = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

  function render() {
    var s = state;
    $('machine').textContent = s.machine + (s.workspace ? ' · ' + s.workspace : '');
    // Agentes
    var ag = $('agents'); clear(ag);
    ['claude', 'codex', 'antigravity'].forEach(function (id) {
      var a = s.agents.filter(function (x) { return x.agent === id; })[0];
      var card = el('div', 'card');
      var head = el('div', 'head');
      head.appendChild(el('div', 'title', NAMES[id]));
      var st = a ? a.status : 'idle';
      head.appendChild(el('span', 'pill ' + st, STATUS[st] || st));
      card.appendChild(head);
      if (a && a.role === 'orchestrator') card.appendChild(el('div', 'meta', 'Orquestrador'));
      if (a && a.startedAt && st === 'running') card.appendChild(el('div', 'meta', 'desde ' + when(a.startedAt)));
      ag.appendChild(card);
    });
    // Workers
    var wk = $('workers'); clear(wk);
    if (!s.workers.length) wk.appendChild(el('div', 'empty', s.lead ? 'Nenhum worker disparado ainda.' : 'Orquestrador parado.'));
    s.workers.slice().reverse().forEach(function (w) {
      var card = el('div', 'card');
      var head = el('div', 'head');
      head.appendChild(el('div', 'title', (w.provider === 'claude' ? 'Claude · ' : 'Codex · ') + w.name));
      head.appendChild(el('span', 'pill ' + w.status, STATUS[w.status] || w.status));
      card.appendChild(head);
      card.appendChild(el('div', 'meta', [w.tier, w.model, w.effort ? 'esforço ' + (EFFORT[w.effort] || w.effort) : null, when(w.startedAt)].filter(Boolean).join(' · ')));
      card.appendChild(el('div', 'out', w.task));
      if (w.activity && w.status === 'running') card.appendChild(el('div', 'meta', '→ ' + w.activity));
      if (w.output && w.status !== 'running') card.appendChild(el('div', 'out', w.output));
      if (w.status === 'running' && w.provider === 'codex') {
        var b = el('button', 'link', 'Parar este worker');
        b.addEventListener('click', function () {
          if (!confirm('Parar este worker do Codex?')) return;
          call('workers:stop', { id: w.id }).then(scheduleRefresh, function (e) { msg(e.message); });
        });
        card.appendChild(b);
      }
      wk.appendChild(card);
    });
    // Tasks
    var tk = $('tasks'); clear(tk);
    var open = s.tasks.filter(function (t) { return ['approved', 'rejected', 'cancelled'].indexOf(t.status) < 0; });
    var done = s.tasks.filter(function (t) { return open.indexOf(t) < 0; }).slice(0, 5);
    if (!open.length && !done.length) tk.appendChild(el('div', 'empty', 'Nenhuma task neste workspace.'));
    open.concat(done).forEach(function (t) {
      var card = el('div', 'card');
      var head = el('div', 'head');
      head.appendChild(el('div', 'title', t.title));
      head.appendChild(el('span', 'pill', TASK[t.status] || t.status));
      card.appendChild(head);
      card.appendChild(el('div', 'meta', 'dev: ' + (SHORT[t.developer] || t.developer) + ' · revisão: ' + (SHORT[t.reviewer] || t.reviewer) + ' · rodada ' + t.rounds + '/' + t.maxRounds + ' · ' + when(t.updatedAt)));
      tk.appendChild(card);
    });
    // Uso
    var us = $('usage'); clear(us);
    ['claude', 'codex', 'antigravity'].forEach(function (id) {
      var u = s.usage[id];
      if (!u) return;
      var card = el('div', 'card');
      card.appendChild(el('div', 'title', SHORT[id] + (u.plan ? ' · ' + u.plan : '')));
      if (u.status !== 'ok' || !u.windows.length) card.appendChild(el('div', 'meta', u.note || 'Sem dados de uso ainda.'));
      u.windows.forEach(function (w) {
        card.appendChild(el('div', 'meta', w.label + ': ' + Math.round(w.usedPercent) + '%' + (w.resetsAt ? ' · reinicia ' + when(w.resetsAt) : '')));
        var bar = el('div', 'bar'); var fill = el('i', w.usedPercent >= 90 ? 'max' : w.usedPercent >= 70 ? 'hi' : '');
        fill.style.width = Math.min(100, Math.max(0, w.usedPercent)) + '%';
        bar.appendChild(fill); card.appendChild(bar);
      });
      us.appendChild(card);
    });
    // Limite e gasto
    var sp = $('spend');
    if (!sp.options.length) SPEND.forEach(function (o) { var opt = el('option', null, o[1]); opt.value = o[0]; sp.appendChild(opt); });
    if (document.activeElement !== sp) sp.value = s.orchestrator.spend;
    $('eco').checked = !!s.orchestrator.eco;
    $('budget-on').checked = !!s.weeklyBudget.enabled;
    if (document.activeElement !== $('budget-pct')) $('budget-pct').value = s.weeklyBudget.percent;
    var bd = $('budget'); clear(bd);
    if (s.budget.enabled) {
      ['claude', 'codex'].forEach(function (id) {
        var p = s.budget.providers[id];
        var line = (id === 'claude' ? 'Claude' : 'Codex') + ': gastou ' + p.spent + ' de ' + s.budget.percent + ' pontos';
        if (p.stop) line += p.stop === 'reached' ? ' · LIMITE ATINGIDO' : ' · parado perto do limite';
        bd.appendChild(el('div', p.stop ? 'error' : 'meta', line));
      });
      if (s.budget.startedAt) bd.appendChild(el('div', 'meta', 'contando desde ' + when(s.budget.startedAt)));
    } else bd.appendChild(el('div', 'meta', 'Limite desligado.'));
    $('budget-restart').disabled = !s.budget.enabled;
  }

  function setOrchestrator(patch) {
    var next = Object.assign({}, state.orchestrator, patch);
    state.orchestrator = next; // mudanças seguidas não se sobrescrevem enquanto o estado recarrega
    call('settings:set', { key: 'orchestrator', value: next }).then(function () { msg(''); load(); }, function (e) { msg(e.message); load(); });
  }
  function setBudget(patch) {
    var next = Object.assign({}, state.weeklyBudget, patch);
    state.weeklyBudget = next;
    call('settings:set', { key: 'weeklyBudget', value: next }).then(function () { msg(''); load(); }, function (e) { msg(e.message); load(); });
  }
  $('spend').addEventListener('change', function () { setOrchestrator({ spend: $('spend').value }); });
  $('eco').addEventListener('change', function () { setOrchestrator({ eco: $('eco').checked }); });
  $('budget-on').addEventListener('change', function () { setBudget({ enabled: $('budget-on').checked }); });
  $('budget-pct').addEventListener('change', function () {
    var n = Math.round(Number($('budget-pct').value));
    if (!(n >= 1 && n <= 100)) { msg('Use de 1 a 100 pontos.'); load(); return; }
    setBudget({ percent: n });
  });
  $('budget-restart').addEventListener('click', function () {
    if (!confirm('Recomeçar a contagem a partir do uso atual?')) return;
    call('budget:restart').then(function () { load(); }, function (e) { msg(e.message); });
  });
  $('stop-all').addEventListener('click', function () {
    if (!confirm('Parar TUDO na máquina? Agentes, orquestrador e workers serão encerrados.')) return;
    $('stop-all').disabled = true;
    call('agents:stop-all').then(function () { msg('Tudo parado.'); load(); }, function (e) { msg(e.message); }).then(function () { $('stop-all').disabled = false; });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  setInterval(function () { if (!document.hidden && state) load(); }, 30000);
  load();
})();

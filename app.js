/* AI 비서실 대시보드
   - 세션 토큰은 sessionStorage 에만 둔다.
   - 401 이면 로그아웃 화면으로 돌아간다.
   - 지시 탭 25초, 채팅방 탭 28초 폴링.
*/
(() => {
  'use strict';

  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(cfg.relayUrl || '').trim().replace(/\/+$/, '');
  const CLIENT_ID = String(cfg.googleClientId || '').trim();
  const CONFIGURED =
    Boolean(RELAY) && Boolean(CLIENT_ID) && !/REPLACE/i.test(RELAY) && !/REPLACE/i.test(CLIENT_ID);

  const KEY = {
    token: 'aiOffice.token',
    user: 'aiOffice.user',
    mode: 'aiOffice.mode',
    turns: 'aiOffice.turns',
    gemini: 'aiOffice.gemini',
  };
  const POLL_MS = { office: 25000, chat: 28000 };
  const TURN_CHOICES = [4, 6, 8];
  const MEETING_FLOW = {
    4: ['뮤즈 기획', '피클 실행 검토', '뮤즈 보완', '피클 마무리'],
    6: ['뮤즈 기획', '피클 실행 검토', '뮤즈 보완', '피클 점검', '뮤즈 카피', '피클 마무리'],
    8: ['뮤즈 기획', '피클 실행 검토', '뮤즈 보완', '피클 점검', '뮤즈 카피', '피클 재점검', '뮤즈 정리', '피클 마무리'],
  };
  /* 제미나이 검수자를 넣으면 뮤즈 → 검수 → 피클 순서로 돌아간다. */
  const MEETING_FLOW_GEMINI = {
    4: ['뮤즈 기획', '검수', '피클 검토', '뮤즈 마무리'],
    6: ['뮤즈 기획', '검수', '피클 검토', '뮤즈 보완', '재검수', '피클 마무리'],
    8: ['뮤즈 기획', '검수', '피클 검토', '뮤즈 보완', '재검수', '피클 점검', '뮤즈 정리', '최종 검수'],
  };

  const $ = (id) => document.getElementById(id);

  const state = {
    token: sessionStorage.getItem(KEY.token) || '',
    user: null,
    tab: 'office',
    mode: sessionStorage.getItem(KEY.mode) === 'meeting' ? 'meeting' : 'single',
    turns: TURN_CHOICES.includes(Number(sessionStorage.getItem(KEY.turns)))
      ? Number(sessionStorage.getItem(KEY.turns))
      : 4,
    // 기본값은 꺼짐 — 켜지 않으면 기존 2인 회의 그대로 돈다.
    gemini: sessionStorage.getItem(KEY.gemini) === '1',
    officeItems: [],
    chatItems: [],
    timer: null,
    sending: false,
    acked: new Set(),
    gsiTries: 0,
  };

  /* ------------------------------------------------------------------ utils */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function stripHeader(message) {
    return String(message || '')
      .replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/i, '')
      .trim();
  }

  function isMeeting(item) {
    return Number(item.max_turns || 1) >= 2;
  }

  function roleOf(source) {
    if (source === 'gemini') return 'gemini';
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function roleName(source) {
    if (source === 'gemini') return '제미나이 (검수)';
    return source === 'pickle' ? '피클AI' : '메타 뮤즈';
  }

  function roleEmoji(source) {
    if (source === 'gemini') return '🔎';
    return source === 'pickle' ? '🥒' : '✨';
  }

  function isSkipNote(item) {
    return item.source === 'gemini' && /건너뜀/.test(String(item.reply || ''));
  }

  function timeLabel(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  /* -------------------------------------------------------------------- api */
  async function api(path, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const response = await fetch(RELAY + path, { ...options, headers });
    if (response.status === 401) {
      logout('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new Error('unauthorized');
    }
    const raw = await response.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      const detail = data && (data.detail || data.message);
      throw new Error(typeof detail === 'string' ? detail : `요청이 실패했어요 (HTTP ${response.status})`);
    }
    return data;
  }

  /* -------------------------------------------------------------- rendering */
  function myBubble(item) {
    const row = el('div', 'row me');
    const wrap = el('div', 'bubble-wrap');
    const line = el('div', 'bubble-name');
    line.append(el('span', null, `나 · ${timeLabel(item.created_at)}`));
    if (isMeeting(item)) line.append(el('span', 'chip', `회의 ${item.turn_index}/${item.max_turns}`));
    wrap.append(line, el('div', 'bubble me', stripHeader(item.message)));
    row.append(wrap);
    return row;
  }

  function aiBubble(item) {
    const role = roleOf(item.source);
    const row = el('div', 'row ai');
    row.append(el('div', `avatar ${role}`, roleEmoji(item.source)));
    const wrap = el('div', 'bubble-wrap');
    const line = el('div', 'bubble-name');
    line.append(el('span', null, `${roleName(item.source)} · ${timeLabel(item.replied_at || item.created_at)}`));
    if (isMeeting(item)) line.append(el('span', 'chip', `회의 ${item.turn_index}/${item.max_turns}`));
    if (role === 'gemini') line.append(el('span', 'chip gemini-chip', '검수'));
    const bubble = el('div', `bubble ${role}${isSkipNote(item) ? ' is-skip' : ''}`, item.reply || '');
    wrap.append(line, bubble);
    row.append(wrap);
    return row;
  }

  function typingBubble(item) {
    const role = roleOf(item.source);
    const row = el('div', 'row ai');
    row.append(el('div', `avatar ${role}`, roleEmoji(item.source)));
    const wrap = el('div', 'bubble-wrap');
    wrap.append(el('div', 'bubble-name', `${roleName(item.source)} · 답변 작성 중`));
    const bubble = el('div', `bubble ${role} typing`);
    bubble.append(el('span', null, '●'), el('span', null, '●'), el('span', null, '●'));
    wrap.append(bubble);
    row.append(wrap);
    return row;
  }

  function relayBadge(item) {
    const pending = item.status === 'pending';
    const text = pending
      ? `🤝 회의 ${item.turn_index}/${item.max_turns} · ${roleName(item.source)}에게 전달 중`
      : `🤝 회의 ${item.turn_index}/${item.max_turns} · ${roleName(item.source)} ${item.source === 'gemini' ? '검수 완료' : '답변 도착'}`;
    return el('div', 'relay-badge', text);
  }

  function emptyNote(text) {
    return el('div', 'empty-note', text);
  }

  function renderThread(container, items, options = {}) {
    const nearBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 90;
    container.textContent = '';
    const visible = [];
    for (const item of items) {
      if (options.onlySingle && isMeeting(item)) continue;
      visible.push(item);
      const turn = Number(item.turn_index || 1);
      if (isMeeting(item) && turn >= 2) {
        container.append(relayBadge(item));
        if (item.reply) container.append(aiBubble(item));
        else container.append(typingBubble(item));
        continue;
      }
      container.append(myBubble(item));
      if (item.reply) container.append(aiBubble(item));
      else container.append(typingBubble(item));
    }
    if (!visible.length) container.append(emptyNote(options.emptyText || '아직 대화가 없어요.'));
    if (nearBottom) container.scrollTop = container.scrollHeight;
    return visible;
  }

  function statusText(items) {
    const pending = items.filter((item) => item.status === 'pending');
    if (pending.length) {
      const names = [...new Set(pending.map((item) => roleName(item.source)))].join(' · ');
      return { text: `⏳ 다음 답변을 기다려요 · ${names}`, waiting: true };
    }
    return { text: '✅ 새 답변을 모두 확인했어요', waiting: false };
  }

  function setStatus(element, text, waiting) {
    element.textContent = text;
    element.classList.toggle('is-waiting', Boolean(waiting));
  }

  function render() {
    if (state.tab === 'office') {
      const visible = renderThread($('officeThread'), state.officeItems.slice(-20), {
        onlySingle: true,
        emptyText: '아직 지시가 없어요. 아래에 첫 지시를 적어 보세요.',
      });
      const status = statusText(visible);
      setStatus($('officeStatus'), status.text, status.waiting);
      ackVisible(visible).catch(() => {});
    } else {
      const visible = renderThread($('chatThread'), state.chatItems, {
        emptyText: '아직 대화가 없어요. 1회 질문이나 자동 회의로 시작해 보세요.',
      });
      const status = statusText(visible);
      setStatus($('chatStatus'), status.text, status.waiting);
      ackVisible(visible).catch(() => {});
    }
  }

  async function ackVisible(items) {
    const ids = items
      .filter((item) => item.status === 'done' && !item.acked && !state.acked.has(item.id))
      .map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => state.acked.add(id));
    try {
      await api('/api/muse-chat/ack', { method: 'POST', body: JSON.stringify({ ids }) });
    } catch (error) {
      ids.forEach((id) => state.acked.delete(id));
    }
  }

  /* ------------------------------------------------------------------ feeds */
  async function fetchFeed() {
    const data = await api('/api/agent-chat/feed?limit=200');
    const items = (data && data.items) || [];
    state.chatItems = items;
    state.officeItems = items;
    render();
  }

  /* ------------------------------------------------------------- polling */
  function restartPolling() {
    if (state.timer) clearInterval(state.timer);
    const tab = state.tab;
    state.timer = setInterval(() => {
      if (state.tab !== tab) return;
      fetchFeed().catch(() => {});
    }, POLL_MS[tab]);
  }

  /* ------------------------------------------------------------------- tabs */
  function switchTab(tab) {
    state.tab = tab === 'chat' ? 'chat' : 'office';
    document.querySelectorAll('.tab').forEach((button) => {
      const active = button.dataset.tab === state.tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('officePane').hidden = state.tab !== 'office';
    $('chatPane').hidden = state.tab !== 'chat';
    render();
    restartPolling();
    fetchFeed().catch(() => {});
  }

  /* -------------------------------------------------------------- mode UI */
  function updateComposeHint() {
    const hint = $('chatHint');
    const input = $('chatInput');
    if (state.mode === 'meeting') {
      const flow = (state.gemini ? MEETING_FLOW_GEMINI : MEETING_FLOW)[state.turns] || MEETING_FLOW[4];
      const prefix = state.gemini ? `${state.turns}턴 회의 · 제미나이 검수 포함` : `${state.turns}턴 회의`;
      hint.textContent = `${prefix} · ${flow.join(' → ')} · 마지막 턴에서 멈춰요`;
      input.placeholder = `${state.turns}턴 회의 주제를 입력하세요`;
    } else {
      const target = $('chatTarget').value;
      hint.textContent =
        target === 'pickle'
          ? '한 번 묻고 피클AI의 답만 받아요 · 28초마다 확인'
          : '한 번 묻고 메타 뮤즈의 답만 받아요 · 28초마다 확인';
      input.placeholder = target === 'pickle' ? '피클AI에게 한 번 물어볼 내용' : '메타 뮤즈에게 한 번 물어볼 내용';
    }
  }

  function applyModeUI() {
    document.querySelectorAll('.seg').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.mode === state.mode);
    });
    $('turnsRow').hidden = state.mode !== 'meeting';
    $('geminiRow').hidden = state.mode !== 'meeting';
    $('geminiToggle').checked = state.gemini;
    document.querySelectorAll('.pill').forEach((button) => {
      button.classList.toggle('is-active', Number(button.dataset.turns) === state.turns);
    });
    $('chatTargetRow').classList.toggle('is-visible', state.mode === 'single');
    updateComposeHint();
  }

  /* ------------------------------------------------------------------ login */
  function setLoginMessage(text, isError = true) {
    const node = $('loginMsg');
    node.textContent = text || '';
    node.style.color = isError ? '#a3411f' : '#3f6b4f';
  }

  function describeAuthError(status, data) {
    const detail = (data && data.detail) || '';
    if (status === 403) return '이 계정은 허용 목록에 없어요. ALLOWED_EMAILS 를 확인해 주세요.';
    if (status === 500 && detail === 'allowed_emails_not_configured')
      return '릴레이에 ALLOWED_EMAILS 가 설정되지 않았어요.';
    if (status === 500 && detail === 'google_client_id_not_configured')
      return '릴레이에 GOOGLE_CLIENT_ID 가 설정되지 않았어요.';
    if (status === 422) return 'Google 토큰이 비어 있어요. 다시 시도해 주세요.';
    if (status === 429) return '요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.';
    return '로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
  }

  async function loginWithCredential(credential) {
    setLoginMessage('확인 중…', false);
    try {
      const response = await fetch(RELAY + '/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id_token: credential }),
      });
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }
      if (!response.ok || !data || !data.token) {
        setLoginMessage(describeAuthError(response.status, data));
        return;
      }
      state.token = data.token;
      state.user = { email: data.email || '', name: data.name || '' };
      sessionStorage.setItem(KEY.token, data.token);
      sessionStorage.setItem(KEY.user, JSON.stringify(state.user));
      setLoginMessage('', false);
      showApp();
      await fetchFeed();
    } catch (error) {
      setLoginMessage('릴레이에 연결하지 못했어요. 주소와 Render 상태를 확인해 주세요.');
    }
  }

  function handleCredential(response) {
    if (!response || !response.credential) {
      setLoginMessage('Google 로그인이 취소됐어요.');
      return;
    }
    loginWithCredential(response.credential);
  }

  function initGoogle() {
    if (!CONFIGURED) return;
    const gis = window.google && window.google.accounts && window.google.accounts.id;
    if (!gis) {
      state.gsiTries += 1;
      if (state.gsiTries < 25) setTimeout(initGoogle, 400);
      else setLoginMessage('Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.');
      return;
    }
    gis.initialize({ client_id: CLIENT_ID, callback: handleCredential, auto_select: false });
    const slot = $('gsiButton');
    slot.textContent = '';
    gis.renderButton(slot, {
      theme: 'filled_black',
      size: 'large',
      shape: 'pill',
      text: 'signin_with',
      logo_alignment: 'left',
      width: 280,
    });
  }

  function showLogin(message) {
    $('appView').hidden = true;
    $('loginView').hidden = false;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    if (message != null) setLoginMessage(message);
    if (CONFIGURED) initGoogle();
  }

  function showApp() {
    $('loginView').hidden = true;
    $('appView').hidden = false;
    const user = state.user || {};
    $('whoami').textContent = user.email || user.name || '';
    applyModeUI();
    restartPolling();
  }

  function logout(message) {
    sessionStorage.removeItem(KEY.token);
    sessionStorage.removeItem(KEY.user);
    state.token = '';
    state.user = null;
    state.officeItems = [];
    state.chatItems = [];
    state.acked.clear();
    try {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    } catch (error) {
      /* 무시 */
    }
    showLogin(message || '');
  }

  /* ----------------------------------------------------------------- events */
  function setSending(busy) {
    document.querySelectorAll('.send-btn').forEach((button) => {
      button.disabled = busy;
    });
  }

  async function sendMessage(payload) {
    if (state.sending) return false;
    state.sending = true;
    setSending(true);
    try {
      await api('/api/muse-chat/send', { method: 'POST', body: JSON.stringify(payload) });
      await fetchFeed();
      return true;
    } catch (error) {
      const status = state.tab === 'office' ? $('officeStatus') : $('chatStatus');
      setStatus(status, `⚠️ ${error.message}`, false);
      return false;
    } finally {
      state.sending = false;
      setSending(false);
    }
  }

  function bindEvents() {
    document.querySelectorAll('.tab').forEach((button) => {
      button.addEventListener('click', () => switchTab(button.dataset.tab));
    });

    document.querySelectorAll('.seg').forEach((button) => {
      button.addEventListener('click', () => {
        state.mode = button.dataset.mode === 'meeting' ? 'meeting' : 'single';
        sessionStorage.setItem(KEY.mode, state.mode);
        applyModeUI();
      });
    });

    document.querySelectorAll('.pill').forEach((button) => {
      button.addEventListener('click', () => {
        const turns = Number(button.dataset.turns);
        if (!TURN_CHOICES.includes(turns)) return;
        state.turns = turns;
        sessionStorage.setItem(KEY.turns, String(turns));
        applyModeUI();
      });
    });

    $('chatTarget').addEventListener('change', updateComposeHint);

    $('geminiToggle').addEventListener('change', (event) => {
      state.gemini = Boolean(event.target.checked);
      sessionStorage.setItem(KEY.gemini, state.gemini ? '1' : '0');
      updateComposeHint();
    });

    $('officeTarget').addEventListener('change', () => {
      const target = $('officeTarget').value;
      $('officeInput').placeholder =
        target === 'pickle' ? '피클AI에게 보낼 지시를 적어 주세요' : '메타 뮤즈에게 보낼 지시를 적어 주세요';
    });

    $('officeForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('officeInput');
      const message = input.value.trim();
      if (!message) {
        input.focus();
        return;
      }
      const ok = await sendMessage({ message, target: $('officeTarget').value, meeting_turns: 1 });
      if (ok) input.value = '';
    });

    $('chatForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('chatInput');
      const message = input.value.trim();
      if (!message) {
        input.focus();
        return;
      }
      const payload = { message, meeting_turns: state.mode === 'meeting' ? state.turns : 1 };
      if (state.mode === 'meeting') {
        payload.target = 'muse';
        payload.include_gemini = Boolean(state.gemini);
      } else payload.target = $('chatTarget').value;
      const ok = await sendMessage(payload);
      if (ok) input.value = '';
    });

    ['officeInput', 'chatInput'].forEach((id) => {
      $(id).addEventListener('keydown', (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          const form = event.target.closest('form');
          if (form) form.requestSubmit();
        }
      });
    });

    $('logoutBtn').addEventListener('click', () => logout('로그아웃했어요.'));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.token) fetchFeed().catch(() => {});
    });
  }

  /* ------------------------------------------------------------------- boot */
  async function boot() {
    if (!CONFIGURED) {
      $('setupBanner').hidden = false;
      $('loginView').hidden = true;
      return;
    }
    bindEvents();
    $('loginView').hidden = false;
    const savedUser = sessionStorage.getItem(KEY.user);
    if (savedUser) {
      try {
        state.user = JSON.parse(savedUser);
      } catch (error) {
        state.user = null;
      }
    }
    if (state.token) {
      try {
        await fetchFeed();
        showApp();
        return;
      } catch (error) {
        /* 401 이면 logout() 이 이미 로그인 화면으로 돌렸다 */
      }
    }
    showLogin();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

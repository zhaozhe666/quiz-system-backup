(() => {
  "use strict";
  const API = "/api";
  const PREF_KEY = "networkQuizSystem.aiAssistant.prefs.v1";
  const POSITION_KEY = "networkQuizSystem.aiAssistant.positions.v1";
  const SIZE_KEY = "networkQuizSystem.aiAssistant.sizes.v1";
  const HIDDEN_SESSIONS_KEY = "networkQuizSystem.aiAssistant.hiddenSessions.v1";
  const MAX_INPUT = 4000;
  const QUICK_PROMPTS = ["给我一点提示", "讲讲考查的知识点", "解释我选错的原因", "举一个类似例子"];
  const state = {
    open: false, prefs: readPrefs(), initialized: false, loading: false, visitor: null,
    sessions: [], sessionId: null, hiddenSessionIds: readHiddenSessionIds(), messagesBySession: new Map(), context: null,
    exam: { status: "notExam", examId: null, confirmed: false },
    examUnresolved: false,
    status: "", statusKind: "info", busy: false, activeOperation: null,
    operations: new Map(), loadVersion: 0, pollTimer: null, bootstrapLoaded: false, activeExamId: null, pendingCreateKey: null,
  };
  let ui = null;
  let contextInterval = null;

  function readPrefs() {
    try { return { enabled: JSON.parse(localStorage.getItem(PREF_KEY) || "{}").enabled !== false }; }
    catch { return { enabled: true }; }
  }
  function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(state.prefs)); } catch { /* local storage may be unavailable */ } }
  function readHiddenSessionIds() {
    try {
      const ids = JSON.parse(localStorage.getItem(HIDDEN_SESSIONS_KEY) || "[]");
      return new Set(Array.isArray(ids) ? ids.filter((value) => typeof value === "string" && value) : []);
    } catch { return new Set(); }
  }
  function saveHiddenSessionIds() {
    try { localStorage.setItem(HIDDEN_SESSIONS_KEY, JSON.stringify([...state.hiddenSessionIds])); }
    catch { /* The current view still updates if local storage is unavailable. */ }
  }
  function visibleSessions() { return state.sessions.filter((session) => !state.hiddenSessionIds.has(session.id)); }
  function hiddenSessions() { return state.sessions.filter((session) => state.hiddenSessionIds.has(session.id)); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    if (crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.random() * 256;
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function cookieValue(name) {
    const entry = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    if (!entry) return "";
    try { return decodeURIComponent(entry.slice(name.length + 1)); } catch { return entry.slice(name.length + 1); }
  }
  function setStatus(message, kind = "info") { state.status = message; state.statusKind = kind; renderStatus(); }
  function makeError(message, status = 0, kind = "") { const error = new Error(message || "Request failed"); error.status = status; error.kind = kind; return error; }
  function safeError(error) {
    if (error && error.name === "AbortError") return "生成已停止。原问题仍保留在会话中。";
    if (error && error.kind === "csrf") return "安全校验暂不可用，请刷新页面后重试。";
    if (error && error.status === 401) return "访客会话已失效，请刷新页面后重试。";
    if (error && error.status === 403) return "当前请求未通过安全或考试状态校验。";
    if (error && error.status === 429) return "请求过于频繁，请稍后再试。";
    if (!navigator.onLine) return "网络已断开。问题仍保留，联网后可安全重试。";
    return "连接助手服务失败。问题已保留，可重试；请稍后再试。";
  }
  async function request(path, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    const headers = new Headers(options.headers || {});
    const init = { method, headers, credentials: "same-origin", cache: "no-store", signal: options.signal };
    if (options.body !== undefined) { headers.set("Content-Type", "application/json"); init.body = JSON.stringify(options.body); }
    if (method !== "GET" && method !== "HEAD") {
      const token = cookieValue("quiz_ai_csrf");
      if (!token) throw makeError("Missing CSRF token", 0, "csrf");
      headers.set("X-CSRF-Token", token);
    }
    return fetch(`${API}${path}`, init);
  }
  async function requestJson(path, options = {}) {
    const response = await request(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw makeError(data && data.error, response.status);
    return data;
  }
  function setOpen(open) {
    state.open = Boolean(open);
    document.body.classList.toggle("qai-panel-open", state.open);
    if (!ui) return;
    ui.panel.hidden = !state.open;
    ui.launcher.setAttribute("aria-expanded", String(state.open));
    ui.launcher.classList.toggle("is-active", state.open);
    ui.settings.hidden = true;
    if (state.open) { fitMovableUi(); ui.panel.focus({ preventScroll: true }); refreshServerState(); startContextWatcher(); }
    else {
      stopContextWatcher();
      const fallback = document.querySelector(".tab.active[data-mode]") || document.querySelector("#mobileMenuBtn");
      const focusTarget = !ui.launcher.hidden && !ui.launcher.disabled ? ui.launcher : fallback;
      focusTarget?.focus({ preventScroll: true });
    }
    render();
  }
  function buildUi() {
    if (state.initialized || !document.body) return;
    state.initialized = true;
    const root = document.createElement("div");
    root.id = "quiz-ai-root";
    root.innerHTML = `
      <div class="qai-float-tools">
        <button class="qai-settings-trigger" type="button" aria-label="AI 助手设置" title="AI 助手设置">⚙</button>
        <div class="qai-settings" hidden><label><input class="qai-enabled" type="checkbox"><span>显示 AI 助手</span></label><p>关闭入口不会删除服务器中的会话。</p></div>
        <button class="qai-launcher" type="button" aria-label="打开 AI 刷题助手" aria-expanded="false"><span aria-hidden="true">✦</span><span class="qai-launcher-label">AI 助手</span></button>
      </div>
      <section class="qai-panel" aria-label="AI 刷题助手" role="dialog" tabindex="-1" hidden>
        <header class="qai-header" title="拖动标题栏移动助手"><div class="qai-heading"><span class="qai-mark" aria-hidden="true">✦</span><div><strong>AI 刷题助手</strong><small class="qai-session-title">未选择会话</small></div></div><div class="qai-header-actions"><button class="qai-new" type="button">新建会话</button><div class="qai-size-controls" role="group" aria-label="AI 助手窗口大小"><button class="qai-size-button qai-size-down" type="button" aria-label="缩小助手面板" title="缩小">−</button><span class="qai-size-label" aria-live="polite">标准</span><button class="qai-size-button qai-size-up" type="button" aria-label="增大助手面板" title="增大">＋</button></div><button class="qai-close" type="button" aria-label="收起助手">×</button></div></header>
        <div class="qai-session-row"><label for="qai-history">历史会话</label><div class="qai-session-controls"><select id="qai-history" class="qai-history"><option value="">尚无会话</option></select><button class="qai-hide-session" type="button" title="仅从当前浏览器隐藏；服务端记录和消息仍会保留">本机隐藏</button></div></div>
        <div class="qai-hidden-row" hidden><label for="qai-hidden-history">已隐藏会话</label><div class="qai-session-controls"><select id="qai-hidden-history" class="qai-history"><option value="">没有已隐藏会话</option></select><button class="qai-restore-session" type="button">恢复</button></div></div>
        <div class="qai-context" aria-live="polite"><div class="qai-context-head"><span class="qai-context-label">当前题目</span><div class="qai-question-nav"><button class="qai-nav-prev" type="button" aria-label="上一题" title="上一题">‹</button><button class="qai-nav-next" type="button" aria-label="下一题" title="下一题">›</button></div></div><strong class="qai-question-title">尚未关联题目</strong></div>
        <div class="qai-exam-lock" role="status" hidden>考试进行中，AI 助手交卷后可用。</div>
        <div class="qai-status" role="status" aria-live="polite" hidden></div>
        <div class="qai-messages" aria-live="polite" aria-label="会话消息"></div>
        <div class="qai-quick" aria-label="快捷提问"></div>
        <form class="qai-compose"><label class="qai-sr-only" for="qai-input">向 AI 提问</label><textarea id="qai-input" maxlength="4000" rows="3" placeholder="输入问题…（最多 4000 字）"></textarea><div class="qai-compose-foot"><span class="qai-counter">0 / 4000</span><div><button class="qai-stop" type="button" hidden>停止生成</button><button class="qai-send" type="submit">发送</button></div></div></form>
        <p class="qai-privacy">会话保存在服务器并绑定当前浏览器。清除站点 Cookie 后，原记录可能无法恢复。</p>
        <button class="qai-resize-handle" type="button" aria-label="拖动调整 AI 助手大小" title="拖动调整大小；双击恢复默认尺寸"><span aria-hidden="true">◢</span></button>
      </section>`;
    document.body.appendChild(root);
    ui = {
      root, tools: root.querySelector(".qai-float-tools"), header: root.querySelector(".qai-header"), launcher: root.querySelector(".qai-launcher"), settingsTrigger: root.querySelector(".qai-settings-trigger"),
      settings: root.querySelector(".qai-settings"), enabled: root.querySelector(".qai-enabled"), panel: root.querySelector(".qai-panel"),
      title: root.querySelector(".qai-session-title"), newButton: root.querySelector(".qai-new"), sizeControls: root.querySelector(".qai-size-controls"), sizeDown: root.querySelector(".qai-size-down"), sizeUp: root.querySelector(".qai-size-up"), sizeLabel: root.querySelector(".qai-size-label"), closeButton: root.querySelector(".qai-close"),
      history: root.querySelector("#qai-history"), hideButton: root.querySelector(".qai-hide-session"), hiddenRow: root.querySelector(".qai-hidden-row"), hiddenHistory: root.querySelector("#qai-hidden-history"), restoreButton: root.querySelector(".qai-restore-session"),
      question: root.querySelector(".qai-question-title"), navPrev: root.querySelector(".qai-nav-prev"), navNext: root.querySelector(".qai-nav-next"), examLock: root.querySelector(".qai-exam-lock"),
      status: root.querySelector(".qai-status"), messages: root.querySelector(".qai-messages"), quick: root.querySelector(".qai-quick"),
      form: root.querySelector(".qai-compose"), input: root.querySelector(".qai-compose textarea"), counter: root.querySelector(".qai-counter"),
      resizeHandle: root.querySelector(".qai-resize-handle"),
      send: root.querySelector(".qai-send"), stop: root.querySelector(".qai-stop"),
    };
    QUICK_PROMPTS.forEach((prompt) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "qai-quick-button"; button.textContent = prompt;
      button.addEventListener("click", () => sendMessage(prompt)); ui.quick.appendChild(button);
    });
    ui.enabled.checked = state.prefs.enabled; ui.launcher.hidden = !state.prefs.enabled;
    ui.settingsTrigger.addEventListener("click", () => { fitMovableUi(); ui.settings.hidden = !ui.settings.hidden; });
    ui.enabled.addEventListener("change", () => { state.prefs.enabled = ui.enabled.checked; savePrefs(); ui.launcher.hidden = !state.prefs.enabled; if (!state.prefs.enabled) setOpen(false); fitMovableUi(); render(); });
    ui.launcher.addEventListener("click", () => setOpen(!state.open));
    ui.closeButton.addEventListener("click", () => setOpen(false));
    ui.newButton.addEventListener("click", createNewSession);
    ui.sizeDown.addEventListener("click", () => shiftPanelSize(-1));
    ui.sizeUp.addEventListener("click", () => shiftPanelSize(1));
    ui.history.addEventListener("change", () => { if (ui.history.value) selectSession(ui.history.value); });
    ui.hideButton.addEventListener("click", () => {
      const result = hideSessionLocally(ui.history.value || state.sessionId);
      if (!result.ok) return;
      setStatus("会话已从当前浏览器历史移除；服务端的会话和消息仍完整保留。", "success");
      render();
      if (result.selectedId && !state.messagesBySession.has(result.selectedId)) {
        loadMessages(result.selectedId).then(() => setStatus("会话已从当前浏览器历史移除；服务端的会话和消息仍完整保留。", "success"));
      }
    });
    ui.hiddenHistory.addEventListener("change", () => { ui.restoreButton.disabled = !ui.hiddenHistory.value; });
    ui.restoreButton.addEventListener("click", () => {
      const sessionId = ui.hiddenHistory.value;
      if (!restoreSessionLocally(sessionId)) return;
      state.sessionId = sessionId;
      setStatus("会话已恢复到当前浏览器历史；服务端数据未发生变化。", "success");
      render();
      if (!state.messagesBySession.has(sessionId)) loadMessages(sessionId);
    });
    ui.navPrev.addEventListener("click", () => document.querySelector("#prevBtn")?.click());
    ui.navNext.addEventListener("click", () => document.querySelector("#nextBtn")?.click());
    ui.form.addEventListener("submit", (event) => { event.preventDefault(); sendMessage(ui.input.value); });
    ui.input.addEventListener("input", render);
    ui.input.addEventListener("keydown", onComposerKeyDown);
    setupMovableUi();
    ui.stop.addEventListener("click", stopGeneration);
    ui.messages.addEventListener("click", (event) => { const button = event.target.closest("[data-qai-retry]"); if (button) retryMessage(button.dataset.qaiRetry); });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape" && state.open) setOpen(false); });
    document.addEventListener("click", (event) => { if (!root.contains(event.target)) ui.settings.hidden = true; });
    render();
  }

  let savedPositions = {};
  let savedSizes = {};
  let activeDrag = null;
  let layoutFrame = null;

  function onComposerKeyDown(event) {
    const desktopKeyboard = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 || !desktopKeyboard) return;
    event.preventDefault();
    ui.form.requestSubmit();
  }

  function movableViewport() {
    const viewport = window.visualViewport;
    return {
      left: viewport?.offsetLeft || 0, top: viewport?.offsetTop || 0,
      width: viewport?.width || document.documentElement.clientWidth,
      height: viewport?.height || window.innerHeight,
    };
  }

  function clampPanelSize(width, height, viewport = movableViewport(), left = viewport.left + 8, top = viewport.top + 8) {
    const minWidth = Math.min(360, Math.max(280, viewport.width - 16));
    const minHeight = Math.min(360, Math.max(260, viewport.height - 16));
    const maxWidth = Math.max(minWidth, viewport.left + viewport.width - left - 8);
    const maxHeight = Math.max(minHeight, viewport.top + viewport.height - top - 8);
    return {
      width: Math.round(Math.max(minWidth, Math.min(maxWidth, Number(width) || 430))),
      height: Math.round(Math.max(minHeight, Math.min(maxHeight, Number(height) || 560))),
    };
  }

  function panelSizePresets(viewport = movableViewport(), landscapeTablet = false) {
    const defaultWidth = landscapeTablet ? 560 : 430;
    const defaultHeight = Math.min(720, viewport.height - 100);
    const maxWidth = Math.min(viewport.width - 16, 760);
    const maxHeight = Math.min(viewport.height - 16, 900);
    return [
      { label: "紧凑", ...clampPanelSize(defaultWidth - 100, defaultHeight - 120, viewport) },
      { label: "标准", ...clampPanelSize(defaultWidth, defaultHeight, viewport) },
      { label: "宽屏", ...clampPanelSize(defaultWidth + 120, defaultHeight + 100, viewport) },
      { label: "最大", ...clampPanelSize(maxWidth, maxHeight, viewport) },
    ];
  }

  function nearestPanelPresetIndex(size, presets) {
    return presets.reduce((best, preset, index) => {
      const distance = Math.hypot((size.width - preset.width) / preset.width, (size.height - preset.height) / preset.height);
      return distance < best.distance ? { index, distance } : best;
    }, { index: 0, distance: Infinity }).index;
  }

  function syncSizeControls(viewport = movableViewport()) {
    const phone = viewport.width <= 640;
    ui.sizeControls.hidden = phone;
    if (phone || ui.panel.hidden) return;
    const landscapeTablet = window.matchMedia("(orientation: landscape) and (pointer: coarse) and (min-height: 480px) and (max-height: 1100px)").matches;
    const presets = panelSizePresets(viewport, landscapeTablet);
    const rect = ui.panel.getBoundingClientRect();
    const index = nearestPanelPresetIndex({ width: rect.width, height: rect.height }, presets);
    ui.sizeLabel.textContent = presets[index].label;
    ui.sizeDown.disabled = index === 0;
    ui.sizeUp.disabled = index === presets.length - 1;
  }

  function shiftPanelSize(direction) {
    const viewport = movableViewport();
    if (viewport.width <= 640) return;
    const landscapeTablet = window.matchMedia("(orientation: landscape) and (pointer: coarse) and (min-height: 480px) and (max-height: 1100px)").matches;
    const presets = panelSizePresets(viewport, landscapeTablet);
    const rect = ui.panel.getBoundingClientRect();
    const index = nearestPanelPresetIndex({ width: rect.width, height: rect.height }, presets);
    const nextIndex = Math.max(0, Math.min(presets.length - 1, index + direction));
    const next = presets[nextIndex];
    const left = Math.max(viewport.left + 8, rect.right - next.width);
    const top = Math.max(viewport.top + 8, rect.bottom - next.height);
    const size = clampPanelSize(next.width, next.height, viewport, left, top);
    Object.assign(ui.panel.style, { left: left + "px", top: top + "px", right: "auto", bottom: "auto", width: size.width + "px", height: size.height + "px" });
    savePanelSize({ ...size, level: nextIndex });
    rememberPosition("panel", ui.panel);
    fitMovableUi();
  }

  function savePanelSize(size) {
    savedSizes.panel = size;
    try { localStorage.setItem(SIZE_KEY, JSON.stringify(savedSizes)); } catch { /* Size persistence is optional. */ }
  }

  function resetPanelSize() {
    delete savedSizes.panel;
    try { localStorage.removeItem(SIZE_KEY); } catch { /* Size persistence is optional. */ }
    ui.panel.style.width = "";
    ui.panel.style.height = "";
    fitMovableUi();
  }

  function placeMovable(element, x, y, viewport = movableViewport()) {
    const rect = element.getBoundingClientRect();
    const reserveBottom = element.classList?.contains("qai-float-tools") && viewport.width <= 640 ? 150 : 8;
    const left = Math.max(viewport.left + 8, Math.min(x, viewport.left + viewport.width - rect.width - 8));
    const top = Math.max(viewport.top + 8, Math.min(y, viewport.top + viewport.height - rect.height - reserveBottom));
    Object.assign(element.style, { left: left + "px", top: top + "px", right: "auto", bottom: "auto" });
  }

  function fitMovableUi() {
    if (!ui) return;
    const viewport = movableViewport();
    ui.root.style.setProperty("--qai-viewport-width", viewport.width + "px");
    ui.root.style.setProperty("--qai-viewport-height", viewport.height + "px");
    ui.root.classList.toggle("qai-compact", viewport.height <= 540);
    for (const [name, element] of [["launcher", ui.tools], ["panel", ui.panel]]) {
      if (element.hidden) continue;
      if (name === "panel" && viewport.width <= 640) {
        ui.resizeHandle.hidden = true;
        Object.assign(element.style, { left: viewport.left + 8 + "px", top: viewport.top + 8 + "px", right: "8px", bottom: "8px", width: "auto", height: "auto" });
        continue;
      }
      if (name === "panel") {
        ui.resizeHandle.hidden = false;
        const size = savedSizes.panel;
        if (size) {
          const clamped = clampPanelSize(size.width, size.height, viewport);
          element.style.width = clamped.width + "px";
          element.style.height = clamped.height + "px";
        } else {
          element.style.width = "";
          element.style.height = "";
        }
      }
      const position = savedPositions[name];
      if (position) {
        const rect = element.getBoundingClientRect();
        const roomX = Math.max(0, viewport.width - rect.width - 16);
        const roomY = Math.max(0, viewport.height - rect.height - 16);
        placeMovable(element, viewport.left + 8 + roomX * position.x, viewport.top + 8 + roomY * position.y, viewport);
      } else {
        Object.assign(element.style, { left: "", top: "", right: "", bottom: "" });
        const rect = element.getBoundingClientRect();
        const mobileLauncher = name === "launcher" && viewport.width <= 640;
        const top = mobileLauncher ? viewport.top + viewport.height - rect.height - 150 : rect.top;
        placeMovable(element, rect.left, top, viewport);
      }
    }
    const tools = ui.tools.getBoundingClientRect();
    ui.settings.style.left = Math.max(viewport.left + 8, Math.min(tools.left, viewport.left + viewport.width - Math.min(255, viewport.width - 16) - 8)) + "px";
    const above = Math.max(0, tools.top - viewport.top - 18);
    const below = Math.max(0, viewport.top + viewport.height - tools.bottom - 18);
    const openAbove = above >= 110 || above >= below;
    ui.settings.style.top = (openAbove ? tools.top - 10 : tools.bottom + 10) + "px";
    ui.settings.style.transform = openAbove ? "translateY(-100%)" : "none";
    ui.settings.style.maxHeight = (openAbove ? above : below) + "px";
    syncSizeControls(viewport);
  }

  function rememberPosition(name, element) {
    const viewport = movableViewport();
    const rect = element.getBoundingClientRect();
    const roomX = Math.max(0, viewport.width - rect.width - 16);
    const roomY = Math.max(0, viewport.height - rect.height - 16);
    savedPositions[name] = {
      x: roomX ? Math.max(0, Math.min(1, (rect.left - viewport.left - 8) / roomX)) : 0.5,
      y: roomY ? Math.max(0, Math.min(1, (rect.top - viewport.top - 8) / roomY)) : 0.5,
    };
    try { localStorage.setItem(POSITION_KEY, JSON.stringify(savedPositions)); } catch { /* Position persistence is optional. */ }
  }

  function bindDrag(handle, element, name) {
    let drag = null;
    let suppressClick = false;
    handle.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || activeDrag) return;
      if (name === "panel" && event.target.closest("button, input, select, textarea, a")) return;
      const rect = element.getBoundingClientRect();
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      suppressClick = false;
      activeDrag = handle;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      element.classList.add("qai-dragging");
      ui.settings.hidden = true;
      placeMovable(element, drag.left + dx, drag.top + dy);
    });
    const finish = (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const moved = drag.moved;
      drag = null;
      activeDrag = null;
      suppressClick = moved;
      element.classList.remove("qai-dragging");
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      if (moved) rememberPosition(name, element);
      fitMovableUi();
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
    handle.addEventListener("click", (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  function bindResize(handle) {
    let resize = null;
    handle.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || activeDrag || movableViewport().width <= 640) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = ui.panel.getBoundingClientRect();
      resize = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height, moved: false };
      activeDrag = handle;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      const dx = event.clientX - resize.x, dy = event.clientY - resize.y;
      if (!resize.moved && Math.hypot(dx, dy) < 3) return;
      resize.moved = true;
      ui.panel.classList.add("qai-resizing");
      const viewport = movableViewport();
      const size = clampPanelSize(resize.width + dx, resize.height + dy, viewport, resize.left, resize.top);
      Object.assign(ui.panel.style, { left: resize.left + "px", top: resize.top + "px", right: "auto", bottom: "auto", width: size.width + "px", height: size.height + "px" });
    });
    const finish = (event) => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      const moved = resize.moved;
      resize = null;
      activeDrag = null;
      ui.panel.classList.remove("qai-resizing");
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      if (moved) {
        const rect = ui.panel.getBoundingClientRect();
        savePanelSize(clampPanelSize(rect.width, rect.height));
        rememberPosition("panel", ui.panel);
        fitMovableUi();
      }
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
    handle.addEventListener("dblclick", (event) => { event.preventDefault(); resetPanelSize(); });
    handle.addEventListener("keydown", (event) => {
      if (event.key === "Home") { event.preventDefault(); resetPanelSize(); return; }
      const step = event.shiftKey ? 48 : 16;
      const deltas = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const delta = deltas[event.key];
      if (!delta) return;
      event.preventDefault();
      const rect = ui.panel.getBoundingClientRect();
      const size = clampPanelSize(rect.width + delta[0], rect.height + delta[1]);
      Object.assign(ui.panel.style, { width: size.width + "px", height: size.height + "px" });
      savePanelSize(size);
      rememberPosition("panel", ui.panel);
      fitMovableUi();
    });
  }

  function setupMovableUi() {
    try {
      const storedSizes = JSON.parse(localStorage.getItem(SIZE_KEY) || "{}");
      if (Number.isFinite(storedSizes?.panel?.width) && Number.isFinite(storedSizes?.panel?.height)) savedSizes.panel = { width: storedSizes.panel.width, height: storedSizes.panel.height };
    } catch { /* Ignore unavailable or invalid saved sizes. */ }
    try {
      const stored = JSON.parse(localStorage.getItem(POSITION_KEY) || "{}");
      for (const name of ["launcher", "panel"]) {
        const position = stored?.[name];
        if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
          savedPositions[name] = { x: Math.max(0, Math.min(1, position.x)), y: Math.max(0, Math.min(1, position.y)) };
        }
      }
    } catch { /* Ignore unavailable or invalid saved positions. */ }
    bindDrag(ui.launcher, ui.tools, "launcher");
    bindDrag(ui.header, ui.panel, "panel");
    bindResize(ui.resizeHandle);
    const scheduleLayout = () => {
      if (layoutFrame !== null) return;
      layoutFrame = window.requestAnimationFrame(() => { layoutFrame = null; fitMovableUi(); });
    };
    window.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("scroll", scheduleLayout);
  }

  function modeFromContext(context) {
    const value = String(context && context.mode || "").toLowerCase();
    if (["examreview", "exam_review", "review"].includes(value)) return "examReview";
    if (value === "exam") return "exam";
    if (value === "practice" || value === "memorize") return value;
    return document.querySelector('.tab.active[data-mode]')?.dataset.mode || "unknown";
  }
  function isExamMode() { const mode = modeFromContext(state.context); return mode === "exam" || mode === "examReview"; }
  function examPermitted() {
    if (!state.bootstrapLoaded) return false;
    const serverConfirmed = state.exam.confirmed === true && state.exam.status === "confirmed" && Boolean(state.exam.examId);
    const matchesActive = !state.activeExamId || String(state.exam.examId || "") === state.activeExamId;
    const resolved = serverConfirmed && matchesActive;
    if ((state.examUnresolved || state.activeExamId) && !resolved) return false;
    if (!isExamMode()) return true;
    const contextExam = state.context && state.context.exam;
    const contextId = contextExam && contextExam.examId;
    return resolved && (!contextId || String(contextId) === String(state.exam.examId));
  }
  function clone(value) { if (value == null) return value; try { return JSON.parse(JSON.stringify(value)); } catch { return null; } }

  function onExamState(event) {
    const detail = event && event.detail || {};
    state.exam.status = String(detail.status || "unknown");
    state.exam.examId = detail.examId == null ? null : String(detail.examId);
    // app.js emits confirmed=true only after the submit API has acknowledged the result.
    state.exam.confirmed = detail.confirmed === true && state.exam.status === "confirmed" && Boolean(state.exam.examId);
    if (["pending", "inProgress", "unknown"].includes(state.exam.status) || detail.active === true) { state.examUnresolved = true; if (state.exam.examId) state.activeExamId = state.exam.examId; }
    if (detail.active === false && ["config", "notExam", "ended"].includes(state.exam.status)) {
      // A server-confirmed inactive state releases a stale fail-closed lock from an earlier exam event.
      state.activeExamId = null; state.examUnresolved = false; state.exam.confirmed = false;
    }
    if (state.exam.confirmed && (!state.activeExamId || state.activeExamId === state.exam.examId)) { state.activeExamId = null; state.examUnresolved = false; }
    // A normal-mode event does not prove that a server-side exam was submitted.
    render();
  }
  function onContextChange(event) {
    const detail = event && event.detail;
    state.context = detail && typeof detail === "object" ? clone(detail) : null;
    const mode = modeFromContext(state.context);
    if (mode !== "exam" && mode !== "examReview") {
      state.exam = { ...state.exam, status: "notExam", examId: null, confirmed: false };
    } else if (state.context && state.context.exam && state.context.exam.status !== "confirmed") {
      state.exam.status = String(state.context.exam.status || "unknown");
      state.exam.examId = state.context.exam.examId == null ? null : String(state.context.exam.examId);
      state.exam.confirmed = false;
    }
    renderQuestionTag(); render();
  }
  function onReady() {
    if (window.quizCurrentQuestion) state.context = clone(window.quizCurrentQuestion);
    renderQuestionTag(); render();
    if (!state.bootstrapLoaded) refreshServerState(true);
  }
  function renderQuestionTag() {
    if (!ui) return;
    const context = state.context || window.quizCurrentQuestion;
    const stem = context && (context.stem || context.title || context.question);
    const prefix = context && [context.bankTitle, context.number ? `第 ${context.number} 题` : ""].filter(Boolean).join(" · ");
    if (!stem) { ui.question.textContent = "尚未关联题目"; return; }
    const summary = String(stem).replace(/\s+/g, " ").trim();
    ui.question.textContent = `${prefix ? `${prefix} · ` : ""}${summary}`;
  }
  function startContextWatcher() {
    if (contextInterval) return;
    let fingerprint = "";
    contextInterval = window.setInterval(() => {
      const activeMode = document.querySelector('.tab.active[data-mode]')?.dataset.mode;
      const contextMode = modeFromContext(state.context);
      if (activeMode === "exam" && contextMode !== "exam" && contextMode !== "examReview") {
        state.exam.status = state.exam.status === "confirmed" ? state.exam.status : "unknown";
        if (state.exam.status !== "confirmed") { state.exam.confirmed = false; state.examUnresolved = true; }
      }
      const current = window.quizCurrentQuestion;
      if (current) {
        const next = JSON.stringify(current);
        if (next !== fingerprint && next !== JSON.stringify(state.context)) {
          fingerprint = next; state.context = clone(current); renderQuestionTag(); render();
        }
      }
    }, 500);
  }
  function stopContextWatcher() { if (contextInterval) window.clearInterval(contextInterval); contextInterval = null; }

  async function refreshServerState(force = false) {
    if ((!state.open && !force) || state.loading || document.body.classList.contains("auth-locked")) return;
    state.bootstrapLoaded = false;
    state.loading = true; setStatus("正在连接并恢复服务器会话…", "info"); render();
    try {
      const bootstrap = await requestJson("/bootstrap");
      state.visitor = bootstrap.visitor || { storageNotice: bootstrap.storageNotice };
      state.activeExamId = bootstrap.activeExamId == null ? null : String(bootstrap.activeExamId);
      state.examUnresolved = Boolean(state.activeExamId);
      if (state.activeExamId) state.exam.confirmed = false;
      state.bootstrapLoaded = true;
      const response = await requestJson("/sessions");
      const records = Array.isArray(response) ? response : (response.sessions || response.items || []);
      state.sessions = records.map(normalizeSession).filter((item) => item.id);
      const activeId = bootstrap.activeSessionId || response.activeSessionId || null;
      const visible = visibleSessions();
      const selected = (activeId && visible.find((item) => item.id === String(activeId))) || visible.find((item) => item.id === state.sessionId) || latestSession(visible);
      state.sessionId = selected ? selected.id : null;
      if (selected) {
        await loadMessages(selected.id);
        if (!activeId) activateSession(selected.id).catch(() => {});
        if (visible.length) setStatus("会话已从服务器恢复。", "success");
      } else if (state.sessions.length) {
        state.sessionId = null;
        setStatus("所有会话均已从本机历史隐藏；可在“已隐藏会话”中恢复，服务端记录仍保留。", "info");
      } else setStatus("尚无会话。发送第一条消息或点击“新建会话”后才会创建。", "info");
    } catch (error) { setStatus(safeError(error), "error"); }
    finally { state.loading = false; render(); }
  }
  function normalizeSession(session) {
    return { id: String(session.id || session.sessionId || ""), title: String(session.title || session.name || "新会话"), updatedAt: session.updatedAt || session.updated_at || session.createdAt || "" };
  }
  function latestSession(sessions) { return [...sessions].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null; }
  function hideSessionLocally(sessionId) {
    const id = String(sessionId || "");
    if (!id || state.busy || state.hiddenSessionIds.has(id) || !state.sessions.some((session) => session.id === id)) return { ok: false, selectedId: state.sessionId };
    state.hiddenSessionIds.add(id);
    saveHiddenSessionIds();
    let selectedId = state.sessionId;
    if (state.sessionId === id) {
      selectedId = latestSession(visibleSessions())?.id || null;
      state.sessionId = selectedId;
      state.loadVersion += 1;
    }
    return { ok: true, hiddenId: id, selectedId };
  }
  function restoreSessionLocally(sessionId) {
    const id = String(sessionId || "");
    if (!id || !state.hiddenSessionIds.has(id) || !state.sessions.some((session) => session.id === id)) return false;
    state.hiddenSessionIds.delete(id);
    saveHiddenSessionIds();
    return true;
  }
  function normalizeMessage(message) {
    return {
      id: String(message.id || message.messageId || message.localId || uuid()),
      role: message.role === "assistant" ? "assistant" : "user",
      content: String(message.content ?? message.body ?? message.text ?? ""),
      snapshot: clone(message.questionSnapshot || message.question_snapshot || message.contextSnapshot || message.context || null),
      status: String(message.status || message.state || "complete"),
      idempotencyKey: String(message.idempotencyKey || message.idempotency_key || ""),
      generationId: String(message.generationId || message.generation_id || ""),
      replyTo: String(message.replyToMessageId || message.reply_to_message_id || ""),
      createdAt: message.createdAt || message.created_at || "",
    };
  }
  async function loadMessages(sessionId) {
    const version = ++state.loadVersion;
    try {
      const data = await requestJson(`/sessions/${encodeURIComponent(sessionId)}/messages`);
      const rows = Array.isArray(data) ? data : (data.messages || data.items || []);
      state.messagesBySession.set(sessionId, rows.map(normalizeMessage));
      if (version === state.loadVersion && state.sessionId === sessionId) { renderMessages(); setStatus("", "info"); }
    } catch (error) { if (version === state.loadVersion && state.sessionId === sessionId) setStatus(safeError(error), "error"); }
  }
  async function activateSession(sessionId) {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/activate`, { method: "POST", body: {} });
  }
  async function selectSession(sessionId) {
    if (!sessionId || sessionId === state.sessionId) return;
    state.sessionId = String(sessionId); render(); setStatus("正在打开历史会话…", "info");
    try { await activateSession(state.sessionId); await loadMessages(state.sessionId); setStatus("已切换到所选会话。", "success"); }
    catch (error) {
      await loadMessages(state.sessionId);
      setStatus(error.status === 404 ? "已打开历史会话；服务端未提供活动会话同步接口。" : safeError(error), error.status === 404 ? "info" : "error");
    }
    render();
  }
  async function createNewSession() {
    if (state.busy || !state.open) return;
    ui.newButton.disabled = true;
    const key = state.pendingCreateKey || uuid(); state.pendingCreateKey = key; setStatus("正在新建空白会话…", "info");
    try {
      const data = await requestJson("/sessions", { method: "POST", headers: { "Idempotency-Key": key }, body: { idempotencyKey: key } });
      const session = normalizeSession(data.session || data);
      if (!session.id) throw makeError("Invalid session response");
      state.sessions = [session, ...state.sessions.filter((item) => item.id !== session.id)];
      state.sessionId = session.id; state.pendingCreateKey = null; state.messagesBySession.set(session.id, []);
      await activateSession(session.id).catch(() => {});
      setStatus("新会话已创建；旧会话仍保存在历史中。", "success");
    } catch (error) { setStatus(safeError(error), "error"); }
    finally { ui.newButton.disabled = false; render(); }
  }

  function activeMessages() {
    const key = state.sessionId || "__draft__";
    if (!state.messagesBySession.has(key)) state.messagesBySession.set(key, []);
    return state.messagesBySession.get(key);
  }
  function render() {
    if (!ui) return;
    ui.launcher.hidden = !state.prefs.enabled;
    ui.enabled.checked = state.prefs.enabled;
    ui.title.textContent = visibleSessions().find((item) => item.id === state.sessionId)?.title || "尚未创建会话";
    renderQuestionTag(); renderHistory(); renderStatus();
    const matchingConfirmation = state.exam.confirmed === true && state.exam.status === "confirmed" && Boolean(state.exam.examId) && (!state.activeExamId || String(state.exam.examId) === state.activeExamId);
    const examLocked = ((Boolean(state.activeExamId) || state.examUnresolved) && !matchingConfirmation) || (isExamMode() && !examPermitted());
    const locked = !state.bootstrapLoaded || examLocked;
    ui.launcher.disabled = examLocked;
    ui.launcher.title = examLocked ? "交卷后可用" : "打开 AI 刷题助手";
    ui.launcher.setAttribute("aria-label", examLocked ? "AI 助手交卷后可用" : "打开 AI 刷题助手");
    ui.launcher.querySelector(".qai-launcher-label").textContent = examLocked ? "交卷后可用" : "AI 助手";
    ui.examLock.hidden = !locked;
    ui.examLock.textContent = examLocked ? "考试进行中，AI 助手交卷后可用。" : "正在确认匿名访客状态，确认后即可提问。";
    ui.input.disabled = locked || state.busy;
    ui.send.disabled = locked || state.busy || !ui.input.value.trim() || ui.input.value.length > MAX_INPUT;
    ui.newButton.disabled = state.busy;
    ui.history.disabled = false;
    ui.hideButton.disabled = state.busy || !state.sessionId || !visibleSessions().some((item) => item.id === state.sessionId);
    ui.restoreButton.disabled = !ui.hiddenHistory.value;
    ui.navPrev.disabled = !document.querySelector("#prevBtn") || document.querySelector("#prevBtn").disabled;
    ui.navNext.disabled = !document.querySelector("#nextBtn") || document.querySelector("#nextBtn").disabled;
    ui.quick.querySelectorAll("button").forEach((button) => { button.disabled = locked || state.busy; });
    ui.stop.hidden = !state.busy;
    ui.send.textContent = state.busy ? "发送中…" : "发送";
    ui.counter.textContent = `${ui.input.value.length} / ${MAX_INPUT}`;
    renderMessages();
  }
  function renderHistory() {
    ui.history.replaceChildren();
    const visible = visibleSessions();
    const placeholder = document.createElement("option"); placeholder.value = "";
    placeholder.textContent = visible.length ? "选择历史会话…" : (state.sessions.length ? "没有可见会话" : "尚无会话"); ui.history.appendChild(placeholder);
    visible.forEach((session) => {
      const option = document.createElement("option"); option.value = session.id; option.textContent = session.title; option.selected = session.id === state.sessionId; ui.history.appendChild(option);
    });
    const hidden = hiddenSessions();
    ui.hiddenRow.hidden = hidden.length === 0;
    ui.hiddenHistory.replaceChildren();
    const hiddenPlaceholder = document.createElement("option"); hiddenPlaceholder.value = ""; hiddenPlaceholder.textContent = hidden.length ? "选择要恢复的会话…" : "没有已隐藏会话"; ui.hiddenHistory.appendChild(hiddenPlaceholder);
    hidden.forEach((session) => {
      const option = document.createElement("option"); option.value = session.id; option.textContent = session.title; ui.hiddenHistory.appendChild(option);
    });
    ui.restoreButton.disabled = !ui.hiddenHistory.value;
  }
  function renderStatus() {
    if (!ui) return;
    ui.status.hidden = !state.status; ui.status.textContent = state.status; ui.status.dataset.kind = state.statusKind;
  }
  function renderMessages() {
    if (!ui) return;
    const messages = state.sessionId ? activeMessages() : []; ui.messages.replaceChildren();
    if (!messages.length) {
      const empty = document.createElement("div"); empty.className = "qai-empty";
      const title = document.createElement("strong"); title.textContent = state.sessionId ? "从一道题开始" : "当前没有选中的会话";
      const note = document.createElement("span"); note.textContent = state.sessionId ? "切换题目不会清除会话；发送时才会记录当时的题目快照。" : "可恢复已隐藏会话，或新建会话。已隐藏的会话和消息仍保存在服务端。";
      empty.append(title, note); ui.messages.appendChild(empty); return;
    }
    messages.forEach((message, index) => {
      const article = document.createElement("article"); article.className = `qai-message qai-${message.role}`;
      const header = document.createElement("div"); header.className = "qai-message-head";
      const label = document.createElement("strong"); label.textContent = message.role === "assistant" ? "AI 助手" : "你"; header.appendChild(label);
      const snapshot = message.snapshot || (message.role === "assistant" ? previousUserSnapshot(messages, index) : null);
      const topic = snapshot && (snapshot.stem || snapshot.question?.stem || snapshot.title);
      if (topic) { const tag = document.createElement("span"); tag.className = "qai-message-topic"; tag.textContent = `题目：${String(topic).replace(/\s+/g, " ").slice(0, 90)}`; header.appendChild(tag); }
      article.appendChild(header);
      const body = document.createElement("div"); body.className = "qai-message-body";
      renderRestrictedMarkdown(body, message.content || (message.status === "generating" ? "正在组织回答…" : "")); article.appendChild(body);
      if (["failed", "error", "cancelled", "stopped"].includes(message.status)) {
        const note = document.createElement("p"); note.className = "qai-message-error";
        note.textContent = ["cancelled", "stopped"].includes(message.status) ? "生成已停止，原问题仍保留。" : "回答失败，原问题已保留。"; article.appendChild(note);
        const pairedUser = message.role === "assistant" ? messages.slice(0, index).reverse().find((item) => item.role === "user") : null;
        const key = message.role === "assistant" ? (pairedUser?.id || message.idempotencyKey || findOperationKey(message)) : (message.idempotencyKey || findOperationKey(message));
        if (key) { const retry = document.createElement("button"); retry.type = "button"; retry.className = "qai-retry"; retry.dataset.qaiRetry = key; retry.textContent = "重试回答"; article.appendChild(retry); }
      }
      ui.messages.appendChild(article);
    });
    ui.messages.scrollTop = ui.messages.scrollHeight;
  }
  function previousUserSnapshot(messages, index) { for (let i = index - 1; i >= 0; i -= 1) if (messages[i].role === "user") return messages[i].snapshot; return null; }
  function findOperationKey(message) {
    for (const [key, operation] of state.operations) if (message.generationId && operation.generationId === message.generationId) return key;
    return "";
  }

  function renderRestrictedMarkdown(container, input) {
    // Restricted Markdown subset only. Raw HTML is always rendered as text, never parsed.
    const lines = String(input || "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      if (/^\s*```/.test(line)) {
        const codeLines = []; i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) codeLines.push(lines[i++]);
        if (i < lines.length) i += 1;
        const pre = document.createElement("pre"), code = document.createElement("code"); code.textContent = codeLines.join("\n"); pre.appendChild(code); container.appendChild(pre); continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,4})\s+(.+)$/);
      if (heading) { const element = document.createElement(`h${heading[1].length}`); appendInline(element, heading[2]); container.appendChild(element); i += 1; continue; }
      if (/^\s{0,3}(---+|\*\*\*+)\s*$/.test(line)) { container.appendChild(document.createElement("hr")); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        const quote = document.createElement("blockquote");
        while (i < lines.length && /^\s*>/.test(lines[i])) { const p = document.createElement("p"); appendInline(p, lines[i].replace(/^\s*>\s?/, "")); quote.appendChild(p); i += 1; }
        container.appendChild(quote); continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        const list = document.createElement("ul");
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { const item = document.createElement("li"); appendInline(item, lines[i].replace(/^\s*[-*+]\s+/, "")); list.appendChild(item); i += 1; }
        container.appendChild(list); continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const list = document.createElement("ol");
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { const item = document.createElement("li"); appendInline(item, lines[i].replace(/^\s*\d+[.)]\s+/, "")); list.appendChild(item); i += 1; }
        container.appendChild(list); continue;
      }
      const paragraph = document.createElement("p"), parts = [line];
      // Always consume this line, including an unfinished streamed Markdown marker.
      i += 1;
      while (i < lines.length && lines[i].trim() && !/^\s*(?:```|#{1,4}\s|>|[-*+]\s+|\d+[.)]\s+)/.test(lines[i])) parts.push(lines[i++]);
      appendInline(paragraph, parts.join(" ")); container.appendChild(paragraph);
    }
  }
  function appendInline(parent, text) {
    const pattern = /\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*/g;
    let cursor = 0, match;
    while ((match = pattern.exec(text))) {
      if (match.index > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, match.index)));
      if (match[1] !== undefined) {
        const href = safeLink(match[2]);
        if (href) { const link = document.createElement("a"); link.href = href; link.target = "_blank"; link.rel = "noopener noreferrer nofollow"; link.textContent = match[1]; parent.appendChild(link); }
        else parent.appendChild(document.createTextNode(match[1]));
      } else if (match[3] !== undefined) { const code = document.createElement("code"); code.textContent = match[3]; parent.appendChild(code); }
      else if (match[4] !== undefined || match[5] !== undefined) { const strong = document.createElement("strong"); strong.textContent = match[4] || match[5]; parent.appendChild(strong); }
      else { const em = document.createElement("em"); em.textContent = match[6]; parent.appendChild(em); }
      cursor = pattern.lastIndex;
    }
    if (cursor < text.length) parent.appendChild(document.createTextNode(text.slice(cursor)));
  }
  function safeLink(value) {
    try { const url = new URL(String(value).trim(), location.origin); return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : ""; }
    catch { return ""; }
  }

  function deepFreeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  }
  function captureSnapshot() {
    const source = clone(window.quizCurrentQuestion || state.context || {}) || {};
    const mode = modeFromContext(source), examMode = mode === "exam" || mode === "examReview";
    const options = Array.isArray(source.options) ? source.options.map((option) => ({ label: String(option.label || ""), text: String(option.text || "") })) : [];
    let answer = source.userAnswer;
    if (answer == null) {
      const selected = Array.from(document.querySelectorAll("#options .option.selected .label")).map((node) => node.textContent.trim()).filter(Boolean);
      answer = selected.length ? selected.sort().join("") : (document.querySelector("#fillAnswer")?.value || "");
    }
    const snapshot = {
      questionId: source.id == null ? null : String(source.id), id: source.id == null ? null : String(source.id),
      bankId: source.bankId == null ? null : String(source.bankId), bankTitle: String(source.bankTitle || ""),
      number: source.number == null ? null : source.number, type: String(source.type || ""),
      stem: String(source.stem || document.querySelector("#questionStem")?.textContent || ""), options,
      userAnswer: String(answer || ""), mode: mode === "unknown" ? "practice" : mode,
    };
    if (examMode && examPermitted() && source.exam) {
      snapshot.exam = { status: "confirmed", examId: String(source.exam.examId || state.exam.examId || ""), submitted: true, review: clone(source.exam.review || null) };
    }
    return deepFreeze(snapshot);
  }

  function sessionMessages(sessionId) {
    const key = sessionId || "__draft__";
    if (!state.messagesBySession.has(key)) state.messagesBySession.set(key, []);
    return state.messagesBySession.get(key);
  }
  function createLocalMessages(operation) {
    const list = sessionMessages(operation.sessionId);
    if (!list.some((message) => message.id === operation.localUserId)) {
      list.push({ id: operation.localUserId, role: "user", content: operation.text, snapshot: operation.snapshot, status: "sending", idempotencyKey: operation.idempotencyKey, generationId: operation.generationId, createdAt: new Date().toISOString() });
    }
    if (!list.some((message) => message.id === operation.localAssistantId)) {
      list.push({ id: operation.localAssistantId, role: "assistant", content: "", snapshot: operation.snapshot, status: "generating", idempotencyKey: operation.idempotencyKey, generationId: operation.generationId, createdAt: new Date().toISOString() });
    }
    renderMessages();
  }
  function moveDraftToSession(sessionId) {
    const draft = state.messagesBySession.get("__draft__");
    if (!draft || !draft.length) return;
    const current = state.messagesBySession.get(sessionId) || [];
    state.messagesBySession.set(sessionId, [...draft, ...current]);
    state.messagesBySession.delete("__draft__");
  }
  function addOrReplaceMessage(sessionId, source) {
    const incoming = normalizeMessage(source || {}), list = sessionMessages(sessionId);
    let index = list.findIndex((item) => item.id === incoming.id);
    if (index < 0 && incoming.idempotencyKey) index = list.findIndex((item) => item.idempotencyKey === incoming.idempotencyKey && item.role === incoming.role);
    if (index < 0 && incoming.generationId) index = list.findIndex((item) => item.generationId === incoming.generationId && item.role === incoming.role);
    if (index >= 0) list[index] = { ...list[index], ...incoming, snapshot: incoming.snapshot || list[index].snapshot };
    else list.push(incoming);
    if (state.sessionId === sessionId || (!sessionId && !state.sessionId)) renderMessages();
    return index >= 0 ? list[index] : incoming;
  }
  function updateLocalAssistant(operation, content, status) {
    const list = sessionMessages(operation.sessionId);
    let message = list.find((item) => item.id === operation.localAssistantId);
    if (!message) {
      message = { id: operation.localAssistantId, role: "assistant", content: "", snapshot: operation.snapshot, status, idempotencyKey: operation.idempotencyKey, generationId: operation.generationId };
      list.push(message);
    }
    message.content = content; message.status = status; message.generationId = operation.generationId;
    if (state.sessionId === operation.sessionId || (!operation.sessionId && !state.sessionId)) renderMessages();
  }
  function finalizeLocal(operation, status) {
    const list = sessionMessages(operation.sessionId);
    const user = list.find((item) => item.id === operation.localUserId);
    const assistant = list.find((item) => item.id === operation.localAssistantId);
    if (user) user.status = "complete";
    if (assistant) { assistant.status = status; assistant.idempotencyKey = operation.idempotencyKey; assistant.generationId = operation.generationId; }
    const serverAssistant = list.find((item) => item.role === "assistant" && item.id !== operation.localAssistantId && (item.generationId === operation.generationId || item.idempotencyKey === operation.idempotencyKey));
    const serverUser = list.find((item) => item.role === "user" && item.id !== operation.localUserId && item.idempotencyKey === operation.idempotencyKey);
    if (serverAssistant && assistant) list.splice(list.indexOf(assistant), 1);
    if (serverUser && user) list.splice(list.indexOf(user), 1);
    renderMessages();
  }
  async function getOrCreateSession(operation) { return operation.sessionId || null; }
  function serverContext(snapshot) {
    const mode = snapshot.mode === "examReview" || snapshot.mode === "exam_review" ? "exam_review" : snapshot.mode;
    return { questionId: snapshot.id || undefined, mode, examId: snapshot.exam?.examId || undefined, userAnswer: snapshot.userAnswer || "" };
  }
  function adoptBundle(data, operation) {
    const sessionId = String(data.sessionId || operation.sessionId || "");
    if (sessionId) {
      operation.sessionId = sessionId;
      if (!state.sessions.some((item) => item.id === sessionId)) state.sessions.unshift({ id: sessionId, title: operation.text.slice(0, 64) || "新会话", updatedAt: new Date().toISOString() });
      if (!state.sessionId) state.sessionId = sessionId;
      const list = sessionMessages(sessionId);
      const user = data.userMessage ? normalizeMessage(data.userMessage) : null;
      const assistant = data.assistantMessage ? normalizeMessage(data.assistantMessage) : null;
      [operation.localUserId, operation.localAssistantId, operation.replaceAssistantId].filter(Boolean).forEach((id) => { const index = list.findIndex((item) => item.id === id); if (index >= 0) list.splice(index, 1); });
      if (user) { user.idempotencyKey = operation.idempotencyKey; user.snapshot = user.snapshot || operation.snapshot; list.push(user); }
      if (assistant) { assistant.idempotencyKey = operation.idempotencyKey; assistant.generationId = assistant.generationId || String(data.generationId || operation.generationId); assistant.snapshot = operation.snapshot; list.push(assistant); operation.generationId = assistant.generationId; }
      render();
    }
    operation.serverSaved = data.saved === true;
    return { sessionId, userMessage: data.userMessage ? normalizeMessage(data.userMessage) : null, assistantMessage: data.assistantMessage ? normalizeMessage(data.assistantMessage) : null };
  }
  async function sendMessage(rawText) {
    if (!state.open || state.busy || document.body.classList.contains("auth-locked")) return;
    if (!state.bootstrapLoaded || Boolean(state.activeExamId) || state.examUnresolved || (isExamMode() && !examPermitted())) { setStatus("访客或考试状态尚未由服务器确认；没有发送任何 AI 请求。", "error"); render(); return; }
    const text = String(rawText || "").trim();
    if (!text) { setStatus("请输入问题后再发送。", "error"); return; }
    if (text.length > MAX_INPUT) { setStatus(`问题不能超过 ${MAX_INPUT} 个字符。`, "error"); return; }
    const operation = {
      text, snapshot: captureSnapshot(), sessionId: state.sessionId, idempotencyKey: uuid(), createKey: "",
      generationId: uuid(), localUserId: `local-user-${uuid()}`, localAssistantId: `local-assistant-${uuid()}`,
      cancelRequested: false, retry: false, controller: null,
    };
    state.operations.set(operation.idempotencyKey, operation);
    return runOperation(operation);
  }
  async function runOperation(operation) {
    if (state.busy) return;
    state.busy = true; state.activeOperation = operation; createLocalMessages(operation);
    setStatus("正在发送…", "info"); render();
    try {
      const sessionId = await getOrCreateSession(operation);
      operation.controller = new AbortController();
      const response = await request("/chat/messages", {
        method: "POST", signal: operation.controller.signal,
        headers: { Accept: "text/event-stream, application/json", "Idempotency-Key": operation.idempotencyKey },
        body: { sessionId, content: operation.text, context: serverContext(operation.snapshot), idempotencyKey: operation.idempotencyKey },
      });
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("text/event-stream")) {
        await consumeEventStream(response, operation);
      } else {
        const result = await response.json().catch(() => ({}));
        if (result.saved || result.sessionId) adoptBundle(result, operation);
        if (!response.ok) throw makeError(result.error?.message || result.error, response.status);
        operation.generationId = String(result.generationId || result.assistantMessage?.generationId || operation.generationId);
        if (response.status === 202 || result.assistantMessage?.status === "pending") await pollGeneration(operation, operation.sessionId || String(result.sessionId || ""));
      }
      finalizeLocal(operation, "complete");
      if (ui.input.value.trim() === operation.text) ui.input.value = "";
      setStatus("回答已保存到服务器。", "success");
    } catch (error) {
      const cancelled = operation.cancelRequested || error.name === "AbortError";
      finalizeLocal(operation, cancelled ? "cancelled" : "failed");
      setStatus(cancelled ? "生成已停止。原问题仍保留。" : safeError(error), cancelled ? "info" : "error");
    } finally {
      state.busy = false; if (state.activeOperation === operation) state.activeOperation = null; operation.controller = null; render();
    }
  }
  async function consumeEventStream(response, operation) {
    if (!response.body || !response.body.getReader) throw makeError("Streaming unavailable");
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "", accumulated = "", completed = false;
    const handleBlock = (block) => {
      let eventName = "message"; const dataLines = [];
      block.split(/\r?\n/).forEach((line) => {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      });
      if (!dataLines.length) return;
      let data; try { data = JSON.parse(dataLines.join("\n")); } catch { data = { text: dataLines.join("\n") }; }
      operation.generationId = String(data.generationId || data.generation_id || operation.generationId);
      if (data.sessionId && String(data.sessionId) !== String(operation.sessionId || "")) {
        operation.sessionId = String(data.sessionId); moveDraftToSession(operation.sessionId);
        if (!state.sessions.some((item) => item.id === operation.sessionId)) state.sessions.unshift({ id: operation.sessionId, title: operation.text.slice(0, 64) || "新会话", updatedAt: new Date().toISOString() });
        if (!state.sessionId) state.sessionId = operation.sessionId;
      }
      if (eventName === "start" || eventName === "meta") return;
      if (eventName === "delta" || eventName === "token" || data.delta != null) {
        accumulated += String(data.delta ?? data.text ?? data.content ?? ""); updateLocalAssistant(operation, accumulated, "generating"); return;
      }
      if (eventName === "message" && (data.role || data.id)) { addOrReplaceMessage(operation.sessionId, data); return; }
      if (eventName === "error" || data.error) { if (data.saved || data.userMessage) adoptBundle(data, operation); throw makeError(data.error || "Generation failed"); }
      if (eventName === "done" || eventName === "complete" || data.done === true) {
        let assistant = data.assistantMessage || data.assistant_message || data.message;
        if (!assistant && data.content != null) assistant = { role: "assistant", content: data.content, generationId: operation.generationId, idempotencyKey: operation.idempotencyKey };
        if (data.userMessage || data.assistantMessage || data.sessionId) adoptBundle(data, operation);
        if (assistant) {
          if (typeof assistant === "string") assistant = { role: "assistant", content: assistant, generationId: operation.generationId };
          const finalStatus = String(assistant.status || "complete");
          if (["failed", "error"].includes(finalStatus)) throw makeError("Generation failed");
          if (["cancelled", "stopped"].includes(finalStatus)) throw makeError("Stopped", 0, "cancelled");
          addOrReplaceMessage(operation.sessionId, assistant); if (assistant.content != null) accumulated = String(assistant.content);
        }
        completed = true; updateLocalAssistant(operation, accumulated, "complete");
      }
    };
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
      let match;
      while ((match = buffer.match(/\r?\n\r?\n/))) {
        const split = buffer.search(/\r?\n\r?\n/), block = buffer.slice(0, split);
        buffer = buffer.slice(split + match[0].length); handleBlock(block);
      }
      if (chunk.done) break;
    }
    if (buffer.trim()) handleBlock(buffer);
    if (!completed && accumulated) updateLocalAssistant(operation, accumulated, "complete");
    if (!completed && !accumulated) throw makeError("Stream ended before completion");
  }
  async function pollGeneration(operation, sessionId) {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      if (operation.cancelRequested) throw makeError("Stopped", 0, "cancelled");
      await new Promise((resolve) => { state.pollTimer = window.setTimeout(resolve, 900); });
      const data = await requestJson(`/generations/${encodeURIComponent(operation.generationId)}`);
      if (data.userMessage) addOrReplaceMessage(data.sessionId || sessionId, normalizeMessage(data.userMessage));
      const assistant = data.assistantMessage ? normalizeMessage(data.assistantMessage) : null;
      if (assistant) addOrReplaceMessage(data.sessionId || sessionId, assistant);
      if (assistant && ["complete", "completed", "done", "succeeded"].includes(assistant.status)) return;
      if (assistant && ["failed", "error"].includes(assistant.status)) throw makeError("Generation failed");
      if (assistant && ["cancelled", "stopped"].includes(assistant.status)) throw makeError("Stopped", 0, "cancelled");
    }
    throw makeError("Generation timed out");
  }
  async function stopGeneration() {
    const operation = state.activeOperation;
    if (!operation) return;
    operation.cancelRequested = true; setStatus("正在请求服务端停止生成…", "info");
    try { if (operation.generationId) await requestJson(`/generations/${encodeURIComponent(operation.generationId)}/cancel`, { method: "POST", body: {} }); }
    catch { /* 原问题仍保留，客户端仍会停止等待 */ }
    if (operation.controller) operation.controller.abort();
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
  }
  async function retryMessage(key) {
    const list = activeMessages(); const user = list.find((item) => item.role === "user" && (item.id === key || item.idempotencyKey === key));
    if (!user || state.busy) return;
    const original = user.idempotencyKey ? state.operations.get(user.idempotencyKey) : null;
    if (original && original.serverSaved !== true) {
      original.cancelRequested = false; original.retry = true; original.controller = null;
      const localAssistant = sessionMessages(original.sessionId).find((item) => item.id === original.localAssistantId);
      if (localAssistant) { localAssistant.status = "generating"; localAssistant.content = ""; }
      setStatus("正在安全重试原问题…", "info");
      return runOperation(original);
    }
    const operation = { text: user.content, snapshot: user.snapshot || captureSnapshot(), sessionId: state.sessionId, idempotencyKey: uuid(), createKey: "", generationId: uuid(), localUserId: user.id, localAssistantId: "local-assistant-" + uuid(), cancelRequested: false, retry: true, controller: null };
    const userIndex = list.indexOf(user);
    const nextUserIndex = list.findIndex((item, index) => index > userIndex && item.role === "user");
    const previousAssistant = list.slice(userIndex + 1, nextUserIndex < 0 ? list.length : nextUserIndex).find((item) => item.role === "assistant") || list.find((item) => item.role === "assistant" && (item.replyTo === user.id || item.idempotencyKey === key));
    operation.replaceAssistantId = previousAssistant?.id || "";
    if (previousAssistant) { previousAssistant.status = "pending"; previousAssistant.content = ""; previousAssistant.idempotencyKey = operation.idempotencyKey; }
    else list.push({ id: operation.localAssistantId, role: "assistant", content: "", snapshot: operation.snapshot, status: "pending", idempotencyKey: operation.idempotencyKey, generationId: operation.generationId });
    state.operations.set(operation.idempotencyKey, operation); state.busy = true; state.activeOperation = operation; setStatus("正在安全重试原问题…", "info"); render();
    try {
      operation.controller = new AbortController();
      const response = await request("/messages/" + encodeURIComponent(user.id) + "/retry", { method: "POST", signal: operation.controller.signal, headers: { "Idempotency-Key": operation.idempotencyKey, Accept: "application/json" }, body: { idempotencyKey: operation.idempotencyKey } });
      const result = await response.json().catch(() => ({}));
      if (result.saved || result.sessionId) adoptBundle(result, operation);
      if (!response.ok) throw makeError(result.error?.message || result.error, response.status);
      operation.generationId = String(result.generationId || result.assistantMessage?.generationId || operation.generationId);
      if (response.status === 202 || result.assistantMessage?.status === "pending") await pollGeneration(operation, operation.sessionId || state.sessionId);
      setStatus("回答已保存到服务器。", "success");
    } catch (error) {
      const cancelled = operation.cancelRequested || error.name === "AbortError";
      const assistant = sessionMessages(operation.sessionId).find((item) => item.role === "assistant" && (item.idempotencyKey === operation.idempotencyKey || item.id === operation.localAssistantId));
      if (assistant) assistant.status = cancelled ? "cancelled" : "failed";
      setStatus(cancelled ? "生成已停止。原问题仍保留。" : safeError(error), cancelled ? "info" : "error");
    } finally { state.busy = false; state.activeOperation = null; operation.controller = null; render(); }
  }


  function init() {
    buildUi();
    window.addEventListener("quiz:ready", onReady);
    window.addEventListener("quiz:context-change", onContextChange);
    window.addEventListener("quiz:exam-state", onExamState);
    if (window.quizCurrentQuestion) onContextChange({ detail: window.quizCurrentQuestion });
    const observer = new MutationObserver(() => {
      if (!ui || !state.open) return;
      const activeMode = document.querySelector('.tab.active[data-mode]')?.dataset.mode;
      if (activeMode === "exam" && !state.exam.confirmed && state.exam.status === "notExam") { state.exam.status = "unknown"; state.examUnresolved = true; }
      render();
    });
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["class"] });
  }
  window.addEventListener("online", () => { if (state.open) refreshServerState(); });
  window.addEventListener("pagehide", stopContextWatcher);
  if (document.body) init();
  else document.addEventListener("DOMContentLoaded", init, { once: true });
  window.QuizAIAssistant = Object.freeze({ open: () => setOpen(true), close: () => setOpen(false), refresh: () => refreshServerState(), getSnapshot: () => clone(state.context) });
})();

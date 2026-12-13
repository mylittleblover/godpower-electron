/* Native full-screen controls render bounded host snapshots; they never calculate results. */
window.HandCards = (() => {
  const root = document.getElementById("handCards");
  let current = null,
    localPhase = null,
    busy = false,
    timer = null,
    signature = "",
    exit = null,
    painted = "";
  const E = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const icons = {
    yes: '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#2A2A2A" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="24" cy="24" r="17" fill="#588157"/><path d="M15 24.5 L21 30.5 L32 18.5" stroke="#FFFFFF" stroke-width="4.5" fill="none"/></svg>',
    no: '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#2A2A2A" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="24" cy="24" r="17" fill="#FAEDCD"/><path d="M17 17 L 31 31" stroke="#E76F51" stroke-width="4.5"/><path d="M31 17 L 17 31" stroke="#E76F51" stroke-width="4.5"/></svg>',
    score: '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#2A2A2A" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="24" cy="24" r="17" fill="#E9C46A"/><path d="M24 15 L 24 33" stroke="#2A2A2A" stroke-width="4.5"/><path d="M15 24 L 33 24" stroke="#2A2A2A" stroke-width="4.5"/></svg>',
    draw: '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#2A2A2A" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="20" width="32" height="22" fill="#E76F51"/><rect x="8" y="14" width="32" height="8" fill="#F4A6A4"/><path d="M24 14 L24 42" stroke="#2A2A2A" stroke-width="3"/><path d="M18 14 C 12 10 16 4 22 8 C 24 10 24 14 24 14 Z" fill="#F4A6A4"/><path d="M30 14 C 36 10 32 4 26 8 C 24 10 24 14 24 14 Z" fill="#F4A6A4"/></svg>',
    use: '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="#2A2A2A" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="14" width="30" height="26" rx="7" fill="#2A9D8F"/><path d="M18 14 C 18 8 30 8 30 14" stroke="#2A2A2A" stroke-width="3" fill="none"/><rect x="16" y="27" width="16" height="9" rx="3" fill="#E9C46A"/><path d="M20 27 L28 27" stroke="#8B5E3C" stroke-width="2.5" fill="none"/><circle cx="24" cy="32" r="1.6" fill="#8B5E3C" stroke="none"/></svg>',
  };
  const icon = (key) => icons[key] || icons.draw;
  function close() {
    clearTimeout(timer);
    timer = null;
    root.inert = true;
    exit?.();
  }
  async function command(action, extra = {}) {
    if (!current || (busy && action !== "handCancel")) return;
    if (action === "handCancel") {
      try {
        await godpowerDesktop.handAction(current.id, action, {
          groupId: current.hand.groupId,
          selectionId: current.hand.selectionId,
          ...extra,
        });
      } catch {}
      return;
    }
    busy = true;
    root.querySelectorAll("button,input").forEach((b) => (b.disabled = true));
    try {
      const reply = await godpowerDesktop.handAction(current.id, action, {
        groupId: current.hand.groupId,
        selectionId: current.hand.selectionId,
        ...extra,
      });
      if (!reply.ok) {
        document.getElementById("handCardStatus").textContent =
          reply.error || "操作未完成";
      }
    } catch (error) {
      document.getElementById("handCardStatus").textContent = error.message;
    } finally {
      busy = false;
      if (current) paint();
    }
  }
  function syncControls() {
    const locked = busy || current?.hand.busy === true;
    for (const b of root.querySelectorAll("button,input")) {
      b.disabled = locked;
      if (b.hasAttribute("data-hand-close")) b.disabled = false;
      else if (b.dataset.handCommand === "draw") b.disabled ||= !current.hand.canDraw;
      else if (b.dataset.handCommand === "use") b.disabled ||= !current.hand.canUse;
      else if (b.hasAttribute("data-hand-delta") || b.dataset.handChoice === "score" || (b.type === "submit" && b.form))
        b.disabled ||= !current.hand.canScore;
    }
    const draw = root.querySelector('[data-hand-command="draw"] span');
    if (draw) draw.textContent = current.hand.canDraw ? "本次正式抽取" : "当前状态不可抽取";
  }
  const compactAssetKey = (str) =>
    typeof str === "string" && str
      ? `${str.length}:${str.slice(0, 24)}:${str.slice(-24)}`
      : "";
  const paintKeyFor = (payload, phase) => {
    const hand = payload.hand;
    return [
      payload.id,
      phase,
      payload.group.name,
      compactAssetKey(hand.avatarDataUrl),
      compactAssetKey(hand.itemIcon),
      hand.itemName,
      hand.mainItemName,
      hand.inventoryCount,
      hand.motionEnabled,
      ...(payload.slots || []),
    ].join("\0");
  };
  function paint(precomputedKey) {
    if (!current) return;
    const hand = current.hand,
      phase = localPhase || hand.phase;
    root.hidden = false;
    root.dataset.phase = phase;
    root.dataset.motion = hand.motionEnabled === false ? "off" : "on";
    document.body.dataset.effectKind = "hand";
    const key =
      precomputedKey !== undefined
        ? precomputedKey
        : paintKeyFor(current, phase);
    if (painted === key) { syncControls(); return; }
    painted = key;
    root.dataset.longName = String(current.group.name.length > 40);
    const previous = document.getElementById("handCardScore")?.value || "";
    let cards = "";
    if (phase === "JUDGE")
      cards = `<button data-hand-command="correct" class="positive pattern-app-green"><i class="hand-card-crest" aria-hidden="true">${icon("yes")}</i><strong>回答正确</strong><span>记录并选择奖励</span></button><button data-hand-command="wrong" class="negative pattern-app-red"><i class="hand-card-crest" aria-hidden="true">${icon("no")}</i><strong>回答错误</strong><span>记录勇敢参与</span></button>`;
    if (phase === "REWARD_CHOICE")
      cards = `<button data-hand-choice="score" class="positive pattern-app-yellow" ${hand.canScore ? "" : "disabled"}><i class="hand-card-crest" aria-hidden="true">${icon("score")}</i><strong>我要加分</strong><span>预设或自由输入</span></button><button data-hand-command="draw" class="pattern-app-teal" ${hand.canDraw ? "" : "disabled"}><i class="hand-card-crest" aria-hidden="true">${icon("draw")}</i><strong>我要抽道具</strong><span>${hand.canDraw ? "本次正式抽取" : "当前状态不可抽取"}</span></button><button data-hand-command="use" class="pattern-app-green" ${hand.canUse ? "" : "disabled"}><i class="hand-card-crest" aria-hidden="true">${icon("use")}</i><strong>我要用道具</strong><span>${E(hand.mainItemName || "暂无可用道具")}</span></button>`;
    if (phase === "SCORE")
      cards = current.slots
        .map(
          (n) =>
            `<button data-hand-delta="${n}" class="${n > 0 ? "positive pattern-app-green" : "negative pattern-app-red"}"><strong>${n > 0 ? "+" : ""}${n}</strong><span>分</span></button>`,
        )
        .join("");
    if (phase === "DRAW")
      cards = `<div class="native-hand-draw"><div class="native-hand-reel">${icon("draw")}</div><strong id="nativeHandDrawName">道具正在揭晓</strong><span>结果已经保存</span></div>`;
    root.innerHTML = `<header>${hand.avatarDataUrl ? `<img class="hand-group-avatar" src="${E(hand.avatarDataUrl)}" alt="小组头像">` : ""}<div><small>课堂举手 · ${phase === "JUDGE" ? "判定回答" : phase === "DRAW" ? "道具揭晓" : "奖励选择"}</small><h1>${E(current.group.name)}</h1></div><button data-hand-close class="hand-close-btn" aria-label="退出举手模式"><span>退出举手</span>${icon("no")}</button></header><div class="native-hand-cards ${phase === "SCORE" ? "six" : phase === "REWARD_CHOICE" ? "three" : ""}">${cards}</div>${phase === "SCORE" ? `<form id="nativeHandScoreForm"><label>自定义分数<input type="number" id="handCardScore" step="1" value="${E(previous)}" required></label><button type="submit" class="positive">确认赋分</button><button type="button" data-hand-choice="back">返回奖励</button></form>` : ""}<p id="handCardStatus" role="status">${phase === "REWARD_CHOICE" ? "本次回答选择一项奖励" : phase === "JUDGE" ? "判定仅记录一次，不自动增加积分" : ""}</p>`;
    syncControls();
  }
  function render(payload, onExit) {
    const hand = payload.hand;
    if (current?.id !== payload.id) {
      clearTimeout(timer);
      localPhase = null;
      busy = false;
      root.inert = false;
    }
    if (current?.hand.phase !== hand.phase) localPhase = null;
    const phase = localPhase || hand.phase;
    const paintKey = paintKeyFor(payload, phase);
    const nextSignature = `${paintKey}\0${hand.phase}\0${Boolean(hand.busy)}\0${Boolean(hand.canScore)}\0${Boolean(hand.canDraw)}\0${Boolean(hand.canUse)}`;
    current = payload;
    exit = onExit;
    if (nextSignature === signature) return;
    signature = nextSignature;
    paint(paintKey);
    const stage = document.getElementById("stage");
    stage.classList.add("active");
    if (hand.motionEnabled === false) {
      stage.style.animation = "none";
      stage.style.opacity = "1";
    }
    if (hand.phase === "DRAW") {
      clearTimeout(timer);
      godpowerDesktop.interactive(payload.id, true);
      timer = setTimeout(
        () => {
          if (current?.id !== payload.id) return;
          const reel = document.querySelector(".native-hand-reel");
          if (reel) {
            reel.classList.add("revealed");
            if (hand.itemIcon)
              reel.innerHTML = `<img src="${E(hand.itemIcon)}" alt="${E(hand.itemName || "抽中道具")}">`;
          }
          const label = document.getElementById("nativeHandDrawName");
          if (label) label.textContent = hand.itemName || "道具已入库";
          timer = setTimeout(close, 1500);
        },
        hand.motionEnabled === false ? 0 : 900,
      );
    }
  }
  root.addEventListener("click", (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-hand-close")) {
      void command("handCancel");
      close();
      return;
    }
    if (busy || current?.hand.busy) return;
    if (b.dataset.handChoice) {
      localPhase = b.dataset.handChoice === "score" ? "SCORE" : null;
      paint();
      return;
    }
    if (b.dataset.handDelta) {
      void command("handScore", { delta: Number(b.dataset.handDelta) });
      return;
    }
    if (b.dataset.handCommand) {
      const kind = b.dataset.handCommand;
      void command(
        kind === "correct" || kind === "wrong"
          ? "handJudge"
          : kind === "draw"
            ? "handDraw"
            : "handUse",
        kind === "correct" || kind === "wrong"
          ? { correct: kind === "correct" }
          : {},
      );
    }
  });
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const delta = Number(document.getElementById("handCardScore")?.value);
    if (!Number.isSafeInteger(delta) || delta === 0) {
      document.getElementById("handCardStatus").textContent =
        "请输入非零安全整数";
      return;
    }
    void command("handScore", { delta });
  });
  function reset() {
    clearTimeout(timer);
    timer = null;
    current = null;
    localPhase = null;
    busy = false;
    signature = "";
    painted = "";
    exit = null;
    root.hidden = true;
    root.inert = false;
    root.innerHTML = "";
    delete document.body.dataset.effectKind;
  }
  window.addEventListener("beforeunload", () => clearTimeout(timer));
  return { render, reset, escapeHtml: E };
})();

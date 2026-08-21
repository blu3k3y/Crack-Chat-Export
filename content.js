// content.js
(function () {
  // 1) 페이지 컨텍스트에 injected.js 삽입 (fetch/XHR 후킹)
  try {
    const s = document.createElement("script");
    s.src = chrome.runtime.getURL("injected.js");
    s.onload = function () {
      this.remove();
    };
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    console.warn("[크랙 내보내기] 스크립트 삽입 실패:", e);
  }

  let capturedMessages = []; // { id, role, text, ts }
  let autoLoadRunning = false;
  let autoLoadCancelled = false;
  let autoLoadStats = { count: 0, iterations: 0 };

  function mergeMessages(existing, incoming) {
    const map = new Map();
    const keyOf = (m) => (m.id != null ? "id:" + m.id : "t:" + m.role + "::" + m.text);
    existing.forEach((m) => map.set(keyOf(m), m));
    incoming.forEach((m) => map.set(keyOf(m), m));
    return Array.from(map.values());
  }

  // 2) 네트워크 응답 JSON에서 "메시지처럼 보이는" 배열을 재귀적으로 탐색
  function tryExtractMessages(payload) {
    const body = payload && payload.body;
    if (!body || typeof body !== "object") return null;

    const TEXT_KEYS = [
      "rawcontent",
      "raw_content",
      "markdown",
      "markdowncontent",
      "originaltext",
      "original_text",
      "content",
      "text",
      "message",
      "utterance",
      "body",
      "value",
    ];
    const ROLE_KEYS = ["role", "sender", "speaker", "type", "author", "isuser", "is_user", "fromuser", "from_user"];
    const IMAGE_KEYS = [
      "image",
      "imageurl",
      "image_url",
      "thumbnail",
      "thumbnailurl",
      "thumbnail_url",
      "photo",
      "picture",
      "src",
    ];

    function lowerMap(obj) {
      const out = {};
      Object.keys(obj).forEach((k) => (out[k.toLowerCase()] = obj[k]));
      return out;
    }

    function looksLikeMessage(obj) {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
      const keys = Object.keys(obj).map((k) => k.toLowerCase());
      const hasText = keys.some((k) => TEXT_KEYS.includes(k));
      const hasRole = keys.some((k) => ROLE_KEYS.includes(k));
      return hasText && hasRole;
    }

    function extractImageUrl(lower) {
      for (const k of IMAGE_KEYS) {
        if (typeof lower[k] === "string" && /^https?:\/\//.test(lower[k])) return lower[k];
      }
      if (Array.isArray(lower.attachments)) {
        for (const att of lower.attachments) {
          if (att && typeof att === "object") {
            const url = att.url || att.imageUrl || att.image_url || att.src;
            if (typeof url === "string" && /^https?:\/\//.test(url)) return url;
          }
        }
      }
      if (Array.isArray(lower.images) && lower.images.length) {
        const first = lower.images[0];
        if (typeof first === "string" && /^https?:\/\//.test(first)) return first;
        if (first && typeof first === "object") {
          const url = first.url || first.src;
          if (typeof url === "string" && /^https?:\/\//.test(url)) return url;
        }
      }
      return null;
    }

    function extractOne(obj) {
      const lower = lowerMap(obj);
      let text = "";
      for (const k of TEXT_KEYS) {
        if (lower[k] != null) {
          text = lower[k];
          break;
        }
      }
      let role = "";
      if (lower.isuser !== undefined) role = lower.isuser ? "user" : "assistant";
      else if (lower.is_user !== undefined) role = lower.is_user ? "user" : "assistant";
      else if (lower.fromuser !== undefined) role = lower.fromuser ? "user" : "assistant";
      else if (lower.from_user !== undefined) role = lower.from_user ? "user" : "assistant";
      else {
        for (const k of ROLE_KEYS) {
          if (lower[k] != null) {
            role = String(lower[k]);
            break;
          }
        }
      }
      role = role.toLowerCase();
      if (["user", "human", "me", "you"].includes(role)) role = "user";
      else if (["assistant", "ai", "bot", "character", "npc", "system"].includes(role)) role = "assistant";

      return {
        id: lower.id ?? lower.messageid ?? lower.message_id ?? null,
        role: role || "unknown",
        text: typeof text === "string" ? text : JSON.stringify(text),
        ts: lower.createdat ?? lower.created_at ?? lower.timestamp ?? lower.time ?? null,
        image: extractImageUrl(lower),
        source: "network",
      };
    }

    const results = [];
    const seen = new Set();
    function walk(node) {
      if (!node || typeof node !== "object") return;
      if (seen.has(node)) return;
      seen.add(node);

      if (Array.isArray(node)) {
        if (node.length && node.every(looksLikeMessage)) {
          node.forEach((n) => results.push(extractOne(n)));
          return; // 배열 자체가 메시지 목록이면 그 안을 더 파고들지 않음
        }
        node.forEach(walk);
      } else {
        Object.values(node).forEach(walk);
      }
    }
    try {
      walk(body);
    } catch (e) {
      /* noop */
    }
    return results.filter((m) => m.text && m.text.trim().length > 0);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__crackExporter !== true || data.type !== "CAPTURED_DATA") return;
    const parsed = tryExtractMessages(data.payload);
    if (parsed && parsed.length) {
      capturedMessages = mergeMessages(capturedMessages, parsed);
    }
  });

  // 3) DOM 스캔 폴백 (옵션 페이지에서 지정한 선택자 사용)
  function scrapeDOM() {
    return new Promise((resolve) => {
      chrome.storage.local.get(["domSelectors"], (res) => {
        const sel = res.domSelectors || {};
        const containerSel =
          sel.container && sel.container.trim()
            ? sel.container.trim()
            : '[class*="message"], [class*="chat-bubble"], [class*="bubble"], [class*="Message"]';

        let nodes = [];
        try {
          nodes = Array.from(document.querySelectorAll(containerSel));
        } catch (e) {
          resolve([]);
          return;
        }

        const out = [];
        nodes.forEach((el, idx) => {
          const text = (el.innerText || "").trim();
          if (!text) return;

          let role = "unknown";
          if (sel.userSelector) {
            try {
              if (el.matches(sel.userSelector) || el.closest(sel.userSelector)) role = "user";
            } catch (e) {}
          }
          if (role === "unknown" && sel.aiSelector) {
            try {
              if (el.matches(sel.aiSelector) || el.closest(sel.aiSelector)) role = "assistant";
            } catch (e) {}
          }
          if (role === "unknown") {
            const hint = (el.className || "").toString().toLowerCase();
            if (/user|me|mine|human/.test(hint)) role = "user";
            else if (/ai|bot|assistant|character|npc/.test(hint)) role = "assistant";
          }
          out.push({ id: "dom-" + idx, role, text, ts: null, image: (el.querySelector("img") || {}).src || null, source: "dom" });
        });
        resolve(out);
      });
    });
  }

  // 5) 채팅 메시지가 담긴 스크롤 컨테이너를 휴리스틱으로 탐색
  function findScrollContainer() {
    const all = Array.from(document.querySelectorAll("*"));
    const candidates = all.filter((el) => {
      const style = getComputedStyle(el);
      const canScroll = /(auto|scroll)/.test(style.overflowY);
      return canScroll && el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 100;
    });
    if (!candidates.length) return document.scrollingElement || document.documentElement;
    // 스크롤 여유(scrollHeight - clientHeight)가 가장 큰 요소를 채팅 목록으로 추정
    candidates.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
    return candidates[0];
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function startAutoLoad() {
    if (autoLoadRunning) return;
    autoLoadRunning = true;
    autoLoadCancelled = false;

    const container = findScrollContainer();
    let lastCount = capturedMessages.length;
    let stableRounds = 0;
    let iterations = 0;
    const MAX_ITERATIONS = 500;
    const STABLE_LIMIT = 6; // 새 메시지가 안 늘어나는 상태가 이만큼 반복되면 종료

    while (iterations < MAX_ITERATIONS && stableRounds < STABLE_LIMIT && !autoLoadCancelled) {
      try {
        container.scrollTop = 0;
        container.dispatchEvent(new Event("scroll", { bubbles: true }));
        window.scrollTo(0, 0);
      } catch (e) {
        /* noop */
      }
      await sleep(900);
      iterations++;
      const newCount = capturedMessages.length;
      if (newCount <= lastCount) stableRounds++;
      else stableRounds = 0;
      lastCount = newCount;
      autoLoadStats = { count: newCount, iterations };
    }

    autoLoadRunning = false;
    autoLoadStats = { count: capturedMessages.length, iterations, done: true, cancelled: autoLoadCancelled };
  }

  // 6) 팝업과의 메시지 통신
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "GET_CAPTURED") {
      sendResponse({ messages: capturedMessages });
      return true;
    }
    if (msg.type === "SCRAPE_DOM") {
      scrapeDOM().then((messages) => sendResponse({ messages }));
      return true;
    }
    if (msg.type === "CLEAR_CAPTURED") {
      capturedMessages = [];
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "START_AUTO_LOAD") {
      startAutoLoad(); // 비동기로 실행, 응답은 바로 보냄
      sendResponse({ started: true });
      return true;
    }
    if (msg.type === "STOP_AUTO_LOAD") {
      autoLoadCancelled = true;
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "AUTO_LOAD_STATUS") {
      sendResponse({ running: autoLoadRunning, ...autoLoadStats, currentCount: capturedMessages.length });
      return true;
    }
  });
})();

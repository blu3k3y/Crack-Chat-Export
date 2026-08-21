const $ = (id) => document.getElementById(id);
let currentMessages = [];
let manualReverse = false; // 사용자가 "순서 뒤집기"를 눌렀는지 여부

function parseTs(ts) {
  if (ts == null) return null;
  if (typeof ts === "number") return ts;
  const d = Date.parse(ts);
  return isNaN(d) ? null : d;
}

// 오래된 메시지가 먼저 오도록 정렬합니다.
// 1) 모든 메시지에 타임스탬프가 있으면 그걸로 오름차순 정렬 (가장 신뢰도 높음)
// 2) 없으면: 네트워크로 캡처된 메시지는 보통 "최근 것부터" 쌓이는 경우가 많아 순서를 뒤집음
//    DOM에서 직접 추출한 메시지는 화면(위→아래) 순서를 그대로 신뢰함
// 3) 사용자가 "순서 뒤집기"를 누르면 위 결과를 다시 뒤집음 (수동 보정)
function orderMessages(messages) {
  let ordered = messages;
  const withTs = messages.filter((m) => parseTs(m.ts) != null);
  if (messages.length > 1 && withTs.length === messages.length) {
    ordered = [...messages].sort((a, b) => parseTs(a.ts) - parseTs(b.ts));
  } else {
    const isNetwork = messages.length && messages.every((m) => m.source === "network");
    ordered = isNetwork ? [...messages].reverse() : [...messages];
  }
  if (manualReverse) ordered = [...ordered].reverse();
  return ordered;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function setStatus(text) {
  $("status").textContent = text;
}

async function refresh() {
  const tab = await getActiveTab();
  if (!tab || !tab.url || !tab.url.includes("crack.wrtn.ai")) {
    setStatus("crack.wrtn.ai 페이지에서만 동작합니다.");
    currentMessages = [];
    $("count").textContent = "0";
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: "GET_CAPTURED" }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus("페이지를 새로고침한 뒤 다시 시도해 주세요.");
      return;
    }
    currentMessages = (res && res.messages) || [];
    $("count").textContent = String(currentMessages.length);
    setStatus(
      currentMessages.length
        ? "네트워크 응답에서 대화 데이터를 캡처했습니다."
        : "아직 캡처된 데이터가 없습니다. 대화를 위아래로 스크롤해 새 메시지를 불러오거나, '화면에서 직접 추출'을 눌러보세요."
    );
  });
}

async function scrapeDom() {
  const tab = await getActiveTab();
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: "SCRAPE_DOM" }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus("페이지와 통신할 수 없습니다. 새로고침 후 다시 시도해 주세요.");
      return;
    }
    const scraped = (res && res.messages) || [];
    if (scraped.length) {
      currentMessages = scraped;
      $("count").textContent = String(currentMessages.length);
      setStatus(
        `화면에서 ${scraped.length}개 메시지를 추출했습니다. (정확도는 '선택자 설정'에 따라 달라질 수 있어요)`
      );
    } else {
      setStatus("화면에서 메시지를 찾지 못했습니다. '선택자 설정'에서 CSS 선택자를 조정해 보세요.");
    }
  });
}

let autoLoadPollTimer = null;

async function startAutoLoad() {
  const tab = await getActiveTab();
  if (!tab || !tab.url || !tab.url.includes("crack.wrtn.ai")) {
    setStatus("crack.wrtn.ai 페이지에서만 동작합니다.");
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: "START_AUTO_LOAD" }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus("페이지와 통신할 수 없습니다. 새로고침 후 다시 시도해 주세요.");
      return;
    }
    $("autoLoad").textContent = "불러오는 중... (누르면 중지)";
    $("autoLoad").classList.add("running");
    setStatus("채팅창을 자동으로 스크롤하며 오래된 메시지를 불러오는 중입니다...");
    if (autoLoadPollTimer) clearInterval(autoLoadPollTimer);
    autoLoadPollTimer = setInterval(pollAutoLoadStatus, 1000);
  });
}

async function stopAutoLoad() {
  const tab = await getActiveTab();
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: "STOP_AUTO_LOAD" }, () => {
    setStatus("자동 불러오기를 중지하는 중...");
  });
}

async function pollAutoLoadStatus() {
  const tab = await getActiveTab();
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: "AUTO_LOAD_STATUS" }, (res) => {
    if (chrome.runtime.lastError || !res) return;
    $("count").textContent = String(res.currentCount ?? 0);
    if (res.running) {
      setStatus(`자동 스크롤 중... 캡처된 메시지 ${res.currentCount}개 (반복 ${res.iterations || 0}회)`);
    } else {
      clearInterval(autoLoadPollTimer);
      autoLoadPollTimer = null;
      $("autoLoad").textContent = "전체 불러오기 (자동 스크롤)";
      $("autoLoad").classList.remove("running");
      setStatus(
        res.cancelled
          ? `중지됨. 캡처된 메시지 ${res.currentCount}개.`
          : `완료! 더 이상 새 메시지가 없어 멈췄습니다. 캡처된 메시지 ${res.currentCount}개.`
      );
      refresh();
    }
  });
}

function handleAutoLoadClick() {
  if ($("autoLoad").classList.contains("running")) stopAutoLoad();
  else startAutoLoad();
}

function roleLabel(role) {
  if (role === "user") return "나";
  if (role === "assistant") return "AI";
  return role || "unknown";
}

function toTXT(messages) {
  return messages
    .map((m) => {
      const lines = [`[${roleLabel(m.role)}] ${m.text}`];
      if (m.image) lines.push(`[이미지: ${m.image}]`);
      return lines.join("\n");
    })
    .join("\n\n");
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

// 크랙 서식을 HTML로 변환:
// - ```코드``` (펜스 코드블록), `코드` (인라인 코드) -> 모노스페이스 코드 박스
// - *텍스트* (행동 지문) -> 연한 회색 이탤릭체
// - __텍스트__ (강조) -> 굵은 글씨
// - 이미지 마크다운 ![alt](url) 또는 이미지 확장자로 끝나는 URL -> <img> 태그
function formatMessageHtml(text) {
  // 1) 코드블록/인라인 코드는 다른 서식(별표, 밑줄 등)의 영향을 받지 않도록 먼저 떼어내 임시 토큰으로 치환
  const codeBlocks = [];
  let working = String(text).replace(/```(\w*)\n?([\s\S]*?)```/g, (match, lang, code) => {
    codeBlocks.push({ lang, code: code.replace(/\n$/, "") });
    return `\u0000CODEBLOCK${codeBlocks.length - 1}\u0000`;
  });

  const inlineCodes = [];
  working = working.replace(/`([^`\n]+)`/g, (match, code) => {
    inlineCodes.push(code);
    return `\u0000INLINECODE${inlineCodes.length - 1}\u0000`;
  });

  let html = escapeHtml(working);

  // 2) 이미지 (마크다운 형식 또는 순수 이미지 URL)
  html = html.replace(
    /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+?\.(?:png|jpe?g|gif|webp)(?:\?[^\s<]*)?)/gi,
    (match, alt, mdUrl, bareUrl) => {
      const url = mdUrl || bareUrl;
      return `<img src="${url}" alt="${alt || ""}" class="chat-img" loading="lazy">`;
    }
  );

  // 3) 행동 지문: *텍스트*
  html = html.replace(/\*([^*\n]+?)\*/g, '<span class="action">$1</span>');

  // 4) 강조: __텍스트__
  html = html.replace(/__([^_]+?)__/g, "<strong>$1</strong>");

  html = html.replace(/\n/g, "<br>");

  // 5) 코드 토큰 복원
  html = html.replace(/\u0000INLINECODE(\d+)\u0000/g, (m, idx) => `<code class="inline-code">${escapeHtml(inlineCodes[idx])}</code>`);
  html = html.replace(/\u0000CODEBLOCK(\d+)\u0000/g, (m, idx) => {
    const { lang, code } = codeBlocks[idx];
    const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
    return `<pre class="code-block"${langAttr}><code>${escapeHtml(code)}</code></pre>`;
  });

  return html;
}

function extractFontFamilyName(fontFaceCss) {
  if (!fontFaceCss) return null;
  const match = fontFaceCss.match(/font-family\s*:\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

function toHTML(messages, colors, fontFaceCss) {
  const userColor = (colors && colors.user) || "#dbeafe";
  const aiColor = (colors && colors.assistant) || "#ffffff";
  const fontName = extractFontFamilyName(fontFaceCss);
  const bodyFontFamily = fontName
    ? `'${fontName}', -apple-system, "Malgun Gothic", sans-serif`
    : `-apple-system, "Malgun Gothic", sans-serif`;
  const fontFaceBlock = fontFaceCss ? `${fontFaceCss}\n` : "";
  const rows = messages
    .map((m) => {
      const extraImage = m.image ? `<img src="${escapeHtml(m.image)}" class="chat-img" loading="lazy">` : "";
      return `
    <div class="msg ${m.role === "user" ? "user" : "assistant"}">
      <div class="role">${escapeHtml(roleLabel(m.role))}</div>
      <div class="text">${formatMessageHtml(m.text)}</div>
      ${extraImage}
    </div>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<title>크랙 대화 내보내기</title>
<style>
${fontFaceBlock}  body { font-family: ${bodyFontFamily}; max-width: 720px; margin: 40px auto; background: #f6f5f4; color: #222; padding: 0 16px; }
  h2 { font-size: 18px; }
  .msg { padding: 12px 16px; border-radius: 12px; margin-bottom: 10px; }
  .msg.user { background: ${userColor}; }
  .msg.assistant { background: ${aiColor}; border: 1px solid #e5e5e5; }
  .role { font-size: 12px; font-weight: bold; color: #888; margin-bottom: 4px; }
  .text { white-space: pre-wrap; line-height: 1.5; }
  .text .action { color: #9a9a9a; font-style: normal; vertical-align: baseline; }
  .text strong { font-weight: 700; color: inherit; }
  .chat-img { max-width: 100%; border-radius: 8px; margin-top: 8px; display: block; }
  .code-block { background: #1e1e1e; color: #e6e6e6; padding: 12px 14px; border-radius: 8px; overflow-x: auto; margin: 8px 0; font-size: 13px; line-height: 1.5; }
  .code-block code { font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; white-space: pre; }
  .inline-code { background: #eee; color: #c7254e; padding: 1px 5px; border-radius: 4px; font-family: Consolas, Menlo, monospace; font-size: 0.9em; }
</style>
</head>
<body>
<h2>크랙 대화 기록</h2>
${rows}
</body>
</html>`;
}

function toJSON(messages) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      source: "crack.wrtn.ai",
      messageCount: messages.length,
      messages,
    },
    null,
    2
  );
}

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  });
}

function exportAs(format) {
  if (!currentMessages.length) {
    setStatus("내보낼 메시지가 없습니다. 먼저 '새로고침' 또는 '화면에서 직접 추출'을 눌러주세요.");
    return;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const ordered = orderMessages(currentMessages);
  if (format === "txt") download(toTXT(ordered), `crack-chat-${stamp}.txt`, "text/plain");
  if (format === "json") download(toJSON(ordered), `crack-chat-${stamp}.json`, "application/json");
  if (format === "html") {
    chrome.storage.local.get(["themeColors", "fontFaceCss"], (res) => {
      download(toHTML(ordered, res.themeColors, res.fontFaceCss), `crack-chat-${stamp}.html`, "text/html");
    });
  }
}

function toggleReverse() {
  manualReverse = !manualReverse;
  $("reverseOrder").textContent = manualReverse ? "순서 뒤집기 (적용됨 ✓)" : "순서 뒤집기";
  setStatus(
    manualReverse
      ? "내보낼 때 순서를 뒤집어서 저장합니다. 결과가 여전히 반대면 다시 눌러 원래대로 되돌리세요."
      : "기본 순서(오래된 메시지 → 최신 메시지)로 저장합니다."
  );
}

$("refresh").addEventListener("click", refresh);
$("scrapeDom").addEventListener("click", scrapeDom);
$("autoLoad").addEventListener("click", handleAutoLoadClick);
$("reverseOrder").addEventListener("click", toggleReverse);
$("exportTxt").addEventListener("click", () => exportAs("txt"));
$("exportHtml").addEventListener("click", () => exportAs("html"));
$("exportJson").addEventListener("click", () => exportAs("json"));
$("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());

// 팝업을 새로 열었을 때, 이미 진행 중인 자동 불러오기가 있으면 UI에 이어서 표시
(async function checkOngoingAutoLoad() {
  const tab = await getActiveTab();
  if (!tab || !tab.url || !tab.url.includes("crack.wrtn.ai")) return;
  chrome.tabs.sendMessage(tab.id, { type: "AUTO_LOAD_STATUS" }, (res) => {
    if (chrome.runtime.lastError || !res) return;
    if (res.running) {
      $("autoLoad").textContent = "불러오는 중... (누르면 중지)";
      $("autoLoad").classList.add("running");
      if (!autoLoadPollTimer) autoLoadPollTimer = setInterval(pollAutoLoadStatus, 1000);
    }
  });
})();

refresh();

// injected.js
// 이 파일은 웹페이지 컨텍스트(content script가 아닌)에서 실행됩니다.
// 크랙 앱이 대화 데이터를 서버에서 불러올 때 사용하는 fetch / XMLHttpRequest 응답을
// 가로채서 content.js로 전달합니다. 이 확장 프로그램은 요청을 막거나 바꾸지 않고,
// 응답을 "읽기만" 합니다.
(function () {
  if (window.__crackExporterInjected) return;
  window.__crackExporterInjected = true;

  function post(payload) {
    try {
      window.postMessage({ __crackExporter: true, type: "CAPTURED_DATA", payload }, "*");
    } catch (e) {
      /* noop */
    }
  }

  // ---- fetch 후킹 ----
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const reqUrl =
          typeof args[0] === "string"
            ? args[0]
            : args[0] && args[0].url
            ? args[0].url
            : "";
        const ct = res.headers.get("content-type") || "";
        if (ct.includes("application/json")) {
          res
            .clone()
            .text()
            .then((text) => {
              let body = null;
              try {
                body = JSON.parse(text);
              } catch (e) {
                return;
              }
              post({ url: reqUrl, body });
            })
            .catch(() => {});
        }
      } catch (e) {
        /* noop */
      }
      return res;
    };
  }

  // ---- XMLHttpRequest 후킹 ----
  const OrigXHR = window.XMLHttpRequest;
  function PatchedXHR() {
    const xhr = new OrigXHR();
    let capturedUrl = "";
    const origOpen = xhr.open;
    xhr.open = function (method, url, ...rest) {
      capturedUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    xhr.addEventListener("load", function () {
      try {
        const ct = xhr.getResponseHeader("content-type") || "";
        if (!ct.includes("application/json")) return;
        let body = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch (e) {
          return;
        }
        post({ url: capturedUrl, body });
      } catch (e) {
        /* noop */
      }
    });
    return xhr;
  }
  PatchedXHR.prototype = OrigXHR.prototype;
  window.XMLHttpRequest = PatchedXHR;
})();

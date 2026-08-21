const $ = (id) => document.getElementById(id);

function load() {
  chrome.storage.local.get(["domSelectors", "themeColors", "fontFaceCss"], (res) => {
    const sel = res.domSelectors || {};
    $("container").value = sel.container || "";
    $("userSelector").value = sel.userSelector || "";
    $("aiSelector").value = sel.aiSelector || "";

    const colors = res.themeColors || {};
    $("userColor").value = colors.user || "#dbeafe";
    $("aiColor").value = colors.assistant || "#ffffff";

    $("fontFaceCss").value = res.fontFaceCss || "";
  });
}

function save() {
  const domSelectors = {
    container: $("container").value.trim(),
    userSelector: $("userSelector").value.trim(),
    aiSelector: $("aiSelector").value.trim(),
  };
  const themeColors = {
    user: $("userColor").value,
    assistant: $("aiColor").value,
  };
  const fontFaceCss = $("fontFaceCss").value.trim();
  chrome.storage.local.set({ domSelectors, themeColors, fontFaceCss }, () => {
    const el = $("saved");
    el.style.display = "inline";
    setTimeout(() => (el.style.display = "none"), 1500);
  });
}

$("save").addEventListener("click", save);
load();

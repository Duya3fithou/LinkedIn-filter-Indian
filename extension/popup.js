// Popup logic — read/write settings to chrome.storage.sync
// DEFAULTS comes from defaults.js (loaded before popup.js).

const DEFAULTS =
  typeof LI_FILTER_DEFAULTS !== "undefined"
    ? LI_FILTER_DEFAULTS
    : {
        enabled: true,
        hideRecommended: true,
        hideByName: true,
        hideByKeyword: true,
        hideByBlockList: true,
        hideSpam: true,
        nameList: [],
        keywordList: [],
        userBlockList: [],
      };

const $ = (id) => document.getElementById(id);
const CHECKBOXES = [
  "enabled",
  "hideRecommended",
  "hideByName",
  "hideByKeyword",
  "hideByBlockList",
  "hideSpam",
];
const TEXTAREAS = ["userBlockList", "nameList", "keywordList"];

function listToText(list) {
  return (list || []).join("\n");
}
function textToList(text) {
  return (text || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function load() {
  chrome.storage.sync.get(DEFAULTS, (s) => {
    CHECKBOXES.forEach((id) => {
      $(id).checked = !!s[id];
    });
    TEXTAREAS.forEach((id) => {
      $(id).value = listToText(s[id]);
    });
  });
  chrome.storage.local.get({ hiddenCount: 0 }, (r) => {
    $("hiddenCount").textContent = r.hiddenCount || 0;
  });
}

function save() {
  const data = {};
  CHECKBOXES.forEach((id) => {
    data[id] = $(id).checked;
  });
  TEXTAREAS.forEach((id) => {
    data[id] = textToList($(id).value);
  });
  chrome.storage.sync.set(data, () => {
    flash("Đã lưu ✓");
  });
}

function reset() {
  chrome.storage.sync.set(DEFAULTS, () => {
    load();
    flash("Đã khôi phục mặc định");
  });
}

let flashTimer;
function flash(msg) {
  const el = $("status");
  el.textContent = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (el.textContent = ""), 1800);
}

// Save immediately when a toggle changes, for instant feedback.
CHECKBOXES.forEach((id) => {
  document.addEventListener("DOMContentLoaded", () => {
    $(id).addEventListener("change", save);
  });
});

document.addEventListener("DOMContentLoaded", () => {
  load();
  $("save").addEventListener("click", save);
  $("reset").addEventListener("click", reset);
});

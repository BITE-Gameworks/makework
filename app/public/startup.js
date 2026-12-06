// Paints the chosen theme's background before the app's code has loaded (theme/store.ts saves it).
(function () {
  try {
    var color = JSON.parse(localStorage.getItem("mw.themes.background") || "null");
    if (typeof color !== "string" || !color) return;
    var root = document.documentElement;
    root.style.setProperty("--mw-light", color);
    root.style.background = "var(--mw-light)";
  } catch (e) {
    // Without a saved color the window keeps its default background.
  }
})();

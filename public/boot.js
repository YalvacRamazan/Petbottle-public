(function () {
  var valid = { light: 1, dark: 1, forest: 1, ocean: 1, sunset: 1 };
  var theme = "light";
  var root = document.documentElement;
  try {
    var saved = localStorage.getItem("theme");
    if (saved && valid[saved]) theme = saved;

    var rawSidebar = localStorage.getItem("petbottle:sidebar-width");
    if (rawSidebar !== null && rawSidebar.trim() !== "") {
      var sw = Number(rawSidebar.trim());
      if (Number.isFinite(sw)) {
        var vw = window.innerWidth || 0;
        var maxSw =
          vw > 0 ? Math.max(180, Math.min(520, Math.floor(vw * 0.55))) : 520;
        var clampedSw = Math.min(maxSw, Math.max(180, Math.round(sw)));
        root.style.setProperty("--sidebar-width", clampedSw + "px");
      }
    }

    var rawTopbar = localStorage.getItem("petbottle:topbar-height");
    if (rawTopbar !== null && rawTopbar.trim() !== "") {
      var th = Number(rawTopbar.trim());
      if (Number.isFinite(th)) {
        var clampedTh = Math.min(96, Math.max(40, Math.round(th)));
        root.style.setProperty("--topbar-height", clampedTh + "px");
      }
    }
  } catch (e) {}
  root.dataset.theme = theme;
  root.classList.add("app-booting");
  window.addEventListener(
    "load",
    function () {
      requestAnimationFrame(function () {
        root.classList.remove("app-booting");
      });
    },
    { once: true }
  );
})();

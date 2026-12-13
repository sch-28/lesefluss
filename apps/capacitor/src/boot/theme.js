// Runs from <head> before first paint, so the saved theme shows without waiting
// for the async DB hydrate in ThemeProvider. E-ink mode overrides the theme with
// light, as theme-context does once settings load.
(() => {
	try {
		// Written in at build time from theme/registry.ts (withBootThemes).
		const boot = __BOOT_THEMES__;
		const cached = localStorage.getItem("app-theme");
		const sys = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
		const eink = localStorage.getItem("app-eink") === "1";
		const followsSystem = localStorage.getItem("app-theme-mode") === "system";
		const sideTheme = localStorage.getItem(sys === "dark" ? "app-theme-dark" : "app-theme-light");
		const t = eink ? "light" : followsSystem ? sideTheme || sys : cached || sys;
		const theme = boot.themes[t] || boot.themes[boot.fallback];
		// Only <html>: <body> does not exist yet while <head> is parsed.
		// theme-context puts the same classes on both once it mounts.
		document.documentElement.classList.add(...theme.classes);
		if (eink) document.documentElement.classList.add("eink");
		// The installed app's title bar shows from launch, long before theme-context runs.
		const themeColor = document.querySelector('meta[name="theme-color"]');
		if (themeColor) themeColor.content = eink ? boot.einkBackground : theme.background;
	} catch (_e) {}
	// Mirrors the OS reduce-motion setting (Android "Remove animations") into
	// a class, so theme/motion.css can switch motion off with e-ink's rule.
	const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
	const applyReduceMotion = () =>
		document.documentElement.classList.toggle("reduce-motion", reduceMotion.matches);
	applyReduceMotion();
	reduceMotion.addEventListener("change", applyReduceMotion);
})();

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
		const mode = localStorage.getItem("app-theme-mode");
		// "HH:MM-HH:MM", dark from the first time to the second; the same rule as theme/schedule.ts.
		const schedule = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(
			localStorage.getItem("app-theme-schedule"),
		);
		let side = sys;
		if (mode === "scheduled" && schedule) {
			const now = new Date();
			const m = now.getHours() * 60 + now.getMinutes();
			const from = +schedule[1] * 60 + +schedule[2];
			const to = +schedule[3] * 60 + +schedule[4];
			side = (from < to ? m >= from && m < to : from > to && (m >= from || m < to))
				? "dark"
				: "light";
		}
		const followsSide = mode === "system" || (mode === "scheduled" && schedule);
		const sideTheme = localStorage.getItem(side === "dark" ? "app-theme-dark" : "app-theme-light");
		const t = eink ? "light" : followsSide ? sideTheme || side : cached || sys;
		const theme = boot.themes[t] || boot.themes[boot.fallback];
		const root = document.documentElement;
		// Only <html>: <body> does not exist yet while <head> is parsed.
		// theme-context puts the same classes on both once it mounts.
		root.classList.add(...theme.classes);
		if (eink) root.classList.add("eink");
		// A custom theme rides on its side's default; its tokens go on inline, as theme-context sets them.
		const shownSide = theme.classes.includes("dark") ? "dark" : "light";
		const custom = eink
			? null
			: JSON.parse(localStorage.getItem("app-theme-custom") || "{}")[shownSide];
		if (custom) {
			for (const name of Object.keys(custom.tokens)) {
				if (name.startsWith("--")) root.style.setProperty(name, custom.tokens[name]);
			}
			root.style.backgroundColor = custom.background;
		}
		// The installed app's title bar shows from launch, long before theme-context runs.
		const themeColor = document.querySelector('meta[name="theme-color"]');
		const background = custom ? custom.background : theme.background;
		if (themeColor) themeColor.content = eink ? boot.einkBackground : background;
	} catch (_e) {}
	// Mirrors the OS reduce-motion setting (Android "Remove animations") into
	// a class, so theme/motion.css can switch motion off with e-ink's rule.
	const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
	const applyReduceMotion = () =>
		document.documentElement.classList.toggle("reduce-motion", reduceMotion.matches);
	applyReduceMotion();
	reduceMotion.addEventListener("change", applyReduceMotion);
})();

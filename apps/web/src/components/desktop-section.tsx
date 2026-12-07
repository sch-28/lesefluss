import { Button } from "@lesefluss/ui/button";

const RELEASES = "https://github.com/sch-28/lesefluss/releases";

/**
 * The release whose GitHub page carries the desktop files, set by hand once its
 * release CI has attached them. Until then the page offers no download link, so
 * none can point at a file that does not exist yet.
 */
export const DESKTOP_RELEASE: string | null = "3.0.0";

type DesktopBuild = {
	id: string;
	title: string;
	/** electron-builder.yml's artifactName for this target, for one version. */
	file: (version: string) => string;
	notes: string[];
};

export const DESKTOP_BUILDS: DesktopBuild[] = [
	{
		id: "appimage",
		title: "Linux · AppImage",
		file: (v) => `Lesefluss-${v}-x86_64.AppImage`,
		notes: [
			"Runs on most distributions and updates itself.",
			"Needs libfuse2: sudo apt install libfuse2t64 on Ubuntu 24.04, libfuse2 on older releases.",
			"Make it executable (chmod +x) before the first start.",
		],
	},
	{
		id: "deb",
		title: "Linux · deb",
		file: (v) => `lesefluss_${v}_amd64.deb`,
		notes: [
			"For Debian, Ubuntu and their relatives: sudo apt install ./lesefluss_<version>_amd64.deb",
			"Does not update itself: the app links to the new release when there is one.",
		],
	},
	{
		id: "windows",
		title: "Windows · installer",
		file: (v) => `Lesefluss-Setup-${v}.exe`,
		notes: [
			"Installs for your user only, no admin rights, and updates itself.",
			"The installer is not signed: SmartScreen says “Windows protected your PC”. Choose More info, then Run anyway.",
		],
	},
];

export function desktopDownloadUrl(build: DesktopBuild, version: string): string {
	return `${RELEASES}/download/v${version}/${build.file(version)}`;
}

/** The desktop app for Linux and Windows, with each build's caveat. */
export function DesktopSection({ release = DESKTOP_RELEASE }: { release?: string | null }) {
	return (
		<section id="desktop" className="border-border border-t py-20">
			<div className="mx-auto max-w-5xl px-6">
				<p className="mb-3 font-semibold text-muted-foreground text-xs uppercase tracking-widest">
					Linux and Windows
				</p>
				<h2 className="mb-5 font-bold text-2xl">Lesefluss for your computer</h2>
				<p className="mb-8 max-w-xl text-muted-foreground leading-relaxed">
					The desktop app is the web app in its own window, with a tray icon, a shortcut to show it
					from anywhere, and your own S3 storage or OPDS catalog without any server setup.
					{release ? ` Version ${release}.` : " It arrives with Lesefluss 3.1."}
				</p>
				<div className="grid gap-6 md:grid-cols-3">
					{DESKTOP_BUILDS.map((build) => (
						<div
							key={build.id}
							data-build={build.id}
							className="flex flex-col rounded-xl border border-border bg-card p-5"
						>
							<h3 className="mb-3 font-semibold">{build.title}</h3>
							<ul className="mb-5 flex list-disc flex-col gap-2 pl-5 text-muted-foreground text-sm">
								{build.notes.map((note) => (
									<li key={note}>{note}</li>
								))}
							</ul>
							<div className="mt-auto">
								{release ? (
									<Button asChild className="px-6 font-semibold">
										<a href={desktopDownloadUrl(build, release)}>Download</a>
									</Button>
								) : (
									<p className="min-h-11 content-center text-muted-foreground text-sm">
										Coming with 3.1
									</p>
								)}
							</div>
						</div>
					))}
				</div>
				<a
					href={RELEASES}
					target="_blank"
					rel="noopener noreferrer"
					className="mt-8 inline-block text-muted-foreground text-sm underline underline-offset-4 hover:text-foreground"
				>
					All releases on GitHub
				</a>
			</div>
		</section>
	);
}

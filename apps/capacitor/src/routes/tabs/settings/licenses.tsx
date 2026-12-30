import { createFileRoute } from "@tanstack/react-router";
import { Scale } from "lucide-react";
import cmapsLicense from "pdfjs-dist/cmaps/LICENSE?raw";
import iccLicense from "pdfjs-dist/iccs/LICENSE?raw";
import pdfjsLicense from "pdfjs-dist/LICENSE?raw";
import foxitLicense from "pdfjs-dist/standard_fonts/LICENSE_FOXIT?raw";
import liberationLicense from "pdfjs-dist/standard_fonts/LICENSE_LIBERATION?raw";
import jbig2License from "pdfjs-dist/wasm/LICENSE_JBIG2?raw";
import openjpegLicense from "pdfjs-dist/wasm/LICENSE_OPENJPEG?raw";
import jbig2BindingLicense from "pdfjs-dist/wasm/LICENSE_PDFJS_JBIG2?raw";
import openjpegBindingLicense from "pdfjs-dist/wasm/LICENSE_PDFJS_OPENJPEG?raw";
import qcmsBindingLicense from "pdfjs-dist/wasm/LICENSE_PDFJS_QCMS?raw";
import qcmsLicense from "pdfjs-dist/wasm/LICENSE_QCMS?raw";
import { useState } from "react";
import ambieLicense from "@/assets/licenses/ambie-LICENSE.txt?raw";
import fontkitBundled from "@/assets/licenses/fontkit-bundled.txt?raw";
import fontkitLicense from "@/assets/licenses/fontkit-LICENSE.txt?raw";
import atkinsonLicense from "@/assets/licenses/fonts/atkinson-hyperlegible-OFL.txt?raw";
import literataLicense from "@/assets/licenses/fonts/literata-OFL.txt?raw";
import notoLicense from "@/assets/licenses/fonts/noto-OFL.txt?raw";
import openDyslexicLicense from "@/assets/licenses/fonts/opendyslexic-OFL.txt?raw";
import apacheLicense from "@/assets/licenses/libarchive/apache-2.0.txt?raw";
import bzip2License from "@/assets/licenses/libarchive/bzip2.txt?raw";
import libarchiveLicense from "@/assets/licenses/libarchive/libarchive.txt?raw";
import libarchiveAndroidNotice from "@/assets/licenses/libarchive/libarchive-android.txt?raw";
import lz4License from "@/assets/licenses/libarchive/lz4.txt?raw";
import mbedtlsNotice from "@/assets/licenses/libarchive/mbedtls.txt?raw";
import xzLicense from "@/assets/licenses/libarchive/xz.txt?raw";
import zlibLicense from "@/assets/licenses/libarchive/zlib.txt?raw";
import zstdLicense from "@/assets/licenses/libarchive/zstd.txt?raw";
import nobleHashesLicense from "@/assets/licenses/noble-hashes-LICENSE.txt?raw";
import pdfLibLicense from "@/assets/licenses/pdf-lib-LICENSE.txt?raw";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { ExpanderRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { PIANO_PIECES, pieceCredit } from "@/services/ambience/pieces";
import { AMBIENCE_SOUNDS } from "@/services/ambience/sounds";

export const Route = createFileRoute("/tabs/settings/licenses")({
	component: Licenses,
});

// Bundled with the app (not fetched), so the notices read offline. Keep in step with THIRD-PARTY.md.
const NOTICES = [
	{ title: "Atkinson Hyperlegible", license: atkinsonLicense },
	{ title: "OpenDyslexic", license: openDyslexicLicense },
	{ title: "Literata", license: literataLicense },
	{ title: "Noto fonts (notes in exported PDFs)", license: notoLicense },
];

const withBinding = (license: string, binding: string) =>
	`${license.trim()}\n\nThe pdf.js build of it:\n\n${binding.trim()}`;

// What pdf.js ships to the app: vite.config.ts, pdfjsAssets, copies these files.
const PDF_NOTICES = [
	{ title: "PDF.js", license: pdfjsLicense },
	{
		title: "OpenJPEG (JPEG 2000 images)",
		license: withBinding(openjpegLicense, openjpegBindingLicense),
	},
	{
		title: "PDFium JBIG2 (scanned images)",
		license: withBinding(jbig2License, jbig2BindingLicense),
	},
	{ title: "qcms (colour profiles)", license: withBinding(qcmsLicense, qcmsBindingLicense) },
	{ title: "Adobe CMaps (Asian text)", license: cmapsLicense },
	{ title: "Foxit standard fonts", license: foxitLicense },
	{ title: "Liberation fonts", license: liberationLicense },
	{ title: "Colour profile CGATS001", license: iccLicense },
];

const withApache = (notice: string) => `${notice.trim()}\n\n${apacheLicense.trim()}`;

const CODE_NOTICES = [
	{ title: "noble-hashes (file fingerprints)", license: nobleHashesLicense },
	{ title: "pdf-lib (export with drawings)", license: pdfLibLicense },
	{
		title: "fontkit (export with drawings)",
		license: `${fontkitLicense.trim()}\n\n${fontkitBundled.trim()}`,
	},
	{
		title: "Brotli decoder (in fontkit)",
		license: withApache("Copyright 2013 Google Inc. All Rights Reserved."),
	},
];

// The Android app's CBR decoder: libarchive-android and what its native library bundles.
const COMIC_NOTICES = [
	{ title: "libarchive-android", license: withApache(libarchiveAndroidNotice) },
	{ title: "libarchive", license: libarchiveLicense },
	{ title: "bzip2", license: bzip2License },
	{ title: "XZ Utils (liblzma)", license: xzLicense },
	{ title: "LZ4", license: lz4License },
	{ title: "Zstandard", license: zstdLicense },
	{ title: "Mbed TLS", license: withApache(mbedtlsNotice) },
	{ title: "zlib", license: zlibLicense },
];

const SOUND_NOTICES = [
	{
		title: "Recordings",
		license: AMBIENCE_SOUNDS.map(
			({ id, source }) =>
				`${id[0].toUpperCase()}${id.slice(1)}: "${source.title}" by ${source.author}, ${source.licence}\n${source.page}`,
		).join("\n\n"),
	},
	...(PIANO_PIECES.length
		? [{ title: "Piano recordings", license: PIANO_PIECES.map(pieceCredit).join("\n\n") }]
		: []),
	{ title: "Ambie (source of most recordings)", license: ambieLicense },
];

function Licenses() {
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Open source licenses" icon={Scale} />
			<PageBody width="text">
				<SettingsSection title="Reader fonts">
					{NOTICES.map(({ title, license }) => (
						<LicenseNotice key={title} title={title} license={license} />
					))}
				</SettingsSection>
				<SettingsSection title="PDF">
					{PDF_NOTICES.map(({ title, license }) => (
						<LicenseNotice key={title} title={title} license={license} />
					))}
				</SettingsSection>
				<SettingsSection title="CBR comics (Android)">
					{COMIC_NOTICES.map(({ title, license }) => (
						<LicenseNotice key={title} title={title} license={license} />
					))}
				</SettingsSection>
				<SettingsSection title="Ambient sounds">
					{SOUND_NOTICES.map(({ title, license }) => (
						<LicenseNotice key={title} title={title} license={license} />
					))}
				</SettingsSection>
				<SettingsSection title="Code">
					{CODE_NOTICES.map(({ title, license }) => (
						<LicenseNotice key={title} title={title} license={license} />
					))}
				</SettingsSection>
			</PageBody>
		</div>
	);
}

function LicenseNotice({ title, license }: { title: string; license: string }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="border-border border-b last:border-b-0">
			<ExpanderRow title={title} open={open} onToggle={() => setOpen((o) => !o)} />
			{open && (
				<pre className="mx-4 mt-0 mb-3 whitespace-pre-wrap break-words font-mono text-muted-foreground text-xs">
					{license}
				</pre>
			)}
		</div>
	);
}

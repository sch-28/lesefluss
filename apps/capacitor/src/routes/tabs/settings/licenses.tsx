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
import atkinsonLicense from "@/assets/licenses/fonts/atkinson-hyperlegible-OFL.txt?raw";
import literataLicense from "@/assets/licenses/fonts/literata-OFL.txt?raw";
import openDyslexicLicense from "@/assets/licenses/fonts/opendyslexic-OFL.txt?raw";
import nobleHashesLicense from "@/assets/licenses/noble-hashes-LICENSE.txt?raw";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { ExpanderRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";

export const Route = createFileRoute("/tabs/settings/licenses")({
	component: Licenses,
});

// Bundled with the app (not fetched), so the notices read offline. Keep in step with THIRD-PARTY.md.
const NOTICES = [
	{ title: "Atkinson Hyperlegible", license: atkinsonLicense },
	{ title: "OpenDyslexic", license: openDyslexicLicense },
	{ title: "Literata", license: literataLicense },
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

const CODE_NOTICES = [{ title: "noble-hashes (file fingerprints)", license: nobleHashesLicense }];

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

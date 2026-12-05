import { useMemo } from "react";
import { encode } from "uqr";

const QR_QUIET_ZONE = 2;

/** One path covering every dark module, drawn as unit squares. */
function qrPath(value: string): { d: string; size: number } {
	const { data, size } = encode(value);
	let d = "";
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			if (data[y]?.[x]) d += `M${x + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h1v1h-1z`;
		}
	}
	return { d, size: size + QR_QUIET_ZONE * 2 };
}

/** Static black on white in every theme, so it scans and reads on e-ink. */
export function QrCode({
	value,
	label,
	testId,
}: {
	value: string;
	label: string;
	testId?: string;
}) {
	const qr = useMemo(() => qrPath(value), [value]);
	return (
		<svg
			className="w-44 rounded bg-white"
			viewBox={`0 0 ${qr.size} ${qr.size}`}
			shapeRendering="crispEdges"
			role="img"
			aria-label={label}
			data-testid={testId}
		>
			{/* ui-rules-allow: hex-colour -- a QR code stays black on white in every theme so it scans */}
			<path d={qr.d} fill="#000000" />
		</svg>
	);
}

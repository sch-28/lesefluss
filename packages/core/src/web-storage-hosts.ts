/**
 * AWS S3's commercial regions. A CSP host source takes a wildcard only as its
 * first label, so `s3.*.amazonaws.com` can't be written: each region is named.
 * A region missing here works in the Android and desktop apps only.
 */
const AWS_S3_REGIONS = [
	"us-east-1",
	"us-east-2",
	"us-west-1",
	"us-west-2",
	"af-south-1",
	"ap-east-1",
	"ap-east-2",
	"ap-south-1",
	"ap-south-2",
	"ap-southeast-1",
	"ap-southeast-2",
	"ap-southeast-3",
	"ap-southeast-4",
	"ap-southeast-5",
	"ap-southeast-6",
	"ap-southeast-7",
	"ap-northeast-1",
	"ap-northeast-2",
	"ap-northeast-3",
	"ca-central-1",
	"ca-west-1",
	"eu-central-1",
	"eu-central-2",
	"eu-west-1",
	"eu-west-2",
	"eu-west-3",
	"eu-south-1",
	"eu-south-2",
	"eu-north-1",
	"il-central-1",
	"me-central-1",
	"me-south-1",
	"mx-central-1",
	"sa-east-1",
] as const;

/** S3's own endpoints only, never another AWS service: path style at the host, virtual-hosted buckets below it. */
const AWS_S3_HOSTS = [
	"s3.amazonaws.com",
	...AWS_S3_REGIONS.flatMap((region) => [
		`s3.${region}.amazonaws.com`,
		`s3.dualstack.${region}.amazonaws.com`,
	]),
];

/**
 * The S3 providers the web app may reach from the browser (LESE-270.7). The
 * web app's CSP lists exactly these in connect-src, and the connection form
 * refuses any other host: a self-hosted S3 or an OPDS server is reached from
 * the Android and desktop apps only. `withHost`: the host itself is an endpoint too, not
 * only its subdomains.
 */
export const WEB_S3_PROVIDERS: readonly {
	name: string;
	hosts: readonly string[];
	withHost: boolean;
}[] = Object.freeze([
	{ name: "Cloudflare R2", hosts: ["r2.cloudflarestorage.com"], withHost: false },
	{ name: "Backblaze B2", hosts: ["backblazeb2.com"], withHost: false },
	{ name: "Wasabi", hosts: ["wasabisys.com"], withHost: false },
	{ name: "AWS S3", hosts: AWS_S3_HOSTS, withHost: true },
]);

/** The connect-src sources for `WEB_S3_PROVIDERS`: https only. */
export const WEB_S3_CONNECT_SRC: readonly string[] = WEB_S3_PROVIDERS.flatMap(
	({ hosts, withHost }) =>
		hosts.flatMap((host) => (withHost ? [`https://${host}`] : []).concat(`https://*.${host}`)),
);

/** The provider whose CSP source matches `host`, or null; a CSP host source matches no trailing dot. */
export function webS3ProviderOf(host: string): string | null {
	const name = host.toLowerCase();
	return (
		WEB_S3_PROVIDERS.find(({ hosts, withHost }) =>
			hosts.some((h) => name.endsWith(`.${h}`) || (withHost && name === h)),
		)?.name ?? null
	);
}

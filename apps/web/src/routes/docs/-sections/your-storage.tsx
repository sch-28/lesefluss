import { HardDrive } from "lucide-react";
import type { DocsSection } from "./shared";

const CORS_RULE = `[
  {
    "AllowedOrigins": ["https://lesefluss.app"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["authorization", "range", "x-amz-content-sha256", "x-amz-date"],
    "ExposeHeaders": ["Content-Length", "Content-Range", "Content-Type", "ETag"],
    "MaxAgeSeconds": 3600
  }
]`;

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				Keep your books and comics in your own S3 bucket or OPDS server (Komga, Kavita and others)
				and read them in Lesefluss. Turn on{" "}
				<strong className="text-foreground">Use your own storage</strong> and add a connection under{" "}
				<strong className="text-foreground">Settings → Your storage</strong>, then add files with{" "}
				<strong className="text-foreground">+ → From your storage</strong>. Turn on{" "}
				<strong className="text-foreground">Watch this folder</strong> over a folder there and its
				new files come into a collection by themselves.
			</p>

			<h4 className="font-semibold text-foreground">What never leaves your device</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>
					The address of your storage, your keys and your password stay on the device that set the
					connection up. Your files go straight from your storage to the device, never through
					Lesefluss.
				</li>
				<li>
					Sync carries only the connection's name and host, and where in it a book lies. On another
					device the book shows as <em>not connected here</em> until you set the same connection up
					there.
				</li>
				<li>
					Lesefluss only reads. Removing a book, a collection or the connection, Stop syncing or
					deleting your account never changes or deletes anything in your storage.
				</li>
				<li>
					Backups keep a watched folder and the connection's name and host, never a key. After a
					restore, open the connection under Your storage and set it up again on that device.
				</li>
			</ul>

			<h4 className="font-semibold text-foreground">Use a read-only key</h4>
			<p className="text-sm">
				Lesefluss needs to list and read files, nothing more. Create a key that may only list the
				bucket and read its objects, limited to the folder you read from if your provider allows it.
			</p>

			<h4 className="font-semibold text-foreground">Reading without a copy</h4>
			<p className="text-sm">
				A comic or PDF from your storage is read in parts as you turn pages, so it needs a
				connection to your storage. <strong className="text-foreground">Keep offline</strong> in the
				book's details downloads it once to this device; turning it off drops that copy again.
			</p>

			<h4 className="font-semibold text-foreground">In the web app</h4>
			<p className="text-sm">
				The browser reaches only these S3 providers: Cloudflare R2, Backblaze B2, Wasabi and AWS S3.
				A self-hosted S3 or an OPDS server works in the Android and desktop apps. Your bucket must
				allow the web app with a CORS rule; the connection form shows it ready to copy:
			</p>
			<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-foreground text-xs">
				{CORS_RULE}
			</pre>
			<p className="text-sm">
				<strong className="text-foreground">Test connection</strong> tells a missing CORS rule apart
				from a wrong address, wrong keys and missing permission. Keys stay in the open tab only,
				unless you turn on{" "}
				<strong className="text-foreground">Remember keys on this browser</strong>;{" "}
				<strong className="text-foreground">Forget keys</strong> removes them again. A tab you close
				and reopen later starts without them. Any page script on the site can read keys the browser
				holds, which is one more reason for a read-only key.
			</p>
		</div>
	);
}

export const yourStorageSection: DocsSection = {
	id: "your-storage",
	title: "Your Storage",
	icon: HardDrive,
	Content,
};

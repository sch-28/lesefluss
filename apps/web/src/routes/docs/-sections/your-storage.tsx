import { HardDrive } from "lucide-react";
import type { DocsSection } from "./shared";

const CORS_RULE = `[
  {
    "AllowedOrigins": ["https://lesefluss.app"],
    "AllowedMethods": ["GET", "HEAD", "PUT", "POST", "DELETE"],
    "AllowedHeaders": ["authorization", "range", "x-amz-content-sha256", "x-amz-date", "content-type", "if-none-match"],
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
					Lesefluss writes to your storage only the books you move or send there, and removes a file
					there only when you tick that in a move. Removing a book, a collection or the connection,
					removing a file from Lesefluss cloud or deleting your account never changes or deletes
					anything in your storage.
				</li>
				<li>
					Backups keep a watched folder and the connection's name and host, never a key. After a
					restore, open the connection under Your storage and set it up again on that device.
				</li>
			</ul>

			<h4 className="font-semibold text-foreground">Choose what the key may do</h4>
			<p className="text-sm">
				To read only, create a key that may list the bucket and read its objects, limited to the
				folder you read from if your provider allows it. To store books there too, the key also
				needs to write objects, and to delete them if Lesefluss should remove an old file when you
				ask. <strong className="text-foreground">Test storing books</strong> on the connection puts
				one small test file in its folder, removes it again and tells you which of these the key
				allows.
			</p>

			<h4 className="font-semibold text-foreground">Where a book's file is stored</h4>
			<p className="text-sm">
				A book's details show where its file is stored: this device, Lesefluss cloud or one of your
				S3 connections. <strong className="text-foreground">Move</strong> puts it in another of
				these places; the file is written and checked there before the book points at it, so a
				failed move leaves it where it was. Under{" "}
				<strong className="text-foreground">Settings → Your storage → New books go to</strong> you
				choose where books you import from this device go.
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
				allow the web app with a CORS rule; the connection form shows it ready to copy. To only
				read, leave PUT, POST and DELETE out:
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
				holds, which is one more reason to give a key no more rights than you need.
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

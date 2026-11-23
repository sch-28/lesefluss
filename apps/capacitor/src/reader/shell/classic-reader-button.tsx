import { Button } from "@lesefluss/ui/button";
import { setNewReaderOn } from "@/services/reader-labs";

export function ClassicReaderButton() {
	return (
		<Button variant="outline" className="my-3 self-center" onClick={() => setNewReaderOn(false)}>
			Use the classic reader
		</Button>
	);
}

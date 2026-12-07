#!/bin/sh
# The format fidelity gate over a local folder of EPUBs that cannot be
# redistributed (LESE-134.2): FIDELITY_EPUB_DIR=<folder> pnpm fidelity:private
if [ ! -d "$FIDELITY_EPUB_DIR" ]; then
	echo "FIDELITY_EPUB_DIR must name a folder of .epub files" >&2
	exit 2
fi
FIDELITY_EPUB_DIR=$(cd "$FIDELITY_EPUB_DIR" && pwd)
export FIDELITY_EPUB_DIR
exec playwright test e2e/format-fidelity.spec.ts --grep @fidelity-private --reporter list --workers 1

# Piano pieces

Each `<sha256>.mp3` is served at `/music/<sha256>.mp3` and cached forever by the clients, so a
file never changes under its name. The image ships this directory.

| Piece | File |
| --- | --- |
| `bach-prelude-c-major` | `97738d68e663d5581bb6da6232933374152ca4b98d049b7c20d65e3150511a3a.mp3` |
| `bach-goldberg-aria` | `12edae1cd2707214939ae5c43d82bca693d6521e9952743f1b23abca0d5fba22.mp3` |
| `beethoven-moonlight-1` | `35b838b51505122805688ae470b8386164be8bf2c9912bcb1926ccfc53b5cc10.mp3` |
| `satie-gymnopedie-1` | `78829953df1d835baac362a8ef80532a7c30b9cbb19614b99a977af6a2565d94.mp3` |
| `debussy-clair-de-lune` | `1e3144d744cc85508030230f843c7ba0ff9759d12d626a843b25a021a2dc6b01.mp3` |

- Pieces are written by `apps/capacitor/scripts/build-music.mjs` to `apps/capacitor/tmp/piano-encoded/`;
  its manifest, `pieces.json`, names the ones that ship. Only those files go in here, no originals
  and no previews.
- Add a piece: drop its `pending` in the script's `PIECES` (its licence is settled and the user has
  heard it), record the licence in `apps/catalog/music-evidence/<id>/`, run the script, copy the new
  file here, and add it to the table above, to `THIRD-PARTY.md` and to the hash check in
  `docs/exit-checklist-3.0.md`, and its id to `apps/capacitor/src/services/ambience/__tests__/pieces.test.ts`.
  Pieces still `pending` are built to be heard, never listed or served.
- Keep every piece a released client names. A re-encoded piece is added beside the old one, and both
  stay in the table above.
- Withdraw a piece in `withdrawn.json`: `{ "id": "debussy-clair-de-lune", "files": ["<sha256>"] }`,
  with every file it ever had. The `id` is the one in `apps/capacitor/src/services/ambience/pieces.json`,
  letter for letter: another one stops the serving but leaves the piece on every device. The files
  are no longer served and the id tells clients to drop it.

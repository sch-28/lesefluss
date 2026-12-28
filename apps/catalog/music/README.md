# Piano pieces

Each `<sha256>.mp3` is served at `/music/<sha256>.mp3` and cached forever by the clients, so a
file never changes under its name. The image ships this directory.

- Pieces are written by `apps/capacitor/scripts/build-music.mjs`; copy the signed-off ones here.
- Keep every piece a released client names. A re-encoded piece is added beside the old one.
- Withdraw a piece in `withdrawn.json`: `{ "id": "clair-de-lune", "files": ["<sha256>"] }`, with
  every file it ever had. The files are no longer served and the id tells clients to drop it.

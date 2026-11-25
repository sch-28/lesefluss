#!/usr/bin/env bash
# Runs every *.integration.test.ts (web, capacitor against the web server,
# catalog) on a Postgres that exists only for this run. DATABASE_URL is built
# here and never taken from the environment or an env file, so a run cannot
# reach a real database. With arguments, it runs that command instead, on the
# migrated web database: `bash scripts/integration-pg.sh <command> [args...]`.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dir=""
container=""

cleanup() {
	local status=$?
	if [[ $status -ne 0 && -n "$dir" ]]; then cat "$dir"/*.log 2>/dev/null >&2 || true; fi
	if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
	if [[ -n "$dir" ]]; then
		pg_ctl -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true
		rm -rf "$dir"
	fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

free_port() {
	node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

port="$(free_port)"
if command -v initdb >/dev/null && command -v pg_ctl >/dev/null; then
	dir="$(mktemp -d "${TMPDIR:-/tmp}/lesefluss-pg.XXXXXX")"
	# Byte-order collation like production's Alpine image: orderedPair compares
	# ids in JS, and a glibc locale orders "f-4" after "f0" (social_friendship_order_check).
	initdb -D "$dir/data" -U postgres -A trust --no-sync --locale=C --encoding=UTF8 >"$dir/initdb.log" 2>&1
	pg_ctl -D "$dir/data" -l "$dir/pg.log" -w \
		-o "-h 127.0.0.1 -p $port -k $dir -c fsync=off -c synchronous_commit=off -c full_page_writes=off" \
		start >/dev/null
	for db in lesefluss catalog; do createdb -h 127.0.0.1 -p "$port" -U postgres "$db"; done
elif command -v docker >/dev/null && docker info >/dev/null 2>&1; then
	container="lesefluss-it-$$"
	docker run -d --rm --name "$container" -p "127.0.0.1:$port:5432" \
		-e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=lesefluss \
		-e POSTGRES_INITDB_ARGS="--locale=C --encoding=UTF8" postgres:17-alpine >/dev/null
	for _ in $(seq 120); do
		# Over TCP: the image's init server answers on the unix socket only, before the real one starts.
		docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d lesefluss >/dev/null 2>&1 && break
		sleep 0.5
	done
	docker exec "$container" createdb -U postgres catalog
else
	# A skip would pass the gate without running a single integration test.
	echo "integration: FAILED, no Postgres binary (initdb/pg_ctl) and no running container runtime." >&2
	echo "Install the Postgres server binaries (e.g. 'pacman -S postgresql' or 'apt install postgresql'," >&2
	echo "with initdb and pg_ctl on PATH), or start Docker." >&2
	exit 1
fi

url="postgres://postgres@127.0.0.1:$port"
export DATABASE_URL="$url/lesefluss"
pnpm --dir "$root/apps/web" exec drizzle-kit migrate >/dev/null
if [[ $# -gt 0 ]]; then
	"$@"
	exit
fi
pnpm --dir "$root/apps/web" exec vitest run integration
pnpm --dir "$root/apps/capacitor" test:integration

DATABASE_URL="$url/catalog" pnpm --dir "$root/apps/catalog" exec tsx src/db/migrate-cli.ts >/dev/null
DATABASE_URL="$url/catalog" pnpm --dir "$root/apps/catalog" exec vitest run integration

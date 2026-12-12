.PHONY: front back sync devshell init-fixtures fixture-check backend-dev fixture-backend-dev fixture-run frontend-dev build check dev tunnel

front: frontend-dev

back: backend-dev

GRAINE_HOST ?= naitoh
GRAINE_DB ?= /var/lib/graine/graine.sqlite3

tunnel:
	ssh -fNM -S /tmp/graine-ssh -o ExitOnForwardFailure=yes \
		-L 8282:127.0.0.1:8282 \
		-L 7474:127.0.0.1:7474 \
		-L 8989:127.0.0.1:8989 \
		-L 7878:127.0.0.1:7878 naitoh

untunnel:
	ssh -S /tmp/graine-ssh -O exit naitoh

dev: tunnel
	@trap '$(MAKE) untunnel' EXIT; \
	trap 'exit 130' INT; \
	trap 'exit 143' TERM; \
	$(MAKE) -j2 back front

sync:
	./scripts/sync-dev-db.sh "$(GRAINE_HOST)" "$(GRAINE_DB)"

devshell:
	nix develop

init-fixtures:
	./scripts/init-fixtures.sh

fixture-check:
	python3 scripts/check-fixtures.py

# Dashboard-only backend: apply=false in config.dev.toml.
backend-dev:
	watchexec --restart --watch src --watch Cargo.toml --watch config.dev.toml -- cargo run -- --config config.dev.toml

# Fresh synthetic dataset and history, entirely separate from data/dev.sqlite3.
# Two dry cycles allow Rust to calculate movement against seeded synthetic
# historical standings. Only the dedicated fixture database is modified.
fixture-run: init-fixtures fixture-check
	cargo run -- --config config.fixture.toml --once
	python3 scripts/seed-leaderboard-movement.py
	cargo run -- --config config.fixture.toml --once
	python3 scripts/seed-leaderboard-movement.py --verify
	python3 scripts/seed-autobrr-fixtures.py

# Serve the synthetic dashboard for UI development (terminal 1).
fixture-backend-dev:
	watchexec --restart --watch src --watch Cargo.toml --watch config.fixture.toml -- cargo run -- --config config.fixture.toml

frontend-dev:
	cd web && pnpm dev

build:
	cd web && pnpm build
	cargo build --release

check:
	cargo fmt --check
	cargo check
	cargo test
	cargo clippy --all
	cd web && pnpm typecheck

# Refresh the vendored public tracker list; builds and running Graine never fetch it.
.PHONY: update-public-trackers
update-public-trackers:
	python3 scripts/update-public-trackers.py

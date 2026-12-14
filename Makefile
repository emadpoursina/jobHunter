.PHONY: up down hermes-up hermes-chat hermes-down hermes-logs \
        jc-install jc-build jc-start jc-dev jc-stop \
        tracker-install tracker-start tracker-stop tracker-status tracker-logs

# ---------------------------------------------------------------------------
# Hermes agent (Docker)
# ---------------------------------------------------------------------------
up: hermes-up

down: hermes-down

hermes-up:
	docker compose up -d

hermes-chat: hermes-up
	docker compose exec -it -w /workspace/jobHunter hermes-jobhunter /opt/hermes/.venv/bin/hermes --tui

hermes-down:
	docker compose down

hermes-logs:
	docker compose logs -f

# ---------------------------------------------------------------------------
# job-collector (native Bun — no Docker)
# ---------------------------------------------------------------------------
JC_DIR := tools/job-collector

jc-install:
	cd $(JC_DIR) && bun install

jc-build: jc-install
	cd $(JC_DIR) && bun run build

# Production: single process serves API + built UI on http://localhost:3061
jc-start: jc-build
	cd $(JC_DIR) && bun run start

# Dev: API on :3061 + Vite on :5173 (hot reload)
jc-dev: jc-install
	cd $(JC_DIR) && bun run dev

# Stop the native server (frees port 3061)
jc-stop:
	-@lsof -nP -tiTCP:3061 -sTCP:LISTEN | xargs kill 2>/dev/null || true

# ---------------------------------------------------------------------------
# Tracker always-on (user LaunchAgent — login start + crash restart)
# Foreground jc-start/jc-stop remain for development only.
# ---------------------------------------------------------------------------
TRACKER_LABEL := com.jobhunter.tracker
TRACKER_PLIST := $(HOME)/Library/LaunchAgents/$(TRACKER_LABEL).plist
TRACKER_ENV_FILE := $(wildcard $(JC_DIR)/.env)
ifneq ($(TRACKER_ENV_FILE),)
JOBHUNTER_DATA_DIR ?= $(shell sed -n 's/^JOBHUNTER_DATA_DIR=//p' $(TRACKER_ENV_FILE) | tail -1)
endif
export JOBHUNTER_DATA_DIR

tracker-install:
	cd $(JC_DIR) && sh server/launchd/install.sh

tracker-start:
	@if [ ! -f "$(TRACKER_PLIST)" ]; then cd $(JC_DIR) && sh server/launchd/install.sh; \
	 else launchctl kickstart -k gui/$$(id -u)/$(TRACKER_LABEL) 2>/dev/null || (cd $(JC_DIR) && sh server/launchd/install.sh); fi
	@echo "tracker-start: $(TRACKER_LABEL)"

tracker-stop:
	-@launchctl bootout gui/$$(id -u)/$(TRACKER_LABEL) 2>/dev/null || true
	-@lsof -nP -tiTCP:3061 -sTCP:LISTEN | xargs kill 2>/dev/null || true
	@echo "tracker-stop: port 3061 clear"

tracker-status:
	@launchctl print gui/$$(id -u)/$(TRACKER_LABEL) >/dev/null 2>&1 && echo "launchd: loaded" || echo "launchd: not loaded"
	@curl -fsS http://127.0.0.1:3061/api/health && echo "" || echo "health: not answering"

tracker-logs:
	@: $${JOBHUNTER_DATA_DIR:?set JOBHUNTER_DATA_DIR in the environment or tools/job-collector/.env}
	@tail -n 100 "$$JOBHUNTER_DATA_DIR/logs/tracker.out.log" "$$JOBHUNTER_DATA_DIR/logs/tracker.err.log" 2>/dev/null || true

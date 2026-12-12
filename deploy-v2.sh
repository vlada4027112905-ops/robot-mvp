#!/usr/bin/env bash
# Installs/restarts a separate systemd service. Does not stop existing services.
set -euo pipefail
PORT="${1:-4002}"
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then echo 'Use port 1024..65535'; exit 1; fi
if [[ "$EUID" != 0 ]]; then echo 'Run as root or use sudo'; exit 1; fi
command -v systemctl >/dev/null
command -v ss >/dev/null
command -v curl >/dev/null
NODE="$(command -v node)"
if [[ "$NODE" == /root/* ]]; then echo 'Install Node.js 18+ system-wide, not only in root nvm'; exit 1; fi
"$NODE" -e 'if (+process.versions.node.split(".")[0] < 18) process.exit(1)'
ROOT="$(cd -- "$(dirname -- "$0")" && pwd)"
[[ "$ROOT" == /opt/robot-mvp-v2 ]] || { echo 'Extract project into /opt/robot-mvp-v2 first'; exit 1; }
UNIT=robot-mvp-v2.service
PID="$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || true)"
LISTEN="$(ss -H -ltnp "sport = :$PORT")"
if [[ -n "$LISTEN" ]] && { [[ -z "$PID" || "$PID" == 0 ]] || ! grep -Fq "pid=$PID," <<<"$LISTEN"; }; then
  echo "Port $PORT already belongs to another process; choose a different port or stop the old service manually."
  echo "$LISTEN"
  exit 1
fi
cat > "/etc/systemd/system/$UNIT" <<UNITFILE
[Unit]
Description=Robot factory v2
After=network.target

[Service]
Type=simple
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/server.mjs
Environment=PORT=$PORT
EnvironmentFile=-/etc/robot-mvp-v2.env
DynamicUser=yes
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
UNITFILE
systemctl daemon-reload
systemctl enable "$UNIT"
systemctl restart "$UNIT"
for i in {1..15}; do
  if curl -fsS "http://127.0.0.1:$PORT/v1/info"; then echo; exit 0; fi
  sleep 1
done
journalctl -u "$UNIT" -n 40 --no-pager
exit 1

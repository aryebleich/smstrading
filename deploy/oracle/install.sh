#!/usr/bin/env bash
# Install or update smstrading on a Linux server. Built for Oracle Cloud
# (Ubuntu or Oracle Linux, x86_64 or ARM/Ampere) and safe to run on a server
# that already hosts other apps:
#   - Node.js is installed privately under /opt/smstrading/node (system Node is untouched)
#   - the app runs as its own "smstrading" user via systemd
#   - everything it runs shares one systemd slice capped at 1 GB of memory
#     (MEMORY_LIMIT) and capped CPU, so it can't starve your other apps
#   - HTTPS comes from a private Caddy (its own binary, config and service name),
#     installed ONLY if nothing else on the server uses ports 80/443. Otherwise
#     nothing web-related is touched and you get a snippet for your existing web server
#   - an app port that's already taken stops the deploy instead of clashing
#
# Usage (as root):  install.sh <release.tar.gz> <release-id> <domain> [settings-file|-]
# The optional settings file ("-" = stdin) holds KEY=VALUE app settings sent from
# GitHub secrets; non-empty values replace the ones on the server.
# GitHub Actions runs this on every deploy. Running it again is safe.
set -euo pipefail

APP=smstrading
BASE=/opt/$APP
ENV_DIR=/etc/$APP
ENV_FILE=$ENV_DIR/env
PORT=${APP_PORT:-3000}
MEMORY_LIMIT=${MEMORY_LIMIT:-1G}   # total for the app + its HTTPS server
NODE_MAJOR=22
CADDY_VERSION=2.10.2
SETTING_KEYS=" APP_NAME SMS_PROVIDER SMS_NUMBER ANDROID_SMS_URL ANDROID_SMS_USERNAME ANDROID_SMS_PASSWORD ANDROID_SMS_SIGNING_KEY TELNYX_API_KEY TELNYX_FROM_NUMBER TELNYX_MESSAGING_PROFILE_ID TELNYX_PUBLIC_KEY MARKET_DATA ALPACA_DATA_KEY ALPACA_DATA_SECRET TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_FROM_NUMBER TWILIO_MESSAGING_SERVICE_SID STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET ADMIN_PASSWORD ANTHROPIC_API_KEY IMPORT_SECRET ADMIN_EMAIL GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET "
# Characters allowed in setting values (keeps the env file safe for systemd and bash).
SETTING_VALUE_RE='^[A-Za-z0-9._:/@+=,%^*?#!-]+$'
CADDY_BIN=$BASE/bin/caddy
CADDY_SERVICE=$APP-caddy
CADDYFILE=$ENV_DIR/Caddyfile

log() { echo "==> $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

detect_arch() {
  case "$(uname -m)" in
    x86_64) NODE_ARCH=x64; CADDY_ARCH=amd64 ;;
    aarch64 | arm64) NODE_ARCH=arm64; CADDY_ARCH=arm64 ;;
    *) die "Unsupported CPU: $(uname -m)" ;;
  esac
}

install_node() {
  if [[ -x $BASE/node/bin/node ]] && [[ "$("$BASE/node/bin/node" -p 'process.versions.node.split(".")[0]')" == "$NODE_MAJOR" ]]; then
    return
  fi
  log "Installing Node.js $NODE_MAJOR ($NODE_ARCH) into $BASE/node"
  local dist=https://nodejs.org/dist/latest-v$NODE_MAJOR.x tmp line file
  tmp=$(mktemp -d)
  line=$(curl -fsSL "$dist/SHASUMS256.txt" | grep -E " node-v[0-9.]+-linux-$NODE_ARCH\.tar\.gz$" | head -1)
  [[ -n $line ]] || die "Could not find a Node.js $NODE_MAJOR download for $NODE_ARCH"
  file=${line##* }
  curl -fsSL "$dist/$file" -o "$tmp/$file"
  (cd "$tmp" && echo "$line" | sha256sum -c --quiet -) || die "Node.js download failed its checksum"
  rm -rf "$BASE/node.new"
  mkdir -p "$BASE/node.new"
  tar -xzf "$tmp/$file" -C "$BASE/node.new" --strip-components=1
  rm -rf "$BASE/node"
  mv "$BASE/node.new" "$BASE/node"
  rm -rf "$tmp"
}

ensure_user() {
  if ! id -u $APP >/dev/null 2>&1; then
    log "Creating system user $APP"
    useradd --system --home-dir $BASE --shell "$(command -v nologin || echo /bin/false)" $APP
  fi
  mkdir -p $BASE/releases $BASE/data
  chown $APP:$APP $BASE/data
  chmod 700 $BASE/data
}

ensure_env_file() {
  local domain=$1
  mkdir -p $ENV_DIR
  chmod 755 $ENV_DIR
  if [[ ! -f $ENV_FILE ]]; then
    log "Creating $ENV_FILE (edit it to add your SMS and market-data settings)"
    umask 077
    cat >$ENV_FILE <<CONF
# smstrading settings. After editing, run:  sudo smstrading restart
NODE_ENV=production
PORT=$PORT
PUBLIC_URL=https://$domain
APP_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
DB_PATH=$BASE/data/smstrading.db
APP_NAME=Tickerline

# Texting: mock (no real texts), android, telnyx or twilio. Even with a real provider nothing is
# sent until Admin -> Sending is turned on.
SMS_PROVIDER=mock
SMS_NUMBER=
ANDROID_SMS_URL=https://api.sms-gate.app/3rdparty/v1
ANDROID_SMS_USERNAME=
ANDROID_SMS_PASSWORD=
ANDROID_SMS_SIGNING_KEY=
TELNYX_API_KEY=
TELNYX_FROM_NUMBER=
TELNYX_MESSAGING_PROFILE_ID=
# Optional: without it, every Telnyx webhook is checked by looking the message up in the Telnyx API.
TELNYX_PUBLIC_KEY=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_FROM_NUMBER=
TWILIO_MESSAGING_SERVICE_SID=

# Billing: Stripe TEST keys only (sk_test_...). Live keys are refused.
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

# Admin login (/admin). Empty = admin disabled.
ADMIN_PASSWORD=

# AI assistant (off by default in Admin, with a \$0 cap).
ANTHROPIC_API_KEY=

# Brightolio member move: shared secret that signs the export file.
IMPORT_SECRET=
ADMIN_EMAIL=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Prices: sim (fake) or alpaca (real quotes).
MARKET_DATA=sim
ALPACA_DATA_KEY=
ALPACA_DATA_SECRET=
CONF
    umask 022
  fi
  chmod 600 $ENV_FILE
  # The deploy owns the port and the public address; keep them in step.
  sed -i -e "s|^PORT=.*|PORT=$PORT|" -e "s|^PUBLIC_URL=.*|PUBLIC_URL=https://$domain|" $ENV_FILE
}

apply_settings() {
  local src=$1 line key value count=0 tmp
  declare -A new=()
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ -z $line || $line == \#* ]] && continue
    key=${line%%=*}
    value=${line#*=}
    [[ $SETTING_KEYS == *" $key "* ]] || die "Unknown setting: $key"
    [[ -z $value ]] && continue # empty = keep the value already on the server
    [[ $value =~ $SETTING_VALUE_RE ]] || die "Setting $key contains a space, quote, \$ or backslash, which isn't allowed."
    new[$key]=$value
    count=$((count + 1))
  done <"$src"
  ((count)) || return 0
  tmp=$(mktemp "$ENV_DIR/env.XXXXXX")
  while IFS= read -r line || [[ -n $line ]]; do
    key=${line%%=*}
    # Blank lines and comments have no key; an empty array subscript is an error in bash.
    if [[ -n $key && $line != \#* && $line == *=* && -n ${new[$key]+set} ]]; then
      echo "$key=${new[$key]}"
      unset "new[$key]"
    else
      echo "$line"
    fi
  done <"$ENV_FILE" >"$tmp"
  for key in "${!new[@]}"; do echo "$key=${new[$key]}"; done >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  log "Applied $count setting(s) from GitHub"
}

register_android_webhook() {
  grep -q '^SMS_PROVIDER=android$' $ENV_FILE || return 0
  log "Registering this server with the Android SMS gateway for incoming texts"
  # shellcheck source=/dev/null
  if ! (set -a && . $ENV_FILE && set +a && cd $BASE/current &&
    $BASE/node/bin/node --no-warnings=ExperimentalWarning scripts/setup-android-webhook.js); then
    echo "!!! Could not register with the Android SMS gateway. Check the ANDROID_SMS_* settings."
    echo "!!! The site works, but incoming texts won't arrive until this succeeds."
  fi
}

port_in_use() { ss -ltnH "( sport = :$1 )" 2>/dev/null | grep -q .; }

check_app_port() {
  if port_in_use "$PORT" && ! systemctl is-active --quiet $APP; then
    die "Port $PORT is already used by another program on this server. Set the GitHub variable APP_PORT to a free port (for example 3100) and deploy again."
  fi
}

install_release() {
  local tarball=$1 release=$2 dir=$BASE/releases/$2
  log "Unpacking release $release"
  rm -rf "$dir"
  mkdir -p "$dir"
  tar -xzf "$tarball" -C "$dir"
  log "Installing dependencies"
  (cd "$dir" && PATH=$BASE/node/bin:$PATH nice -n 10 npm ci --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error)
  chown -R root:root "$dir"
}

write_slice() {
  # One cgroup for everything smstrading runs: a hard total cap, whatever happens inside.
  cat >/etc/systemd/system/$APP.slice <<UNIT
[Unit]
Description=Resource cap for everything smstrading runs

[Slice]
MemoryMax=$MEMORY_LIMIT
MemorySwapMax=0
CPUQuota=100%
TasksMax=512
UNIT
  systemctl daemon-reload
}

write_service() {
  cat >/etc/systemd/system/$APP.service <<UNIT
[Unit]
Description=smstrading (SMS stock trading)
After=network-online.target
Wants=network-online.target

[Service]
Slice=$APP.slice
User=$APP
Group=$APP
WorkingDirectory=$BASE/current
EnvironmentFile=$ENV_FILE
ExecStart=$BASE/node/bin/node --no-warnings=ExperimentalWarning src/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$BASE/data
# Caps so this app can never starve other apps on the same server.
MemoryMax=512M
CPUQuota=50%
TasksMax=256
Nice=5

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --quiet $APP
}

healthy() {
  for _ in $(seq 1 20); do
    curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

activate_release() {
  local release=$1 previous=""
  [[ -L $BASE/current ]] && previous=$(readlink $BASE/current)
  ln -sfn "$BASE/releases/$release" $BASE/current.new
  mv -T $BASE/current.new $BASE/current
  log "Starting the app"
  systemctl restart $APP
  if healthy; then
    log "App is running on 127.0.0.1:$PORT"
  else
    journalctl -u $APP -n 40 --no-pager || true
    if [[ -n $previous ]]; then
      log "New release failed its health check; rolling back to $(basename "$previous")"
      ln -sfn "$previous" $BASE/current.new
      mv -T $BASE/current.new $BASE/current
      systemctl restart $APP
    fi
    die "The app did not start. The log above says why. Settings are in $ENV_FILE"
  fi
  # Keep the 5 newest releases.
  find $BASE/releases -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -rn | tail -n +6 | cut -d' ' -f2- | xargs -r rm -rf
}

install_caddy_binary() {
  [[ -x $CADDY_BIN ]] && "$CADDY_BIN" version 2>/dev/null | grep -q "v$CADDY_VERSION" && return
  log "Installing a private Caddy $CADDY_VERSION into $CADDY_BIN (automatic HTTPS)"
  local base=https://github.com/caddyserver/caddy/releases/download/v$CADDY_VERSION
  local file=caddy_${CADDY_VERSION}_linux_$CADDY_ARCH.tar.gz tmp
  tmp=$(mktemp -d)
  curl -fsSL "$base/$file" -o "$tmp/$file"
  curl -fsSL "$base/caddy_${CADDY_VERSION}_checksums.txt" | grep " $file\$" >"$tmp/sum"
  (cd "$tmp" && sha512sum -c --quiet sum) || die "Caddy download failed its checksum"
  tar -xzf "$tmp/$file" -C "$tmp" caddy
  install -D -m 755 "$tmp/caddy" "$CADDY_BIN"
  rm -rf "$tmp"
}

# Returns 0 if we may serve HTTPS ourselves: our own Caddy already runs it, or 80/443 are free.
https_is_ours() {
  systemctl is-active --quiet $CADDY_SERVICE && return 0
  ! port_in_use 80 && ! port_in_use 443
}

setup_https() {
  local domain=$1
  install_caddy_binary
  cat >$CADDYFILE <<CADDY
# Written by smstrading's deploy. Changes are overwritten on the next deploy.
$domain {
	reverse_proxy 127.0.0.1:$PORT
}
CADDY
  mkdir -p $BASE/caddy-data
  chown $APP:$APP $BASE/caddy-data
  chmod 700 $BASE/caddy-data
  cat >/etc/systemd/system/$CADDY_SERVICE.service <<UNIT
[Unit]
Description=HTTPS for smstrading (private Caddy)
After=network-online.target
Wants=network-online.target

[Service]
Slice=$APP.slice
User=$APP
Group=$APP
Environment=XDG_DATA_HOME=$BASE/caddy-data/data XDG_CONFIG_HOME=$BASE/caddy-data/config
ExecStart=$CADDY_BIN run --environ --config $CADDYFILE --adapter caddyfile
ExecReload=$CADDY_BIN reload --config $CADDYFILE --adapter caddyfile --force
Restart=on-failure
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$BASE/caddy-data
MemoryMax=256M

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --quiet $CADDY_SERVICE
  if systemctl is-active --quiet $CADDY_SERVICE; then systemctl reload $CADDY_SERVICE; else systemctl start $CADDY_SERVICE; fi
  log "HTTPS: https://$domain -> app (Caddy gets the certificate automatically)"
}

https_snippet() {
  local domain=$1 why=$2
  cat <<MSG

!!! $why
!!! The app is running, but smstrading did not set up HTTPS. Add this to your existing web server:
!!!   nginx:  location / { proxy_pass http://127.0.0.1:$PORT; proxy_set_header Host \$host;
!!!                       proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
!!!                       proxy_set_header X-Forwarded-Proto \$scheme; }
!!!   Caddy:  $domain { reverse_proxy 127.0.0.1:$PORT }
!!! inside the server block for $domain.

MSG
}

open_firewall() {
  # Oracle images block 80/443 inside the server too, not just in the cloud console.
  if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --quiet --permanent --add-service=http --add-service=https
    firewall-cmd --quiet --reload
    return
  fi
  command -v iptables >/dev/null 2>&1 || return 0
  local changed=0 port
  for port in 80 443; do
    if ! iptables -C INPUT -p tcp -m state --state NEW --dport $port -j ACCEPT 2>/dev/null; then
      iptables -I INPUT 1 -p tcp -m state --state NEW --dport $port -j ACCEPT
      changed=1
    fi
  done
  if [[ $changed == 1 ]]; then
    log "Opened ports 80 and 443 in the server firewall"
    if command -v netfilter-persistent >/dev/null 2>&1; then
      netfilter-persistent save >/dev/null 2>&1 || true
    elif [[ -d /etc/iptables ]]; then
      iptables-save >/etc/iptables/rules.v4
    fi
  fi
}

install_cli() {
  cat >/usr/local/bin/$APP <<'CLI'
#!/usr/bin/env bash
# Manage smstrading:  smstrading status|logs|restart|config|sms-setup
set -euo pipefail
case "${1:-status}" in
  status) systemctl status smstrading --no-pager ;;
  logs) journalctl -u smstrading -f ;;
  restart) sudo systemctl restart smstrading && echo "Restarted." ;;
  config) sudo "${EDITOR:-nano}" /etc/smstrading/env && sudo systemctl restart smstrading && echo "Saved and restarted." ;;
  sms-setup)
    sudo bash -c 'set -a; . /etc/smstrading/env; set +a; cd /opt/smstrading/current && /opt/smstrading/node/bin/node --no-warnings=ExperimentalWarning scripts/setup-android-webhook.js' ;;
  *) echo "Usage: smstrading status|logs|restart|config|sms-setup"; exit 1 ;;
esac
CLI
  chmod 755 /usr/local/bin/$APP
}

main() {
  local tarball=${1:?usage: install.sh <release.tar.gz> <release-id> <domain>}
  local release=${2:?release id required}
  local domain=${3:?domain required}
  local settings=${4:-}
  # Read settings first: later steps (npm, etc.) must not consume stdin.
  # (settings_file is global on purpose: the EXIT trap runs after main returns.)
  settings_file=""
  if [[ -n $settings ]]; then
    settings_file=$(mktemp)
    trap 'rm -f "${settings_file:-}"' EXIT
    if [[ $settings == - ]]; then cat >"$settings_file"; else cat "$settings" >"$settings_file"; fi
  fi
  [[ $(id -u) == 0 ]] || die "Run as root (sudo)."
  [[ $release =~ ^[A-Za-z0-9._-]+$ ]] || die "Bad release id"
  [[ $domain =~ ^[A-Za-z0-9.-]+$ ]] || die "Bad domain"
  detect_arch
  ensure_user
  install_node
  ensure_env_file "$domain"
  [[ -n $settings_file ]] && apply_settings "$settings_file"
  check_app_port
  install_release "$tarball" "$release"
  write_slice
  write_service
  install_cli
  activate_release "$release"
  # HTTPS and firewall changes happen only when ports 80/443 are free (or already ours).
  if https_is_ours; then
    setup_https "$domain"
    open_firewall
  else
    https_snippet "$domain" "Something else on this server already uses port 80/443 (left untouched)."
  fi
  register_android_webhook
  rm -f "$tarball"
  log "Done. Manage it with: smstrading status | logs | config | restart"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi

#!/usr/bin/env bash
# MERV Core installer, for the always-on mini PC.
#
# Run it on the mini PC (Ubuntu or Debian), as your normal user, not root:
#
#   curl -fsSL https://raw.githubusercontent.com/felipeact/merv/main/core/install.sh -o merv-install.sh
#   bash merv-install.sh
#
# It is safe to run again: every step checks what is already there. It:
#   1. installs git and curl, Node.js 22 (into /opt/merv/node, checked against
#      nodejs.org's published checksums), Tailscale and Claude Code, and guacd
#      (loopback only) for the remote desktops of enrolled computers;
#   2. downloads MERV into /opt/merv/app and builds it;
#   3. signs the mini PC in to Tailscale and shares MERV on your tailnet only
#      (`tailscale serve`, never `funnel`: nothing is on the public internet);
#      or, with MERV_VPN_ENDPOINT=your.home.name, no Tailscale at all: MERV's
#      own WireGuard VPN and Caddy instead (merv-core vpn, core/README.md);
#   4. installs the merv-core service, which starts at boot with nobody signed
#      in and restarts itself, and a nightly update;
#   5. asks you to sign in to Claude, once.
#
# Settings live in /etc/merv/core.env; `merv-core help` lists the commands.

set -euo pipefail

BRANCH="${MERV_BRANCH:-main}"
VPN_ENDPOINT="${MERV_VPN_ENDPOINT:-}"
REPO="${MERV_REPO:-https://github.com/felipeact/merv.git}"
ROOT=/opt/merv
APP="$ROOT/app"
NODE_DIR="$ROOT/node"
NODE_MAJOR=22
PORT=4173

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || die "Run this as your normal user (it uses sudo where it needs to), not as root."
command -v apt-get >/dev/null || die "This installer is for Ubuntu or Debian. See core/README.md for other systems."
USER_NAME="$(id -un)"
USER_HOME="$HOME"

say "1/7  System packages"
sudo apt-get update -qq
sudo apt-get install -y -qq git curl ca-certificates xz-utils jq openssh-client iproute2 >/dev/null

say "2/7  Node.js $NODE_MAJOR"
case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) die "Unsupported processor: $(uname -m)" ;;
esac
if [ -x "$NODE_DIR/bin/node" ] && "$NODE_DIR/bin/node" -v | grep -q "^v$NODE_MAJOR\."; then
  echo "Node $("$NODE_DIR/bin/node" -v) already installed."
else
  BASE="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  TMP="$(mktemp -d)"
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE="$(grep -o "node-v[0-9.]*-linux-$ARCH\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
  [ -n "$FILE" ] || die "Could not find a Node.js $NODE_MAJOR download for $ARCH."
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c --quiet) || die "The Node.js download did not match its checksum."
  sudo mkdir -p "$NODE_DIR"
  sudo tar -xJf "$TMP/$FILE" -C "$NODE_DIR" --strip-components=1
  rm -rf "$TMP"
  echo "Installed Node $("$NODE_DIR/bin/node" -v)."
fi
sudo chown -R "$USER_NAME": "$ROOT"
export PATH="$NODE_DIR/bin:$PATH"

say "3/7  Claude Code"
if [ ! -x "$NODE_DIR/bin/claude" ]; then
  npm install -g --silent @anthropic-ai/claude-code
fi
sudo ln -sf "$NODE_DIR/bin/claude" /usr/local/bin/claude
echo "Claude Code $(claude --version 2>/dev/null || echo installed)."

say "4/7  MERV"
if [ -d "$APP/.git" ]; then
  git -C "$APP" fetch -q origin "$BRANCH"
  git -C "$APP" checkout -q "$BRANCH"
  git -C "$APP" merge -q --ff-only "origin/$BRANCH"
else
  git clone -q --branch "$BRANCH" "$REPO" "$APP"
fi
cd "$APP"
# The desktop app's Electron is not needed on a server, nor the speech
# runtime's graphics-card (CUDA) build, whose download can be missing.
# No package's own install script runs; the few the Core needs run by name
# (the same list as merv-core's build).
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm rebuild --loglevel=error esbuild sharp onnxruntime-node
npm run -s vendor
npm run -s build
echo "MERV $(git rev-parse --short HEAD) built."

if [ -n "$VPN_ENDPOINT" ]; then
  say "5/7  No Tailscale: MERV's own VPN (set up below)"
else
  say "5/7  Tailscale"
  if ! command -v tailscale >/dev/null; then
    curl -fsSL https://tailscale.com/install.sh | sh
  fi
  if [ "$(tailscale status --json 2>/dev/null | jq -r .BackendState)" != "Running" ]; then
    echo "Sign this mini PC in to the same Tailscale account as your phone."
    echo "Open the link it prints on any device, then come back here."
    sudo tailscale up
  fi
  sudo tailscale set --operator="$USER_NAME"
  NAME="$(tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//')"
  [ -n "$NAME" ] && [ "$NAME" != "null" ] || die "No Tailscale name. Turn on MagicDNS in the Tailscale admin console (DNS page), then run this again."
  if tailscale serve status 2>/dev/null | grep -q "127.0.0.1:$PORT"; then
    : # already shared from an earlier run
  elif ! tailscale serve --bg "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
    die "Tailscale could not share MERV. In the Tailscale admin console, open DNS and turn on HTTPS Certificates, then run this again."
  fi
  echo "Shared on your tailnet as https://$NAME"
fi

say "6/7  Service"
sudo mkdir -p /etc/merv
if [ ! -f /etc/merv/core.env ]; then
  sudo tee /etc/merv/core.env >/dev/null <<'EOF'
# MERV Core settings. After a change: merv-core restart
#
# Let MERV act, not only answer: run your phone Shortcuts, use the shell and
# files on this mini PC. Off until you turn it on (merv-core actions on).
MERV_ALLOW_WRITES=0
#
# Your phone Shortcuts MERV may run, as "Name: what it does; Name2".
#MERV_SHORTCUTS=
#
# Faster, less thorough answers: MERV_MODEL=sonnet and MERV_EFFORT=low
#MERV_MODEL=
#MERV_EFFORT=
EOF
fi
if [ -n "$VPN_ENDPOINT" ] && ! grep -q '^MERV_CORE_MODE=' /etc/merv/core.env; then
  echo "MERV_CORE_MODE=vpn" | sudo tee -a /etc/merv/core.env >/dev/null
fi
sudo tee /etc/merv/install.conf >/dev/null <<EOF
MERV_USER=$USER_NAME
MERV_HOME_DIR=$USER_HOME
MERV_APP=$APP
MERV_NODE=$NODE_DIR
MERV_BRANCH=$BRANCH
EOF
sudo install -m 0755 "$APP/core/merv-core" /usr/local/bin/merv-core

# Remote management of other computers (merv-core enroll): the settings file,
# checked, and MERV Core's own SSH key. Nothing here opens a port or turns on
# a service anywhere; computers are only reached once enrolled.
if [ ! -f /etc/merv/network-management.json ]; then
  sudo env "PATH=$PATH" MERV_HOME="$USER_HOME/.merv" node "$APP/scripts/computers.mjs" network init >/dev/null
fi
sudo chmod 0644 /etc/merv/network-management.json
node "$APP/scripts/computers.mjs" network check || echo "Fix the settings above with: merv-core network edit"
if [ ! -f "$USER_HOME/.merv/ssh/id_ed25519" ]; then
  mkdir -p "$USER_HOME/.merv/ssh" && chmod 700 "$USER_HOME/.merv" "$USER_HOME/.merv/ssh"
  ssh-keygen -q -t ed25519 -N '' -C "merv-core@$(hostname)" -f "$USER_HOME/.merv/ssh/id_ed25519"
fi
# Remote desktop (RDP, VNC) of enrolled computers goes through guacd, Apache
# Guacamole's proxy, installed here listening on 127.0.0.1 only.
/usr/local/bin/merv-core desktop setup || echo "The remote desktop gateway did not install; merv-core desktop setup to try again."

# The service (hardened: no privilege escalation, private /tmp, the system
# read-only) and the nightly update; merv-core writes them so an update can
# bring them up to date too. Then the files' owners and modes, checked.
/usr/local/bin/merv-core write-units
/usr/local/bin/merv-core fix-permissions
# Its name on your network (merv-core.local), and a boot that never waits at
# a menu and falls back from a kernel that fails.
/usr/local/bin/merv-core reachable || echo "Could not set up the name on your network; merv-core reachable to try again."
sudo systemctl daemon-reload
sudo systemctl enable --now merv-core-update.timer >/dev/null

say "7/7  Claude"
if [ -s "$USER_HOME/.claude/.credentials.json" ]; then
  echo "Already signed in to Claude."
else
  echo "Sign in to Claude with your subscription. Claude Code opens: choose your"
  echo "Claude account, open the link it shows on your phone or PC, sign in, and"
  echo "paste the code back here. When it's done, type /exit."
  # From the terminal, not from this script's input.
  claude </dev/tty || true
fi
sudo systemctl enable --now merv-core >/dev/null
if [ -n "$VPN_ENDPOINT" ]; then
  # Sets MERV_CORE_MODE=vpn and restarts MERV Core.
  /usr/local/bin/merv-core vpn setup --endpoint "$VPN_ENDPOINT" || die "MERV's VPN did not set up; merv-core vpn setup --endpoint $VPN_ENDPOINT to try again."
else
  sudo systemctl restart merv-core
fi

say "MERV Core is installed."
merv-core info

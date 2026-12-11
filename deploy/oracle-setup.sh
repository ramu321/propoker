#!/usr/bin/env bash
# One-time setup of an Oracle Cloud (or any Ubuntu 22.04/24.04) server for Poker Pros.
#
# Run on the server as the default "ubuntu" user:
#   curl -fsSL https://raw.githubusercontent.com/ramu321/propoker/main/deploy/oracle-setup.sh -o setup.sh
#   bash setup.sh
# (For a private repo, copy this file over with scp instead — see deploy/ORACLE.md.)
#
# What it does: updates the system, adds swap on small machines, installs Docker, opens ports
# 80/443 (and TURN ports) in Ubuntu's firewall, enables automatic security updates, clones the
# repo with a read-only deploy key, writes .env with random secrets, and starts everything.
set -euo pipefail

REPO_SSH="${REPO_SSH:-git@github.com:ramu321/propoker.git}"
APP_DIR="${APP_DIR:-/opt/propoker}"

say() { printf '\n\033[1;35m♠ %s\033[0m\n' "$*"; }

if [[ $EUID -eq 0 ]]; then
  echo "Run this as your normal user (e.g. ubuntu), not root. It uses sudo when needed." >&2
  exit 1
fi

say "Updating the system"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y git curl openssl ca-certificates unattended-upgrades iptables-persistent netfilter-persistent

say "Enabling automatic security updates"
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

# Small machines (e.g. the 1 GB AMD micro shape) need swap to build the app.
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [[ $MEM_MB -lt 3000 ]] && ! swapon --show | grep -q /swapfile; then
  say "Adding 2 GB swap (this machine has ${MEM_MB} MB RAM)"
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
fi
sudo usermod -aG docker "$USER"
sudo systemctl enable --now docker

say "Opening ports in the server firewall (Oracle's Ubuntu images block everything but SSH)"
open_port() { # proto port
  if ! sudo iptables -C INPUT -p "$1" --dport "$2" -m state --state NEW -j ACCEPT 2>/dev/null; then
    # Insert above Oracle's catch-all REJECT rule (appending below it would have no effect).
    local line
    line=$(sudo iptables -L INPUT --line-numbers -n | awk '/REJECT/ {print $1; exit}')
    if [[ -n "$line" ]]; then
      sudo iptables -I INPUT "$line" -p "$1" --dport "$2" -m state --state NEW -j ACCEPT
    else
      sudo iptables -A INPUT -p "$1" --dport "$2" -m state --state NEW -j ACCEPT
    fi
  fi
}
open_port tcp 80
open_port tcp 443
open_port udp 443
open_port tcp 3478
open_port udp 3478
open_port udp 49160:49200
sudo netfilter-persistent save

say "Getting the code"
sudo mkdir -p "$APP_DIR"
sudo chown "$USER":"$USER" "$APP_DIR"
if [[ ! -d "$APP_DIR/.git" ]]; then
  KEY="$HOME/.ssh/propoker_deploy"
  if [[ ! -f "$KEY" ]]; then
    ssh-keygen -t ed25519 -N '' -C "propoker-server" -f "$KEY" >/dev/null
  fi
  cat > "$HOME/.ssh/config" <<EOF
Host github.com
  IdentityFile $KEY
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
EOF
  chmod 600 "$HOME/.ssh/config"
  echo
  echo "Add this READ-ONLY deploy key to GitHub:"
  echo "  github.com/ramu321/propoker → Settings → Deploy keys → Add deploy key (leave 'Allow write access' OFF)"
  echo
  cat "$KEY.pub"
  echo
  read -rp "Press Enter once the key is added… "
  git clone "$REPO_SSH" "$APP_DIR"
fi
cd "$APP_DIR"

if [[ ! -f .env ]]; then
  say "Creating settings (.env)"
  read -rp "Domain name for the site (e.g. pokerpros.duckdns.org): " DOMAIN
  PUBLIC_IP=$(curl -fsS https://ifconfig.me || true)
  PG_PASS=$(openssl rand -hex 24)
  ADMIN_KEY=$(openssl rand -base64 18 | tr -d '/+=')
  TURN_PASS=$(openssl rand -hex 16)
  cat > .env <<EOF
DOMAIN=$DOMAIN
POSTGRES_PASSWORD=$PG_PASS
DATABASE_URL=postgres://poker:$PG_PASS@db:5432/poker
ADMIN_KEY=$ADMIN_KEY
PUBLIC_IP=$PUBLIC_IP
TURN_EXTERNAL_IP=$PUBLIC_IP/$(hostname -I | awk '{print $1}')
TURN_URL=turn:$DOMAIN:3478?transport=udp,turn:$DOMAIN:3478?transport=tcp
TURN_USERNAME=poker
TURN_PASSWORD=$TURN_PASS
EOF
  chmod 600 .env
  echo "Your ADMIN_KEY (for deleting rooms with a forgotten PIN): $ADMIN_KEY"
  echo "It's saved in $APP_DIR/.env — keep it private."
fi

mkdir -p backups

say "Building and starting Poker Pros (first build takes a few minutes)"
sudo docker compose --profile turn up -d --build

say "Done!"
echo "Open https://$(grep ^DOMAIN= .env | cut -d= -f2) — the HTTPS certificate is issued on the first visit."
echo "Logs:    cd $APP_DIR && sudo docker compose logs -f app"
echo "Update:  $APP_DIR/deploy/deploy.sh   (or push to GitHub with the deploy workflow set up)"
echo "Log out and back in once so you can run 'docker' without sudo."

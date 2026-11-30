#!/usr/bin/env bash
# Puts the public demo on a fresh Ubuntu server (tested on Oracle Cloud's free ARM servers), from the repository
# checked out on it:
#
#   git clone https://github.com/MELAS-exe/Selly.git && cd Selly && sudo bash infra/deploy/setup.sh [domain]
#
# Without a domain, the site is https://selly.<ip>.sslip.io and the storage https://s3.<ip>.sslip.io (sslip.io turns
# the name back into the IP, so Let's Encrypt can issue the certificates). With a domain, point it and s3.<domain>
# at the server first. Running it again keeps the secrets in .env and updates the stack.
set -euo pipefail
cd "$(dirname "$0")/../.."

# Docker, from Docker's own repository (the compose plugin understands !reset).
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
# x86 emulation, for the one image built only for x86 (the relay).
if [ "$(uname -m)" = "aarch64" ] && [ ! -e /proc/sys/fs/binfmt_misc/qemu-x86_64 ]; then
  docker run --privileged --rm tonistiigi/binfmt --install amd64
fi

# Oracle's Ubuntu images reject everything but SSH in iptables, on top of the cloud's own rules: open 80 and 443.
if command -v iptables >/dev/null && iptables -C INPUT -j REJECT --reject-with icmp-host-prohibited 2>/dev/null; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null ||
      iptables -I INPUT 5 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
  done
  command -v netfilter-persistent >/dev/null && netfilter-persistent save
fi

if [ ! -f .env ]; then
  if [ -n "${1:-}" ]; then
    site="$1"
    storage="s3.$1"
  else
    ip=$(curl -fsS https://api.ipify.org)
    site="selly.${ip//./-}.sslip.io"
    storage="s3.${ip//./-}.sslip.io"
  fi
  secret() { head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 40; }
  cat >.env <<EOF
SITE_DOMAIN=$site
STORAGE_DOMAIN=$storage
PUBLIC_URL=https://$site
STORAGE_URL=https://$storage
SERVICE_TOKEN_AGENT=$(secret)
EVENTS_HMAC_SECRET=$(secret)
S3_SECRET_KEY=$(secret)
# The assistant: scripted without a key. For real answers: LLM_PRIMARY=groq:openai/gpt-oss-120b and GROQ_API_KEY=...
LLM_PRIMARY=demo
DEMO_LANG=fr
EOF
  chmod 600 .env
fi

docker compose -f docker-compose.yml -f docker-compose.public.yml up -d --build --wait --wait-timeout 1800
. ./.env
echo "Selly is up: $PUBLIC_URL/s/maison-sokhna"

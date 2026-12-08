# Hosting Poker Pros on Oracle Cloud (Always Free)

You end up with an always-on server running four Docker containers:

| Container | What it does |
|---|---|
| `app` | The game: Node + Socket.IO, serves the Angular app |
| `db` | PostgreSQL 16: accounts, permanent rooms, live tables, hand history |
| `backup` | Daily database dump into `/opt/propoker/backups` (kept 14 days) |
| `caddy` | HTTPS with free Let's Encrypt certificates (browsers need HTTPS for camera/mic) |
| `turn` | TURN relay so video works on strict networks (office Wi-Fi, some mobile carriers) |

**Tools you need:** a web browser, an SSH client (built into Windows 10/11, macOS and Linux), and a
free DuckDNS account for the web address. Nothing to install on your own computer.

---

## 1. Create the Oracle Cloud account

1. Sign up at **https://signup.cloud.oracle.com**. A card is needed for identity checks; Always Free
   resources don't cost anything.
2. **Home region:** pick one close to your players, e.g. **US East (Ashburn)**. You can't change it
   later, and free servers can only be created in the home region.

## 2. Create the network (do this first)

Console → **☰ → Networking → Virtual cloud networks** (compartment: your root compartment) →
**Actions → Start VCN Wizard → Create VCN with Internet Connectivity → Start VCN Wizard**.
Name it `poker-pros-vcn`, keep the defaults, **Next → Create**.

This creates the public subnet, internet gateway and routes. (Creating the network inside the
instance form often leaves the *public IPv4* switch greyed out.)

## 3. Create the server

Console → **Compute → Instances → Create instance**

- **Image:** Canonical **Ubuntu 24.04**
- **Shape:** *Ampere* → **VM.Standard.A1.Flex**, 1–2 OCPU / 6–12 GB RAM (Always Free-eligible).
  Fallback: *Specialty and previous generation* → **VM.Standard.E2.1.Micro** (1 GB RAM; on many
  accounts only allowed in one availability domain, which the form tells you). The setup script
  adds swap for it.
- **Networking:** *Select existing VCN* → `poker-pros-vcn`, *Select existing subnet* →
  **public subnet-poker-pros-vcn**, turn **Automatically assign public IPv4 address** on.
- **SSH keys:** *Generate a key pair for me* → **Save private key** (you can't download it again).
- **Boot volume:** default size, **Balanced** performance (Higher Performance costs money).

Create it, then copy its **Public IP address** from the instance page.

**"Out of capacity"?** Try each availability domain, a smaller A1 size, a quieter time of day, or
upgrade to Pay As You Go (Always Free stays free; add a $1 budget alert). Or let Cloud Shell retry
for you: open **Cloud Shell** (the `>_` icon top right), copy `deploy/grab-a1.sh` into it with
`nano grab-a1.sh`, and run `bash grab-a1.sh`. It retries every minute until it gets a server and
leaves an SSH key in Cloud Shell, so you can connect from there with
`ssh -i ~/.ssh/poker ubuntu@SERVER_IP`.

**Still no public IP after creating?** Instance → **Networking** tab → VNIC → **IP administration**
→ ⋮ → **Edit** → **Ephemeral public IP**.

## 3b. Open the network ports (Oracle side)

Instance page → **Networking** tab → click the **Subnet** name → **Security** tab →
**Default Security List for poker-pros-vcn** → **Security rules** → **Add Ingress Rules**.
(Or ☰ → Networking → Virtual cloud networks → your VCN → Security → Default Security List.)

Add these with *Source CIDR* `0.0.0.0/0` (leave Source Port Range empty; use
**+ Another Ingress Rule** between rows):

| Protocol | Destination port | Why |
|---|---|---|
| TCP | 80 | HTTPS certificate check + redirect |
| TCP | 443 | The website |
| UDP | 443 | HTTP/3 (optional, faster) |
| TCP | 3478 | TURN (video relay) |
| UDP | 3478 | TURN |
| UDP | 49160-49200 | TURN relay ports |

The setup script opens the same ports in Ubuntu's own firewall. Oracle's Ubuntu images block
everything except SSH by default, so both are needed.

## 4. Get a free web address (DuckDNS)

1. Sign in at **https://www.duckdns.org** (Google/GitHub login).
2. Add a subdomain, e.g. `pokerpros` → `pokerpros.duckdns.org`.
3. Set **current ip** to your server's public IP → *update ip*.

(Own a domain? Point an `A` record at the server IP instead.)

## 5. Run the setup script on the server

From your computer (Windows: PowerShell; Mac: Terminal):

```bash
ssh -i path/to/ssh-key.key ubuntu@YOUR_SERVER_IP
```

(Windows says the key's permissions are too open? Right-click the key → Properties → Security
and leave only your own user.) No SSH on your computer? Use the console's **Cloud Shell**.

The repo is private, so paste the script in: on GitHub open `deploy/oracle-setup.sh` → **Raw** →
copy everything. On the **server**:

```bash
nano setup.sh        # paste, then Ctrl+O, Enter, Ctrl+X
bash setup.sh
```

It will:
1. update Ubuntu and turn on automatic security updates
2. install Docker and open ports 80/443/3478 in the firewall
3. print a **deploy key**: add it at GitHub → *propoker* → **Settings → Deploy keys → Add deploy key**
   (read-only), then press Enter
4. ask for your domain (e.g. `pokerpros.duckdns.org`)
5. create `/opt/propoker/.env` with random passwords and print your **ADMIN_KEY**
6. build and start everything (first build takes a few minutes)

Open **https://pokerpros.duckdns.org**. The certificate is issued on the first visit.

## 6. (Optional) Move your data from Neon

On the server:

```bash
cd /opt/propoker
docker run --rm postgres:16-alpine pg_dump "PASTE_NEON_CONNECTION_STRING" > neon-export.sql
deploy/restore-backup.sh neon-export.sql
```

Or skip this to start fresh. (You can also keep using Neon: put its connection string in
`DATABASE_URL` in `.env` and run `deploy/deploy.sh`.)

## 7. Automatic deploys from GitHub

Every push to `main` runs the tests and then updates the server.

1. On the **server**, create a key for GitHub Actions and allow it to log in:
   ```bash
   ssh-keygen -t ed25519 -N '' -f ~/.ssh/github_actions
   cat ~/.ssh/github_actions.pub >> ~/.ssh/authorized_keys
   cat ~/.ssh/github_actions        # copy this whole private key
   ```
2. GitHub → *propoker* → **Settings → Secrets and variables → Actions → New repository secret**:
   - `ORACLE_HOST` = server IP (or your domain)
   - `ORACLE_USER` = `ubuntu`
   - `ORACLE_SSH_KEY` = the private key you just copied
3. Push anything (or **Actions → Test & deploy (Oracle) → Run workflow**). Games in progress continue
   after each deploy because live tables are saved in the database.

## 8. Keep the free server from being reclaimed

Oracle may stop Always Free servers it considers idle for 7 days (very low CPU, network and memory
use). A small poker app can look idle between game nights. The reliable fix is to **upgrade the
account to Pay As You Go** (Billing → Upgrade). You keep the Always Free resources at no cost, and
paid accounts aren't subject to idle reclamation. Set a **budget alert** (e.g. $1) under Billing so
you'd notice any charge.

## Everyday commands (on the server)

```bash
cd /opt/propoker
docker compose ps                         # what's running
docker compose logs -f app                # live game server logs
deploy/deploy.sh                          # update to the latest code by hand
ls -lh backups/                           # daily database backups
deploy/restore-backup.sh backups/poker-YYYYMMDD-HHMM.sql.gz   # restore one
docker compose restart app                # restart just the game
```

**Off-site backup copy** (from your computer, now and then):
```bash
scp -i path/to/ssh-key.key "ubuntu@YOUR_SERVER_IP:/opt/propoker/backups/*.sql.gz" ./poker-backups/
```

## Troubleshooting

- **Site doesn't load:** check both firewalls (step 3 and `sudo iptables -L INPUT -n`), and that
  DuckDNS points at the right IP (`ping pokerpros.duckdns.org`).
- **Certificate errors:** ports 80 and 443 must be reachable from the internet; see
  `docker compose logs caddy`.
- **Video works for some friends only:** make sure the TURN ports (3478, 49160-49200) are open in
  step 3 and `docker compose ps` shows the `turn` container.
- **Out of capacity creating the A1 server:** retry at a different time or availability domain, or
  start on the E2.1.Micro shape and move later.

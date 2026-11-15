# TMC Portal — Oracle Cloud Always Free deployment (staged)

**Status:** Preparation instructions only. Nothing below has been run on the owner's Oracle account, and the Render service must remain active until the new host passes end-to-end verification.

## 1. Create the Always Free VM

In https://cloud.oracle.com (the account's **home region**), open **Compute > Instances > Create instance**:

- Name: `tmc-portal`.
- Image: Ubuntu 24.04 LTS compatible with selected shape.
- Shape: **VM.Standard.A1.Flex**, **1 OCPU / 6 GB memory**. This is within the **2 OCPU / 12 GB** Always Free A1 allowance. If unavailable, try another availability domain; do not switch to a paid shape.
- Boot volume: default **50 GB** (counts toward the free combined 200 GB allocation). Don't enable paid volumes or additional costly features.
- Networking: public subnet in a VCN with internet connectivity, assigned public IPv4 address.
- SSH: generate an SSH key pair and **save the private key securely** on the phone/computer. Never paste the private key into ChatGPT, GitHub, or email.
- Confirm the shape/resources show Always Free eligibility; do not upgrade to Pay As You Go.

Oracle can reclaim idle Always Free VMs. They are not an uptime-guaranteed platform. See https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

## 2. Expose only web and SSH ports

In **Networking > Virtual Cloud Networks > your VCN > Security Lists** (or the attached NSG), allow stateful ingress **TCP 80** and **TCP 443** from `0.0.0.0/0`. Allow **TCP 22** only from the IP/address range you use for SSH wherever possible. Keep **TCP 3000** closed to the internet: only Caddy on the same server will access Node.

If Ubuntu's OS firewall is enabled, open the same 22, 80, and 443 ports; do not expose Postgres or port 3000. Oracle's VCN internet gateway and routing must allow outbound internet traffic.

## 3. Connect using your phone

In Oracle Cloud Console, launch **Cloud Shell** from the header. Upload the SSH private key using the Cloud Shell **Upload** command, then run (replace the placeholders):

```bash
chmod 600 ~/my-oracle-private-key.key
ssh -i ~/my-oracle-private-key.key ubuntu@PUBLIC_IP
```

Cloud Shell network access can be restricted. If its SSH command cannot reach the public IP, use an Android SSH client with the saved private key, or configure Cloud Shell private networking according to Oracle's documentation:
https://docs.oracle.com/en-us/iaas/Content/API/Concepts/devcloudshellgettingstarted.htm

## 4. Install Node.js and download the portal

Once SSH is connected to the **Ubuntu VM**, run:

```bash
sudo apt update
sudo apt install -y curl ca-certificates gnupg git
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource-setup.sh
sudo -E bash /tmp/nodesource-setup.sh
sudo apt install -y nodejs
node --version
sudo mkdir -p /srv/tmc-portal
sudo chown ubuntu:ubuntu /srv/tmc-portal
git clone --branch feature/email-backups-task-responses https://github.com/AntnyGamer/tmc-leadership-portal.git /srv/tmc-portal
cd /srv/tmc-portal
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
npm run build
```

**Do not deploy this feature branch as production until PR #8 is approved.** Once merged, switch the clone to the approved commit and reinstall/rebuild before public launch.

## 5. Configure private environment variables

Create a root-owned environment file using the SSH terminal, **not in GitHub or ChatGPT**:

```bash
sudo nano /etc/tmc-portal.env
```

Replace the placeholders in this example with the existing Render environment values **inside the SSH terminal only** (or regenerate secrets with an explicit account/password migration plan). Never change existing hashes without arranging their replacement:

```ini
NODE_ENV=production
PORT=3000
DATABASE_URL='existing-Neon-PostgreSQL-connection-URL'
SESSION_KEY='existing-long-secret'
VIEW_PASSWORD_HASH='existing-Leadership-password-hash'
OTHER_PASSWORD_HASH='existing-Other-password-hash'
PUBLIC_BASE_URL='https://portal.themoralcoalition.org'
# Optional, only after Google connection is authorized:
# GOOGLE_SHEETS_CREDENTIALS_JSON='...'
# GOOGLE_DRIVE_CREDENTIALS_JSON='...'
```

Set file permissions:

```bash
sudo chmod 600 /etc/tmc-portal.env
sudo chown root:root /etc/tmc-portal.env
```

The new Drive feature requires a **Google Drive OAuth refresh token for themoralcoalition@gmail.com**, authorized for Drive plus identity/email verification. A Sheets-only token or standalone service-account key is insufficient for uploads to ordinary My Drive folders. The two private folders are:

- Shared: `1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39`
- Admin-only: `1hnKUVn4jG0bbIiTbDIwS0KpD2_d7RysV`

No public Drive link-sharing is necessary. Members access files only through authenticated portal requests.

## 6. Run Node using systemd

Create the service:

```bash
sudo tee /etc/systemd/system/tmc-portal.service >/dev/null <<'EOF'
[Unit]
Description=The Moral Coalition Portal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/srv/tmc-portal
EnvironmentFile=/etc/tmc-portal.env
ExecStart=/usr/bin/node /srv/tmc-portal/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now tmc-portal
sudo systemctl status tmc-portal --no-pager
curl -fsS http://127.0.0.1:3000/health
```

The health command should return `{"ok":true}`. If it fails, inspect the last logs without publishing any secret:

```bash
sudo journalctl -u tmc-portal -n 40 --no-pager
```

## 7. Obtain HTTPS with a free reverse proxy

Use a domain you control such as **portal.themoralcoalition.org**. First add an `A` record for host `portal` pointing to the VM's actual public IPv4 address in your domain DNS management. Preserve the Wix website's other DNS entries.

Install Caddy using its official Ubuntu package instructions: https://caddyserver.com/docs/install

Then create `/etc/caddy/Caddyfile` (substitute the exact subdomain):

```caddy
portal.themoralcoalition.org {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

Once DNS points to the VM and ports 80/443 are open:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
curl -fsS https://portal.themoralcoalition.org/health
```

Caddy automatically obtains and renews a public TLS certificate when DNS/port access are correct. Do not use the VM's bare HTTP IP address as the permanent login URL; production portal cookies require HTTPS.

## 8. Stage, verify and cut over

Keep Render running while checking:

1. `/health` and public `/roles` over HTTPS.
2. Both shared login gates and separate personal user sign-ins.
3. Member-only task views and administrator tools.
4. Announcements, acknowledgment status, and admin-only resource access.
5. Google Sheets donation log and both Drive folders **after** Google authorization is configured.
6. Email delivery links use the new `PUBLIC_BASE_URL` and aren't sent from two hosts simultaneously.
7. Database read/write against the existing Neon project, while preserving records.

Before switching live Wix links, confirm a working rollback path, and do **not** start separate background email workers on two instances simultaneously. Keep only one production Node replica. Never delete Neon data or terminate the current Render service during initial setup.

Sources: Oracle Always Free documentation, Oracle instance and Cloud Shell instructions, NodeSource Node 24 Debian/Ubuntu installer, Caddy official installation and automatic HTTPS documentation.

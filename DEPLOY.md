# Deploy runbook — homelab-dashboard

Same pattern as the vaultview stack: source synced to
`/mnt/docker/stacks/homelab-dashboard`, built on the server, managed by Dockge.

## Sync method

```sh
# from the repo root (Windows) — git archive of HEAD, extracted on the server
git archive --format=tar HEAD | ssh homelab@homelab.local \
  "sudo mkdir -p /mnt/docker/stacks/homelab-dashboard && sudo tar -xf - -C /mnt/docker/stacks/homelab-dashboard"
```

> ⚠️ `git archive` from this Windows checkout emits CRLF line endings, so
> `diff <(git show HEAD:file)` against the server copy will show false
> mismatches. Verify **content**, not hashes/whitespace.

## First boot (one-time)

1. **Secrets env** — on the server, create `/mnt/docker/stacks/homelab-dashboard/.env`:

   ```sh
   # generate locally: npm run hash-password -- 'your-password'
   # then DOUBLE every '$' before pasting (see below)
   ADMIN_PASSWORD_HASH=$$2b$$12$$…
   SESSION_SECRET=<long random string>
   # OIDC_ALLOWED_USERS=<your-oidc-sub>   # optional, see README "Single sign-on (OIDC)"
   ```

   `ADMIN_PASSWORD_HASH` signs in only until a password is changed in Settings;
   from then on the stored hash (in `data/auth.json`) is the only one that
   works. Forgotten it? Set `adminPasswordHash` to `""` in `data/auth.json` (keep
   `"v": 2`) and restart; the `.env` hash signs in again.

   **Escape every `$` as `$$`.** Compose expands `$` sequences while parsing
   `.env`, so a raw bcrypt hash arrives at the container truncated (60 chars →
   38) and *every login fails even with the correct password* — with no error
   in the logs, because a short hash is simply a hash that never matches.
   This bit us on 2026-07-30. It applies whether the value is referenced via
   `env_file` or `${...}` in `environment:`; the mangling is in the dotenv layer.

   Escape an already-pasted raw hash in place:

   ```sh
   sudo sed -i.bak '/^ADMIN_PASSWORD_HASH=/ s/\$/$$/g' .env
   ```

   Verify the container actually received all 60 characters:

   ```sh
   sudo docker exec --user node homelab-dashboard \
     sh -c 'printf %s "$ADMIN_PASSWORD_HASH" | wc -c'   # must print 60
   ```

   A `.env` edit does NOT reach a running container — recreate it:
   `sudo docker compose up -d --force-recreate dashboard`

   Create the data folder before the first `docker compose up`, or Docker
   makes it root-owned and Settings saves fail:

   ```sh
   mkdir -p data && sudo chown 1000:1000 data
   ```

2. **Widget config** — `data/config.json` is gitignored (holds API keys).
   Ship it out-of-band:

   ```sh
   scp data/config.json homelab@homelab.local:/tmp/hd-config.json
   ssh homelab@homelab.local "sudo mkdir -p /mnt/docker/stacks/homelab-dashboard/data \
     && sudo mv /tmp/hd-config.json /mnt/docker/stacks/homelab-dashboard/data/config.json \
     && sudo chown -R 1000:1000 /mnt/docker/stacks/homelab-dashboard/data \
     && sudo chmod 600 /mnt/docker/stacks/homelab-dashboard/data/config.json"
   ```

   The app reloads the file whenever its modification time differs from the one it cached, so a
   copy is picked up without a restart, even with preserved times (`scp -p`). It would be missed
   only if the copy's modification time were exactly equal to the cached one.

   Every save first copies the previous `data/config.json` to `data/config.json.bak` (0600). If
   `config.json` is ever blank or holds only `{}`, saves are refused until it is restored with
   `cp data/config.json.bak data/config.json` (no restart needed). Restore it, do not delete it:
   a deleted file counts as a fresh install, and later saves replace the copy. For a deliberate
   fresh start, remove both files.

   The sign-out counter lives in `data/auth.json`, a separate file this copy never touches, and the
   app uses the higher of that value and the config's. So the copy cannot sign anyone back in,
   whatever `system.sessionEpoch` the PC file holds. Do not copy or delete `auth.json`: after a delete
   the next start re-seeds the counter and the password from the config's copy.

   Deploy this version (a container restart) before the next config copy: the first start copies the
   server's counter and password hash into `auth.json` (marked `"v": 2`), and until that has run a
   copied config with a lower counter still signs old sessions back in, and its
   `system.adminPasswordHash` still replaces the server's password.

   Once `auth.json` has `"v": 2`, a copied config's `adminPasswordHash` is ignored: the password
   set in Settings stays in force. Settings still mirrors it into the config file, so a rollback to
   the previous image keeps the new password. To reset a forgotten one, set `adminPasswordHash`
   to `""` in `auth.json` (keep `"v": 2`) and restart. Check that the file is still valid JSON after
   the edit: a file the server cannot read is ignored, so the older password in `config.json` applies
   instead (the container log names the unreadable file once).

   After a rollback to an older image, a password changed there is only in the config. Before
   upgrading again, remove `"v": 2` from `data/auth.json` so the next start copies the config's
   password in; otherwise the password from before the rollback returns.

   (uid 1000 = the `node` user in the container; the data dir must stay
   writable or Settings saves will fail.)

3. **Build & start**:

   ```sh
   ssh homelab@homelab.local "cd /mnt/docker/stacks/homelab-dashboard \
     && sudo docker compose build && sudo docker compose up -d"
   ```

4. Open http://homelab.local:3005 — log in with the admin password. Add an NPM
   access-list-protected proxy host if exposing beyond the LAN.

## Updates

```sh
git archive --format=tar HEAD | ssh homelab@homelab.local \
  "sudo tar -xf - -C /mnt/docker/stacks/homelab-dashboard"
ssh homelab@homelab.local "cd /mnt/docker/stacks/homelab-dashboard \
  && sudo docker compose build && sudo docker compose up -d"
```

`.env` and `data/` are never in the archive, so updates don't clobber them.

The container change log lives in `data/history/changes-YYYY-MM-DD.jsonl` (30 days) and `changes-baseline.json`. Safe to delete both: the next tick reseeds and Home counts from then on. `data/kiosk-list.json` is the wall's shared shopping list (13 items at most, plus a short add history); deleting it empties the list. `data/attention-first-seen.json` holds when each attention item was first seen, so ages on Home survive a restart; safe to delete, ages then restart from the next check.

## Gotchas

- **Port**: 3005. Homepage (3001) was retired on 2026-11-12 and its service is
  gone from the homelab stack; keep the `3005:3000` mapping.
- **Login disabled?** Only when `ADMIN_PASSWORD_HASH` is missing/empty in `.env` AND
  no password is stored in Settings — production refuses all logins rather than
  running open.
- **qBittorrent widget** works only in prod (its WebUI whitelists the docker
  subnet; auth is bypassed from the container, and the old admin password no
  longer works from the LAN).
- **Icons** load client-side from jsdelivr (selfh.st pack); with no internet the
  tiles fall back to letter monograms — harmless.
- **Socket proxy scopes**: `EXEC` stays 0. Creating containers needs
  `POST=1` + `IMAGES=1` (pull) + `CONTAINERS=1` — all already set in compose.
- The stack shows up in Dockge automatically (it lives under
  `/mnt/docker/stacks/`); use Dockge for compose edits, this app for one-off
  containers.

## GPU telemetry (`/gpu` route)

Enabled 2026-07-30. The `dashboard` service runs under `runtime: nvidia` with
`NVIDIA_DRIVER_CAPABILITIES=utility`, which grants `nvidia-smi`/NVML only — no
CUDA and no video encode, since the page only reads counters. This needs no
extra Docker socket-proxy scope: the collector spawns `nvidia-smi` inside this
container rather than exec-ing into another, so `EXEC` stays `0`.

Two hard requirements, both learned the hard way:

- **The image base must be glibc** (`node:22-slim`, not `-alpine`). The
  container toolkit injects the *host's* `nvidia-smi`, which is glibc-linked; on
  musl it fails with `exec /usr/bin/nvidia-smi: no such file or directory`.
- **The loaded kernel module must match the userspace libraries.** An in-place
  driver upgrade without a reboot breaks everything, including container
  creation, because the toolkit's CDI generator itself calls NVML.

### If GPU telemetry stops working

1. `nvidia-smi` on the host. `Failed to initialize NVML: Driver/library version
   mismatch` means the driver was upgraded without a reboot. Confirm with:

   ```sh
   cat /proc/driver/nvidia/version            # loaded module
   ls /usr/lib/x86_64-linux-gnu/libnvidia-ml.so.*   # installed libs
   ```

   If they disagree, `sudo reboot`. Nothing else fixes it — the running module
   cannot be swapped while the GPU is in use.
2. While mismatched, the dashboard container **will not start at all** (CDI spec
   generation fails). That is the expected failure, not a bug in this app.
3. Note that Jellyfin can keep transcoding through such a mismatch, because its
   bind-mounted driver libraries are the older inodes from before the upgrade.
   It loses hardware transcoding the moment that container restarts — and
   `watchtower` will eventually restart it. A working Jellyfin is not evidence
   that the driver is healthy.
4. The `/gpu` route diagnoses itself: each unavailable state names the specific
   next action (enable the runtime, reboot the host, and so on), so visiting the
   page is always safe and usually tells you the answer.

## Drive health / SMART (`/resources` DISK tab)

Enabled 2026-07-30. `smartctl` needs root **and** raw device nodes; this container
has neither (uid 1000, no `/dev/nvme*`). Rather than hand a web-facing container
`CAP_SYS_RAWIO` and raw disk ioctls, a host-side systemd timer publishes
smartctl's JSON and the dashboard reads the file.

**Install (one-time, host):**

```sh
scp scripts/host/nightwatch-smart.* homelab@homelab.local:/tmp/
ssh homelab@homelab.local '
  sudo install -m 0755 /dev/stdin /usr/local/bin/nightwatch-smart < <(tr -d "\r" < /tmp/nightwatch-smart.sh)
  sudo install -m 0644 /dev/stdin /etc/systemd/system/nightwatch-smart.service < <(tr -d "\r" < /tmp/nightwatch-smart.service)
  sudo install -m 0644 /dev/stdin /etc/systemd/system/nightwatch-smart.timer < <(tr -d "\r" < /tmp/nightwatch-smart.timer)
  sudo systemctl daemon-reload
  sudo systemctl enable --now nightwatch-smart.timer'
```

`tr -d "\r"` matters — the same CRLF caveat as `git archive`, and systemd will
refuse a unit file with carriage returns.

Output lands at `/var/lib/nightwatch/smart.json` (root-owned, world-readable) and
is read at `/host/rootfs/var/lib/nightwatch/smart.json`. That bind mount already
existed for host metrics, so **this needs no compose change, no `cap_add`, and no
`devices:` passthrough**.

**Removal:** `sudo systemctl disable --now nightwatch-smart.timer`. The card then
shows the collector as STALE and says which unit to check — it does not break.
If you remove the collector for good, the "Disk health data stopped arriving" card stays across deploys; to clear it, delete `data/attention-drive-baseline.json` on the server and restart.

### Notes

- The script passes `-n standby` so polling never spins up a sleeping disk.
  smartd uses the same flag. A standby drive renders as "standby · not woken"
  rather than as missing data.
- **smartctl's exit code is a bitmask, not a success flag.** Bit 6 (64) means
  "errors recorded in the error log" — exactly what this card exists to show.
  `/dev/nvme1n1` on this host exits `4` ("Read Self-test Log failed") while
  `smart_status.passed` is `true`. The script keeps the JSON regardless and
  `src/lib/smart.ts` decides from the payload.
- The script does **no** interpretation — it concatenates smartctl's JSON
  verbatim. Every threshold and judgement lives in `src/lib/smart.ts`, so
  changing the UI never means touching the host again.
- Live temperatures come from `/host/sys/class/hwmon` instead, which is instant
  rather than up to 5 minutes old. Thresholds outside 20–120 °C are discarded:
  hwmon reports unset limits as `65261850` m°C (65261 °C) on both NVMe drives.
- This host has **no ZFS, no Btrfs and no mdraid**. Those readouts are written
  against sysfs and will populate if a pool ever appears; until then the card
  says "not present", which is a fact, not a fault.

## Network monitor (`/networks`)

Added 2026-07-30. Interface throughput, docker-bridge breakdown and the host's
listening ports. **No compose change, no new capability, no new socket-proxy
scope** — everything comes from bind mounts that already existed.

| Data | Source |
|---|---|
| Interface counters (1 Hz, via the telemetry SSE) | `/host/proc/1/net/dev` |
| Link speed, operstate, MTU, MAC, bond slaves, bridge members | `/host/sys/class/net/<if>/` |
| Listening sockets | `/host/proc/1/net/{tcp,tcp6,udp,udp6}` |
| uid → username for host-owned ports | `/host/rootfs/etc/passwd` |
| Bridge → docker network name, published-port → container | docker socket-proxy (already permitted) |

### Notes

- **Always `/host/proc/1/net/…`, never `/host/proc/net/…`.** `/proc/net` is a
  symlink to `/proc/self/net` and `self` resolves in the *reading* process's
  network namespace, so the bind-mounted path returns the **container's** single
  `eth0` instead of the host's 30-odd interfaces. Pid 1 is host init, so its
  namespace is the host's. Same trap as `/proc/mounts` — see the drive-health
  notes. `getHostNetCounters()` already did this; the collector follows it.
- **Counters overlap by design and must never be summed.** One download crosses
  `enp4s0` → `bond0` → a `br-*` bridge → a `veth`, and appears in all four. The
  page encodes this in its ordering: only `uplink` is host throughput, the bond
  slave is labelled as the same packets, and the veths are collapsed behind a
  disclosure that says so. `InterfaceRole` in `src/lib/network-types.ts` is what
  enforces it.
- **Link speed is only trusted for physical interfaces.** sysfs reports `10000`
  for a veth and garbage for a bridge; a utilisation bar scaled to a fabricated
  10 GbE would render a saturated 1 GbE link as idle. Bridges and veths get
  `speedMbps: null` and no utilisation bar.
- **Utilisation uses the busier direction, not rx+tx.** Ethernet is full duplex:
  125 MB/s each way at once is 100 % both ways, not 200 % of anything.
- **Port → process is not available and is not guessed.** `/proc/net/tcp` gives a
  uid and a socket inode; resolving the inode to a pid needs `/proc/<pid>/fd`,
  which is `0500` and unreadable as uid 1000. Ports docker publishes are named
  from the daemon's port bindings; everything else shows the uid and reads
  "unattributed". No well-known-ports lookup table — that would be fabrication.
  Note this names the container *holding the binding*: the \*arr ports resolve to
  `gluetun`, which is the truth about who owns the socket.
- This host has **no `eth0`, no tailscale and no wireguard** despite what a
  generic bandwidth-monitor brief assumes. The role classifier handles them if
  they ever appear; the page renders what is actually there — `bond0` over
  `enp4s0`, `docker0`, seven `br-*` bridges and ~24 veths.

## Media worker

- It is its own stack (`services/media-worker/compose.yaml`), so a dashboard deploy never restarts it mid-encode.
- Copy `.env.example` to `.env` beside the compose file and fill the placeholders: `MEDIA_WORKER_TOKEN` (32+ characters, the same value goes into nightwatch Settings), `MEDIA_WORKER_BIND` (the server's LAN address), `PUID`, `PGID`, `TZ`.
- It publishes port 8091 on `MEDIA_WORKER_BIND` only. There is **no Nginx Proxy Manager route**, by design; never add one.

## Desk widget token (`/api/desk/glance`)

- `GET /api/desk/glance` is the read-only feed for the desktop widget. It uses a bearer token, not the login session.
- Set `system.deskToken` in `data/config.json` (shipped by scp, never git; placeholder `"deskToken": "REPLACE_ME"`), or the `DESK_TOKEN` env var as the fallback. The config value wins. At least 32 characters, and it must differ from `mcpToken`. There is no Settings UI for it. A change in `config.json` takes effect on the next request, with no restart; a `DESK_TOKEN` env change needs `docker compose up -d` (a recreate).
- `503 {"error":"Desk access is not turned on."}`: the token is unset, under 32 characters, or equal to the MCP token (one body for all three). `401 {"error":"unauthorized"}`: the header is missing or wrong. Every response is `Cache-Control: no-store`.
- The token travels in clear over plain LAN HTTP, as the MCP token does. The data is read-only.
- The glance also carries `weather` (today's numbers and the label only; no coordinates, humidity or wind) and `camera` (a boolean). Both fall back to `null`/`false` after about 1.5 s, so a slow upstream never slows the poll.

### Desk camera (`/api/desk/camera`)

- `GET /api/desk/camera` returns one door-camera still (`image/jpeg` or `image/png`, at most 1.5 MiB) for the widget. It takes no query or path input: the camera is `viewCamera` or the first door camera that the doorbell allowlist names; indoor cameras are unreachable.
- It is off until you set `"deskCamera": true` inside `system` in `data/config.json` (placeholder `"deskCamera": true`). It is read on every request, so toggling it needs no restart. It uses the same bearer as the glance. The picture is already open on the LAN through `/kiosk`, so the flag is an off switch, not secrecy.
- With the flag off, or desk access off, the response is the same `503` body as the glance. A bad bearer gives an empty `401`, no configured door camera an empty `404`, and any Home Assistant failure, oversize frame or other content type an empty `502`. One frame is cached for 5 s (failures too), so several clients cause at most one Home Assistant call per 5 s.
- A change to the `DESK_TOKEN` env var needs a container recreate (`docker compose up -d --force-recreate`), because the process reads env once at start. A `system.deskToken` change in `config.json` needs none.

## Orchestra, Hermes API and SSO secrets

An environment secret (`ORCHESTRA_TOKEN`, `ORCHESTRA_WRITE_TOKEN`, `HERMES_API_TOKEN`, `OIDC_CLIENT_SECRET`) is only sent to the host of its environment URL (`ORCHESTRA_URL`, `HERMES_API_URL`, `OIDC_ISSUER`).
If Settings saves a URL or issuer on another host, save the secret there too, or the service shows as not connected (for SSO, the sign-in button disappears).

`ORCHESTRA_WRITE_TOKEN` (or the Settings field "Control token") is a second, separate token for the lane Start, Stop and Restart controls. It must match the token in the service's write token file and differ from `ORCHESTRA_TOKEN`. Without it the lanes view is read-only and no control is shown; a signed-in full session is the only other requirement (no PIN per action). Clearing it in Settings turns the controls off again.

## Outside check (Home, Settings > Access)

Set a public address (for example `status.example.com`) in Settings > Access > Outside check, or `OUTSIDE_CHECK_HOST`. Blank means off: no row, no requests. Every 30 s the box resolves the name through public DNS (DNS over HTTPS), refuses any non-public answer, opens it once over HTTPS pinned to that address, follows no redirect, and reads only the headers. A reply carrying a `cf-ray` header proves the path through Cloudflare to the box; three failures in a row raise the Home alert. It cannot prove the site behind a Cloudflare Access login works (that reads as "could not check"), and a cached reply proves only the edge. The test stack reads `NW_OUTSIDE_FAKE` (only in `docker-compose.test.yml`) so captures need no internet.

## Rollback

```sh
# previous commit → re-archive and rebuild
git archive --format=tar HEAD~1 | ssh homelab@homelab.local \
  "sudo tar -xf - -C /mnt/docker/stacks/homelab-dashboard"
ssh homelab@homelab.local "cd /mnt/docker/stacks/homelab-dashboard \
  && sudo docker compose build && sudo docker compose up -d"
# nuclear: sudo docker compose down
```

Rolling back to a build from before the session epoch: every session the newer build issued keeps working and the epoch is ignored, so a password change made on the newer build no longer signs anyone out.

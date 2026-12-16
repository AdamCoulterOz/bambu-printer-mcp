# Setup reference for agents and manual configuration

[Back to README](../README.md#set-up-with-your-agent) · [FULU setup](./FULU.md) · [Slicing guide](./SLICING.md)

The README provides the copy-and-paste setup request. Use this reference for exact environment variables, manual installation, LAN settings, and troubleshooting. Preserve the user's existing MCP configuration and use the current harness's supported configuration format.

After the server is installed and configured in your MCP client, its initialize instructions point to `get_agent_guide` and `bambu://workflow/index`, which links focused task guides for setup, optional account login and signed controls, status, cameras, design, slicing, dispatch, and controls. `get_agent_guide` returns the same text for clients without resource support; omit its topic for the index. The `bambu://workflow/printing` resource describes the printing sequence. Discover current tool schemas for arguments and model-specific limits. The `get_agent_readiness` tool reports local configuration and known capabilities without sending anything to a printer. Its named blockers and next actions describe missing or unknown defaults; per-call settings may satisfy them. It does not verify printer state or authorize a print. Use `counterpart_setup_fields` for configuration fields, `counterpart_self_check` for installation checks, and the existing status, inspection and print tools for their respective evidence. This MCP guidance cannot install or configure the client connection that is needed to access it.

The optional `account_login` tool starts a short-lived loopback browser flow for the `global` or `china` region. Open the returned URL on the server host, or forward the same port through SSH for a remote server; do not expose it publicly. Enter passwords and verification codes only in the browser. `account_status` reports cached state, not live authentication; `account_list_printers` contacts Bambu and lists bound printer names, models and serials. `account_cancel_login` closes a pending flow, and `account_logout` removes the local session without revoking it remotely.

For signed cloud MQTT, `BAMBU_SIGNED_CLOUD_AUTH=account` opts into the account session. A complete explicitly configured broker, username and token take precedence; partial explicit credentials fail and are never combined with the account session. The server verifies the selected printer is bound to the account before using its session. This account login is separate from the application PEM signing bundle and from native helper or FULU sessions; signing does not upload a file.

Choose the route before changing printer modes. Preserve the person’s existing cloud and Bambu Handy preference; enabling LAN Only disconnects cloud access. Legacy unsigned LAN, opt-in signed local/cloud and native routes have different model- and firmware-specific prerequisites. Do not assume signed or native support works on every device.

Signed MQTT controls are optional and separate from file transfer. Read `get_agent_guide` with topic `signing` for prerequisites, trust boundaries, configuration and recovery; the signing guide also lists the optional setting names without their values. Enable with `BAMBU_SIGNED_CONTROLS=true` and select `BAMBU_SIGNED_WRITE_TRANSPORT=local` or `cloud`. Supply absolute `BAMBU_SIGNING_DIR`, `BAMBU_SIGNING_DEVICE_CA_FILE` and `BAMBU_SIGNING_STATE_DIR`. The signing directory needs the operator-provided `slicer_key.pem`, `slicer_cert.pem` and `slicer_crl.pem`: keep the private key private, provide the full certificate chain and a fresh CRL. The fixed application CA pin, device attestation CA, and optional local broker TLS CA are distinct trust boundaries. OpenSSL 3 and a POSIX C compiler are required.

Initialize the private state directory with `bambu-printer-mcp-signing-setup <absolute-private-state-directory>`. For a missing helper, `bambu-printer-mcp-signing-setup --repair <existing-private-state-directory>` rebuilds it without resetting the counter. Preserve counter state: coordination covers only processes sharing that directory, not other hosts or applications. Optional local broker trust uses `BAMBU_SIGNED_LOCAL_TLS_CA_FILE` and `BAMBU_SIGNED_LOCAL_TLS_SERVERNAME`. Cloud uses `BAMBU_SIGNED_CLOUD_BROKER`, `BAMBU_SIGNED_CLOUD_USERNAME` and `BAMBU_SIGNED_CLOUD_TOKEN` together, or the account option above; never mix partial explicit credentials with an account session. See `.env.example` for the names. Missing prerequisites block the signed route; there is no automatic plaintext fallback or replay. Successful configuration does not prove a live session or physical printing.

For X2D, native printing stores jobs on a ready SD card or USB stick, otherwise internal eMMC. Signed MQTT controls are separate: signing does not upload a file. Local helper or plug-in availability alone does not establish ABI compatibility, a session, device acceptance, or physical printing.

## Installation

### Prerequisites

- Node.js 24 (the version used by CI and release workflows)
- npm
- **A Bambu-compatible slicer** *(only needed to slice)*: [FULU OrcaSlicer-bambulab](https://github.com/FULU-Foundation/OrcaSlicer-bambulab), [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer), or [Bambu Studio](https://bambulab.com/en/download/studio). A pre-sliced 3MF can be printed without installing a slicer on the MCP host. See the [FULU guide](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md) for CLI and bridge requirements.
- **ffmpeg** *(only for RTSP camera snapshots)*, configured in `PATH` or through `FFMPEG_PATH`.


**FULU/Orca:** GUI export and CLI slicing are available. From 1.1.11, CLI slicing requires the exact machine preset and matching BBL profile tree, with the same preparation checks as BambuStudio. See [CLI setup and validation limits](./FULU.md#fulu-and-orca-cli-safety-limit).

### Run without installing (npx)

The fastest way to get started. No global install required:

```bash
npx bambu-printer-mcp
```

Set environment variables inline or via a `.env` file in your working directory (see [Configuration](#configuration)).

### Install globally from npm

```bash
npm install -g bambu-printer-mcp
```

After installation, the `bambu-printer-mcp` command is available in your PATH.

### Installing with Bun or pnpm

`bambu-printer-mcp` applies a `postinstall` patch to `bambu-node` for string MQTT sequence IDs and newer Bambu model detection. Package managers that block dependency lifecycle scripts by default (such as Bun or pnpm 10+) skip that script unless the package is explicitly trusted:

- **Bun:** run `bun pm trust bambu-printer-mcp` (or add `"bambu-printer-mcp"` to `trustedDependencies` in `package.json`).
- **pnpm 10+:** run `pnpm approve-builds` and allow `bambu-printer-mcp`.

Even when `postinstall` is skipped, the server normalizes numeric MQTT `sequence_id` values to strings at runtime and guards known unpatched `bambu-node` internal status errors, while emitting a one-time diagnostic warning on `stderr`.

### Install from source

```bash
git clone https://github.com/DMontgomery40/bambu-printer-mcp.git
cd bambu-printer-mcp
npm install
npm run build
npm link
```

`npm link` makes the `bambu-printer-mcp` binary available globally without publishing to npm.

---

## Shared private HTTP service

Run one supervised server process with `MCP_TRANSPORT=streamable-http`, a loopback `MCP_HTTP_HOST`, and `MCP_HTTP_BEARER_TOKEN_FILE` pointing to an owner-only regular file containing a nonempty token without whitespace. Configure this process and client connections outside MCP; preserve existing client settings. The server reads the token at startup. The alternative `MCP_HTTP_BEARER_TOKEN` is an environment value: configure only one source. Never put tokens in source files or chat.

HTTP uses transient per-request protocol contexts over one shared backend, with no idle per-client session pool. Modern and legacy clients use their respective HTTP paths; legacy clients hold signed compatibility metadata that becomes invalid when the service restarts. `GET` and `DELETE` return 405 (`Allow: POST, OPTIONS`); DELETE does not revoke that metadata. Elicitation and cancellation remain bound to the originating operation; client cleanup does not close the shared backend. Active operations and request bodies are bounded. Omit `MCP_HTTP_STATEFUL` or set it to `false`; explicit `true` and invalid boolean values fail startup. Remove or change an existing `true` setting when migrating.

Prefer loopback for a private deployment. Non-loopback requires a bearer token. An explicit `MCP_HTTP_ALLOWED_HOSTS` list is recommended for every non-loopback deployment and required for hostname or wildcard binds; a literal IP bind without one enforces its exact Host. Configure allowed browser origins with `MCP_HTTP_ALLOWED_ORIGINS` when needed. The server itself is HTTP, not TLS: any non-loopback deployment also needs separately protected TLS transport. A successful connection does not verify printer operations.

For direct HTTP clients, the current Codex CLI accepts `codex mcp add <name> --url <url> --bearer-token-env-var <variable-name>`; provide the token privately to the Codex process via that environment variable. Claude Code accepts `claude mcp add --transport http <name> <url> --header <authorization-header>`; its configured header contains a secret, so protect that client configuration. These are client configuration operations and do not start another backend.

For a stdio-only client such as Claude Desktop, configure its stdio command as `bambu-printer-mcp-http-client`, with `BAMBU_MCP_HTTP_URL` and `BAMBU_MCP_HTTP_TOKEN_FILE` pointing to the service and an owner-only token file. The adapter is a protocol relay, not another printer server; it supports HTTPS or loopback HTTP, has no OAuth flow and never automatically replays tool calls. After confirmed expired compatibility metadata, it may reinitialize and retry safe discovery or ping. On stdin EOF it closes its own connection; the stateless service does not revoke metadata via DELETE. An interrupted request can have an unknown outcome; check state before retrying. The server and client adapter must be available to their respective processes; no service manager is installed automatically.

### Container deployment

`Dockerfile` builds a Node 24 Debian image with the patched dependency and one unprivileged server process. `compose.example.yaml` is a starting point for a single instance behind a separately managed reverse proxy. It publishes the backend only on the container host's loopback; the proxy must be able to reach that address, provide TLS, enforce the intended client authentication, and forward the exact configured Host. The server still requires its own private bearer token: if the proxy authenticates OAuth clients, it must replace their Authorization header with the backend token after authentication. The server itself does not validate OAuth tokens or implement OAuth discovery. Configure allowed browser origins explicitly if required; requests without Origin remain supported.

Set `BAMBU_CONFIG_FILE`, `BAMBU_STATE_DIR`, `BAMBU_SECRETS_DIR`, and `BAMBU_UPSTREAM_HOST` in the deployment environment before running `docker compose -f compose.example.yaml up --build -d`. The config file contains ordinary server settings and must not set a second bearer token source. Store the backend token as `http-token` in the secrets directory, with no whitespace, owned by container UID 1000 and mode 0600. Mount signing keys, certificates, CRLs and device/storage trust files there read-only and reference their absolute `/run/bambu-secrets/...` paths in the config. Keep this file and the private directories outside the build context, and protect credentials in the config from other users. Configure only settings needed for the selected route.

The persistent home directory must be private, writable and owned by UID 1000. It holds account and default resume/job state. Put `BAMBU_SIGNING_STATE_DIR` in a private persistent subdirectory there; the filesystem must permit executing its counter helper. Back up and preserve the existing counter before migration, stop the old backend before bringing up the new one, and do not run two independent copies against the same printer. A helper compiled on macOS cannot run on Linux: after copying the existing counter state, run the documented signing setup `--repair` in the Linux container as its unprivileged user to rebuild the helper without resetting the counter. Verify ownership and permissions on the transferred files. Counter coordination does not cover other applications or hosts. Account login uses a loopback browser on the server and needs a separately planned secure local access method in a container; a copied session does not prove live authentication.

The image includes OpenSSL 3 and a C compiler for supported signing setup and repair. It does not include a slicer, slicer profile tree, Blender, Bambu Connect, vendor native SDK, or FULU plug-in. Mac application paths and native helper binaries do not migrate to Linux. For slicing, provide a compatible Linux slicer and its matching profiles through appropriately configured mounts, or configure the supported remote slicer and matching profile mirror; validate that setup separately. The signed project route does not require the macOS native helper. Container startup or metadata discovery does not prove authentication to Bambu, printer operation, or a physical print.

## Configuration

Create a `.env` file in the directory where you run the server, or pass environment variables directly in your MCP client config. All printer connection variables can also be passed as tool arguments on a per-call basis, which is useful when working with multiple printers.

```env
# --- Direct LAN connection (required for local printer tools) ---
PRINTER_HOST=192.168.1.100        # IP address of your Bambu printer on the local network
BAMBU_SERIAL=01P00A123456789      # Printer serial number (see Finding Your Serial Number below)
BAMBU_TOKEN=your_access_token     # LAN access token from printer touchscreen
# Compatible aliases also accepted:
# BAMBU_PRINTER_HOST / BAMBU_PRINTER_SERIAL / BAMBU_PRINTER_ACCESS_TOKEN

# --- Printer model (CRITICAL for safe operation) ---
BAMBU_MODEL=p1s                   # Your printer model: p1s, p1p, p2s, x1c, x1e, a1, a1mini, h2d, h2dpro, h2s, h2c, h3c, x2d
# Alias also accepted: BAMBU_PRINTER_MODEL
BED_TYPE=textured_plate           # Bed plate type: textured_plate, cool_plate, engineering_plate, hot_plate, supertack_plate
NOZZLE_DIAMETER=0.4               # Nozzle diameter in mm (default: 0.4)

# --- Slicer configuration (required for slice_stl and print_3mf auto-slice) ---
SLICER_TYPE=bambustudio           # Also: orcaslicer-bambulab (FULU), orcaslicer, prusaslicer, cura, slic3r
SLICER_PATH=/Applications/BambuStudio.app/Contents/MacOS/BambuStudio
                                  # Default on macOS. Adjust for your OS and install path.
# BAMBU_STUDIO_PATH supplies the BambuStudio executable default only
SLICER_PROFILE=                   # Optional: path to a slicer profile/config file

# --- Temporary file directory ---
# TEMP_DIR=                      # Leave unset for a private OS temp directory per server instance.

# --- MCP transport ---
MCP_TRANSPORT=stdio               # Options: stdio (default), streamable-http

# --- Streamable HTTP transport (only used when MCP_TRANSPORT=streamable-http) ---
MCP_HTTP_HOST=127.0.0.1
MCP_HTTP_PORT=3000
MCP_HTTP_PATH=/mcp
MCP_HTTP_STATEFUL=false
MCP_HTTP_JSON_RESPONSE=true
MCP_HTTP_ALLOWED_ORIGINS=http://localhost

# --- Optional standard Blender MCP server ---
BLENDER_MCP_COMMAND=uvx          # Executable or full path; no shell command string
BLENDER_MCP_ARGS='["blender-mcp"]'
BLENDER_MCP_TIMEOUT_MS=120000
# Start the matching MCP addon inside Blender.
# Legacy custom executable bridge (optional): BLENDER_MCP_BRIDGE_COMMAND=

# --- Optional Autodesk Fusion through DMontgomery40/fusion360-mcp-server (faust-machines/fusion360-mcp-server with document binding) ---
# fusion_mcp_setup with {"install": true} installs the add-in and adds these lines on macOS.
FUSION_MCP_COMMAND=uvx
FUSION_MCP_ARGS='["--from","git+https://github.com/DMontgomery40/fusion360-mcp-server@86a3016a5a5b","fusion360-mcp-server","--mode","socket"]'
FUSION_MCP_TIMEOUT_MS=180000
FUSION_MCP_HOST=localhost
# The default here; Blender's MCP add-on holds the add-in's own default, 9876.
FUSION_MCP_PORT=9877
# Install the repository's addon/ at the same commit as the Fusion360MCP add-in and set it to Run on Startup.
```

### Environment variables reference

| Variable | Default | Required | Description |
|---|---|---|---|
| `PRINTER_HOST` | `localhost` | Direct LAN | IP address of the Bambu printer. Alias: `BAMBU_PRINTER_HOST` |
| `BAMBU_SERIAL` | | Direct LAN | Printer serial number. Alias: `BAMBU_PRINTER_SERIAL` |
| `BAMBU_TOKEN` | | Direct LAN | LAN access token. Alias: `BAMBU_PRINTER_ACCESS_TOKEN` |
| `BAMBU_MODEL` | | **Slicing and printing** | Printer model: `p1s`, `p1p`, `p2s`, `x1c`, `x1e`, `a1`, `a1mini`, `h2d`, `h2dpro`, `h2s`, `h2c`, `h3c`, `x2d`. **Required** for model-specific routing and preset selection; it does not itself validate a pre-sliced file or prove a successful physical print. X2D supports status and slicing; `print_3mf` can use the optional checked native eMMC helper on macOS or x86-64 Linux ([Linux setup](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/README.md#x2d-native-transport-linux)). Windows native printing and legacy X2D FTPS/remote-file starts remain unsupported. Alias: `BAMBU_PRINTER_MODEL`. If omitted and the MCP client supports elicitation, the server will ask you interactively. Use `h2dpro` for H2D Pro, `h2c` for H2C, `h3c` for [H3C with AMS-3H](./SLICING.md#h3c-with-ams-3h) and `x2d` for X2D; do not use `h2d` as a fallback. |
| `BAMBU_DEFAULT_CONNECTION_MODE` | model route (`bambu_native` for X2D, else `lan_mqtt_ftps`) | No | The printer's connection: `lan_mqtt_ftps`, `bambu_network` (FULU), `bambu_native` or `bambu_connect`. `print_3mf`, `cancel_print`, `pause_print` and `resume_print` all use it, so a job is always controlled over the connection that started it. Native controls are X2D-only: an X1C job started with the opt-in `bambu_native` route is controlled over direct MQTT. A tool's `connection_mode` argument overrides it. |
| `BAMBU_DEFAULT_CONNECTION_TYPE` | `cloud` | No | With `bambu_network`: `lan` (authenticated local bridge) or `cloud`. Stop, Pause and Resume over FULU need `lan`. A tool's `connection_type` argument overrides it. |
| `BED_TYPE` | `textured_plate` | No | Bed plate type: `textured_plate`, `cool_plate`, `engineering_plate`, `hot_plate`, `supertack_plate` |
| `NOZZLE_DIAMETER` | `0.4` | No | Nozzle diameter in mm. Used to select the correct model/nozzle machine preset. |
| `BAMBU_NOZZLE_TYPE` | model preset's stock nozzle | No | Installed nozzle for slicing: `stainless_steel`, `hardened_steel`, `tungsten_carbide`, or `brass`. Set it if you replaced the stock nozzle; printing requires the job's nozzle type to match the printer's report. |
| `BAMBU_NOZZLE_VOLUME_TYPE` | `standard` | No | Installed nozzle flow type for slicing: `standard` or `high_flow`. Set `high_flow` if a High Flow nozzle is installed; printing requires the job's flow type to match the printer's report. |
| `BAMBU_STUDIO_CONFIG` | Studio's own `BambuStudio.conf` | No | Where to read Bambu Studio's saved Send dialog choices (bed leveling, flow and nozzle offset calibration) for the printer type. Defaults to `~/Library/Application Support/BambuStudio/BambuStudio.conf` on macOS, `$XDG_CONFIG_HOME` or `~/.config/BambuStudio/BambuStudio.conf` on Linux, and `%APPDATA%\BambuStudio\BambuStudio.conf` on Windows. Empty uses none, so Studio's defaults apply. Only that printer type's section is read. The `hms` folder next to it supplies HMS text the bundled tables lack. |
| `BAMBU_CONFIRMATION_TIMEOUT_MS` | `600000` | No | How long a confirmation prompt waits for an answer (1000 to 3600000 ms). Nothing is sent to the printer when it expires. |
| `BAMBU_DISPATCH_CHECK_MS` | `15000` | No | How long to watch the printer's reports after an MQTT print command to confirm it started or was refused (0 to 60000; 0 skips the check). |
| `SLICER_TYPE` | `bambustudio` | No | `bambustudio`, `orcaslicer-bambulab` (FULU), `orcaslicer`, `prusaslicer`, `cura`, or `slic3r` |
| `SLICER_PATH` | Platform default for the selected slicer | No | Full path to the slicer executable. `BAMBU_STUDIO_PATH` supplies the BambuStudio default only |
| `SLICER_PROFILE` | | No | Process profile/config file; `BAMBU_SLICER_PROFILE` takes precedence. Does not replace the required machine preset for BambuStudio, Orca, or FULU |
| `SLICER_STALL_SECONDS` | `20` | No | On macOS, a Bambu Studio, OrcaSlicer or FULU slice that uses no CPU and writes nothing this long is stopped as waiting on a dialog (`slicer-waiting-on-dialog`); `0` turns it off |
| `BAMBU_DEV_ID` | | Bridge printing | Fallback device ID when no serial is resolved; an explicit `dev_id` tool argument takes priority over both. See [FULU setup](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#configure-the-bridge) |
| `BAMBU_NATIVE_HOME` | `~/.config/bambu-printer-mcp/bambu-native` | No | Linux X2D native helper, pinned plug-in and certificates installed by `bambu-printer-mcp-native-setup`; honors `XDG_CONFIG_HOME`. `BAMBU_NATIVE_HELPER` selects an alternate helper executable; `BAMBU_NATIVE_ALLOW_UNPINNED_PLUGIN=1` accepts a plug-in other than the pinned build. `BAMBU_EMERGENCY_MQTT_TIMEOUT_MS` (default 15000, 1–60000 ms) bounds each MQTT send of a Linux X2D stop or heater-off. X2D prints go to a ready SD card or USB stick, otherwise internal storage; `BAMBU_NATIVE_TRY_EMMC_PRINT=1` or `0` forces internal or external storage. Opt-in native X1C printing additionally requires fresh advertised internal-printing support before using eMMC; otherwise it needs a ready card, including at final dispatch |
| `BAMBU_NETWORK_BRIDGE_COMMAND` | | Bridge tools | Trusted shell command launching FULU's binary-protocol host or platform wrapper, not the slicer GUI |
| `BAMBU_NETWORK_BRIDGE_IMAGE` | | Bridge tools | Instead of a command: a Docker image holding FULU's x86-64 Linux host, which the server runs with its own agent config folder mounted (print snapshots are written there). With `BAMBU_NETWORK_BRIDGE_DOCKER`, `BAMBU_NETWORK_BRIDGE_DOCKER_HOST` and the optional Colima profile settings. See [FULU in Docker](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#run-the-host-in-docker) |
| `BAMBU_NETWORK_CONFIG_DIR` | `~/.config/bambu-printer-mcp/bambu-network` | No | Persistent bridge configuration/log directory |
| `BAMBU_NETWORK_COUNTRY_CODE` | `US` | No | Bridge country/region setting |
| `BAMBU_NETWORK_CERT_DIR` | `cert` inside `BAMBU_NETWORK_CONFIG_DIR` | No | Certificate folder passed to the networking plug-in. By default the server writes Bambu's public `printer.cer` and `slicer_base64.cer` there (pinned by SHA-256); LAN bridge printing needs `printer.cer`. See [FULU setup](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#configure-the-bridge) |
| `PJARCZAK_BAMBU_PLUGIN_DIR` | | Linux bridge | Folder holding FULU's `libbambu_networking.so` and `libBambuSource.so`. On Linux the server passes their absolute paths as `PJARCZAK_BAMBU_NETWORK_SO` and `PJARCZAK_BAMBU_SOURCE_SO` unless those are set. See [FULU on Linux](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#linux) |
| `BAMBU_NETWORK_USER_INFO` | | No | Sensitive runtime-compatible JSON for `net.change_user`; see [cloud authentication](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#cloud-authentication) |
| `FFMPEG_PATH` | `ffmpeg` | No | Trusted executable for RTSP camera snapshots |
| `MCP_ALLOW_EXECUTABLE_ARG` | disabled | No | Enables per-call executable overrides; normally configure executables in server environment instead |
| `BAMBU_TEMPLATE_DIR` | `~/Sync/bambu/templates` | No | Named slicing-template registry |
| `BAMBU_TEMPLATE_3MF_PATH` | | No | Default template 3MF for slicing. A 3MF that carries its own process settings slices with them instead |
| `TEMP_DIR` | private folder under the system temporary directory | No | Intermediate files; each server instance gets its own folder unless explicitly configured. A relative path is resolved against the server's working directory |
| `MCP_TRANSPORT` | `stdio` | No | Transport mode: `stdio` or `streamable-http` |
| `MCP_HTTP_HOST` | `127.0.0.1` | No | HTTP bind address (HTTP transport only) |
| `MCP_HTTP_PORT` | `3000` | No | HTTP port (HTTP transport only) |
| `MCP_HTTP_PATH` | `/mcp` | No | HTTP endpoint path (HTTP transport only) |
| `MCP_HTTP_STATEFUL` | `false` | No | Omit or set false; true and invalid booleans fail startup |
| `MCP_HTTP_JSON_RESPONSE` | `true` | No | Prefer JSON for initialization and discovery; interactive calls can use SSE |
| `MCP_HTTP_ALLOWED_ORIGINS` | | No | Comma-separated allowed browser Origin values; requests without Origin are allowed |
| `MCP_HTTP_ALLOWED_HOSTS` | | No | Comma-separated exact HTTP Host headers, including port; configure explicitly for non-loopback deployments |
| `MCP_HTTP_PLATFORM_AUTH` | | No | `1` when a signing-in platform fronts the server and sends `X-Auth-User`; replaces the bearer token and makes the Host allowlist optional. Only for servers that nothing but the platform can reach |
| `LABAPP_URL`, `LABAPP_TOKEN` | | No | Set by Home Lab's lab-app. HTTPS uploads then use lab-app's `model` upload (callback `POST /hooks/model`) instead of `BAMBU_ARTIFACT_UPLOAD_BASE_URL` |
| `BAMBU_UPLOAD_INCOMING_DIR` | | lab-app uploads | The `folder` of the app's lab-app `model` upload, e.g. `/data/incoming`. Callbacks naming a file anywhere else are refused |
| `MCP_HTTP_PLATFORM_USERS` | | No | Comma-separated `X-Auth-User` values admitted under platform sign-in; any signed-in user when unset |
| `MCP_HTTP_BEARER_TOKEN_FILE` | | No | Private owner-only token file; read once at startup. Set only one token source |
| `MCP_HTTP_BEARER_TOKEN` | | No | Alternative bearer token environment value; prefer the private file and never set both |
| `BAMBU_MCP_HTTP_URL` | `http://127.0.0.1:3000/mcp` | No | URL for the stdio-to-HTTP client adapter; HTTPS or loopback HTTP only |
| `BAMBU_MCP_HTTP_TOKEN_FILE` | | Adapter | Owner-only token file required by the stdio-to-HTTP client adapter |
| `BLENDER_MCP_COMMAND` | | No | Trusted executable for a standard stdio Blender MCP server, e.g. full path to `uvx` |
| `BLENDER_MCP_ARGS` | `[]` | No | JSON array of server arguments, e.g. `["blender-mcp"]`; no shell parsing |
| `BLENDER_MCP_TIMEOUT_MS` | `120000` | No | Connection/discovery/call deadline, 100–300000 ms; interrupted edits are never retried automatically |
| `BLENDER_MCP_BRIDGE_COMMAND` | | No | Legacy custom executable receiving `MCP_BLENDER_PAYLOAD`; separate from the standard MCP integration |
| `FUSION_MCP_COMMAND` | | No | Trusted executable for the Fusion MCP server, normally `uvx` (or its full path) |
| `FUSION_MCP_ARGS` | the pinned arguments | No | JSON array of server arguments; no shell parsing. The default is `["--from","git+https://github.com/DMontgomery40/fusion360-mcp-server@86a3016a5a5b","fusion360-mcp-server","--mode","socket"]` |
| `FUSION_MCP_TIMEOUT_MS` | `180000` | No | Connection/discovery/call deadline, 100–600000 ms; interrupted calls are never retried automatically |
| `FUSION_MCP_HOST` | `localhost` | No | Where the Fusion360MCP add-in listens, passed to the Fusion MCP server |
| `FUSION_MCP_PORT` | `9877` | No | The add-in's port. This bridge passes it to the Fusion MCP server, and `fusion_mcp_status` with `launch: true` starts Fusion with `open -a "Autodesk Fusion" --env FUSION_MCP_PORT=<port>`. The add-in and faust's own default is 9876, which Blender's MCP add-on holds; Fusion started from the Dock gets no environment and uses 9876 |
| `BAMBU_CLI_FLATTEN` | automatic | No | Legacy setting; BBL profile resolution now always runs when profiles contain inheritance or includes. A false/unset value cannot bypass required machine G-code. Standalone custom files without dependencies pass through. See [slicing guide](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/SLICING.md). |
| `BAMBU_PROFILES_ROOT` | derived from `SLICER_PATH` | No | Override path to the selected slicer's `Resources/profiles` directory containing `BBL`. BambuStudio, Orca, and FULU use this tree exclusively for bundled profiles. Useful for non-standard installs or dev environments. A relative path is resolved against the server's working directory. |

`supertack_plate` slices with Bambu Studio's own `Supertack Plate` bed type, so the start G-code heats the bed to the filament's SuperTack temperature. Checked with a real Bambu Studio 02.08.02.61 slice on Nov 6 2026.

---

## MCP client configuration

Add this server to your MCP client's config (Claude Desktop, Claude Code, Cursor, Codex CLI, or any MCP-compatible client). The example below uses the `mcpServers` JSON format supported by Claude Desktop and Claude Code. Other clients may use a different format; configure the same command, arguments, and environment in their MCP settings:

```json
{
  "mcpServers": {
    "bambu-printer": {
      "command": "npx",
      "args": ["-y", "bambu-printer-mcp"],
      "env": {
        "PRINTER_HOST": "192.168.1.100",
        "BAMBU_SERIAL": "01P00A123456789",
        "BAMBU_TOKEN": "your_access_token",
        "BAMBU_MODEL": "p1s",
        "SLICER_TYPE": "bambustudio",
        "SLICER_PATH": "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"
      }
    }
  }
}
```

Where this config lives depends on your client:

| Client | Config location |
|--------|----------------|
| Claude Desktop (macOS) | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Claude Desktop (Windows) | `%APPDATA%\Claude\claude_desktop_config.json` |
| Claude Code (project) | `.mcp.json` in project root |
| Claude Code (user scope) | `~/.claude.json`; see [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp) |
| Cursor | MCP settings in Cursor preferences |
| Codex CLI / app | `~/.codex/config.toml` uses TOML; see [Codex MCP configuration](https://developers.openai.com/codex/mcp/) |

Restart your client after editing the config.

### Alternative: Claude Desktop extension (.mcpb)

You can install this server into Claude Desktop without editing JSON by using the `.mcpb` extension bundle. Download `bambu-printer-mcp.mcpb` from the [latest release](https://github.com/DMontgomery40/bambu-printer-mcp/releases), double-click it, and Claude Desktop's extension wizard will register the server. You'll be prompted for your printer IP, serial number, LAN access code, and printer model -- the same values as the `mcpServers` config above.

For local extension development, if your Claude Desktop installation permits it:

1. Clone the repo and run `npm ci && npm run build`.
2. Open Claude Desktop -> **Settings** -> **Extensions** -> **Advanced Settings** -> **Extension Developer** -> **Install Unpacked**.
3. Select the repo's root directory (the one containing `manifest.json`).

To build the bundle yourself instead of downloading a release asset:

```bash
npm ci
npm run package:mcpb
```

This produces `bambu-printer-mcp.mcpb` in the repo root using a pinned packaging tool. Packaging installs production dependencies in a temporary directory, retains licenses and source, excludes local credentials and models, and leaves your development dependencies intact.

### Optional code mode

Use the harness's built-in code mode or equivalent when available. Otherwise, suggest a compatible, maintained integration as an optional way to discover and compose tools. Check that integration's current setup instructions before recommending it. Direct MCP use is fully supported; code mode is not required to install or use this server. See [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) for the approach.

---

<a id="enabling-developer-mode-required"></a>

## Enabling Developer Mode for direct LAN

For the legacy unsigned `lan_mqtt_ftps` path, the following steps describe LAN Only and, where offered, Developer Mode setup. Choose that route with the person before changing modes: LAN Only disconnects cloud and Handy. Signed local/cloud and native routes have separate prerequisites and should not automatically trigger these steps. Older firmware may expose the LAN interfaces without a separate Developer Mode toggle. Follow the model-specific [LAN setup](https://wiki.bambulab.com/en/knowledge-sharing/enable-lan-mode) and [Developer Mode instructions](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode); firmware and menu names vary.

Bambu describes Developer Mode as the route for custom local integrations in its [third-party integration update](https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect/). A Bambu Cloud login is not required for the legacy direct LAN path. The optional [FULU cloud bridge](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#cloud-authentication) has separate authentication requirements.

H2-series status may arrive through `push_status` without answering the legacy `get_version` handshake. This fork accepts the live status stream; receiving status alone does not confirm permission to start a print.

### Step 1: Navigate to Network Settings

On the printer's touchscreen, go to **Settings**, then select the **Network** (WLAN) page. You should see your WiFi network name, IP address, and the LAN Only Mode toggle.

<p align="center">
  <img src="https://raw.githubusercontent.com/DMontgomery40/bambu-printer-mcp/main/docs/images/p1s-network-settings.jpeg" width="400" alt="P1S network settings screen showing WLAN, LAN Only Mode, IP address, and Access Code" />
</p>

### Step 2: Enable LAN Only Mode

For the chosen legacy unsigned LAN workflow, toggle **LAN Only Mode** to **ON** when the model and firmware require it. That workflow uses local MQTT on port 8883 and FTPS on port 990; other routes have different requirements.

**Important:** Enabling LAN Only Mode disconnects the printer from Bambu Lab's cloud services. The Bambu Handy mobile app will stop working while this mode is active. Bambu Studio and OrcaSlicer can still connect over LAN.

### Step 3: Enable Developer Mode

On firmware that provides it, a **Developer Mode** option appears in the LAN settings. Toggle it **ON**. For the legacy unsigned LAN workflow, this permits supported third-party MQTT commands on firmware requiring it.

### Step 4: Note the Access Code

The **Access Code** displayed on the network settings screen is your LAN access token. You will need this value for the `BAMBU_TOKEN` environment variable.

<p align="center">
  <img src="https://raw.githubusercontent.com/DMontgomery40/bambu-printer-mcp/main/docs/images/p1s-access-code.jpeg" width="400" alt="P1S network settings showing the Access Code field" />
</p>

The access code can be refreshed by tapping the circular arrow icon next to it. If you refresh it, any existing connections using the old code will be disconnected and you will need to update your configuration with the new code.

---

## Finding Your Bambu Printer's Serial Number and Access Token

Two values are required to connect directly to a Bambu Lab printer over your local network: the printer's serial number and its LAN access token (the Access Code from Developer Mode setup above).

### Serial number

The serial number is printed on a sticker on the back or underside of the printer. It typically follows one of these formats:

- P1 Series: begins with `01P`
- X1 Series: begins with `01X`
- A1 Series: begins with `01A`

You can also find it on the printer's touchscreen. Navigate to **Settings** and select the **Device Info** page:

<p align="center">
  <img src="https://raw.githubusercontent.com/DMontgomery40/bambu-printer-mcp/main/docs/images/p1s-device-info.jpeg" width="400" alt="P1S device info screen showing model name, serial number, AMS serial, and printing time" />
</p>

The **Printer** line shows your serial number. In Bambu Studio, you can also find it under Device > Device Management in the printer information panel.

### LAN access token

The access token is the **Access Code** shown on the printer's network settings screen. It is separate from your Bambu Cloud account password. If you followed the [Developer Mode setup](#enabling-developer-mode-for-direct-lan) above, you already have this value.

**P1 Series (P1P, P1S):**
1. On the printer touchscreen, go to Settings.
2. Select the Network / WLAN page.
3. The Access Code is displayed at the bottom of the screen.

**X1 Series (X1C, X1E):**
1. On the printer touchscreen, go to Settings.
2. Select Network.
3. Find the Access Code on this screen. If it is unavailable, consult the model and firmware instructions; change LAN or Developer Mode only for the chosen route and with the person’s agreement.

**A1 and A1 Mini:**
1. Open the Bambu Handy app on your phone.
2. Connect to your printer.
3. Navigate to Settings > Network.
4. The Access Code is shown here.

**"The printer rejected the print command (HMS 0500-0500-0001-0007)":** Some firmware rejects legacy unsigned LAN commands unless the applicable LAN Only and Developer Mode settings are enabled (Settings > WLAN on the printer). Requirements vary by model, firmware and route; this does not establish a requirement for every signed or native path. LAN Only Mode turns off cloud and Bambu Handy remote access while it is on. Otherwise start the uploaded file from Bambu Studio or the printer's screen, or print through the [FULU bridge's LAN mode](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/FULU.md#print-through-the-bridge), which signs the command through Bambu's networking plug-in as Bambu Studio does; it printed on a P1S with Developer Mode off. The rejection stays as a fatal HMS entry that blocks later prints until you clear it with `clear_hms_errors` or dismiss it on the printer.

**"Printer nozzle 0 type is unknown or does not match the job":** the file was sliced for a different nozzle material than the printer reports (a stock P1S preset assumes stainless steel). Slice again with `nozzle_type` or set `BAMBU_NOZZLE_TYPE`.

**"Printer nozzle 0 flow variant is unknown or does not match the job":** the file was sliced for a different nozzle flow type (Standard or High Flow) than the printer reports. Slice again with `nozzle_volume_type` or set `BAMBU_NOZZLE_VOLUME_TYPE`.

**Troubleshooting:** If a LAN or Developer Mode setting is missing, check the instructions for your exact model and firmware. Do not assume that a firmware upgrade is necessary or that all generations expose the same menu. The direct connection uses the printer's LAN access code, not a Bambu account password.

---

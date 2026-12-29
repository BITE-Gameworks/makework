#!/usr/bin/env bash
# Installs the MakeWork node from this folder as a systemd service that runs in the background and starts with the
# computer, or updates the one installed before. Its data stays across updates.
#   sudo ./install.sh [--url https://mw.example.com] [--rtc-ports 40000-40100] [other start options] [--yes]
#   sudo ./install.sh --data-dir /mnt/disk/makework-node   keeps its data there
#   sudo ./install.sh --uninstall [--purge]
set -euo pipefail

prefix=/opt/makework-node
data=/var/lib/makework-node
config_dir=/etc/makework-node
options_file="$config_dir/options"
unit_name=makework-node
unit="/etc/systemd/system/$unit_name.service"
wrapper=/usr/local/bin/makework-node
service_user=makework
marker="# Written by the MakeWork node installer."
# The oldest glibc the bundled Node.js and call worker run on (decision 0043).
min_glibc=2.28
# A fresh node's ports for calls: members' media on the first, links between nodes on the rest.
default_rtc_ports=40000-40100
# The call worker run bare exits with this code when it can run here (mediasoup's own check).
worker_runs_exit_code=41
# A running node writes status.json at least once an hour (electron/nodeStatus.js).
running_within_s=3660
# Nodes whose status.json has no pid write it every 10 s.
running_without_pid_within_s=30
# How long a started service has to stay up before the install counts as done.
settle_s=5
start_timeout_s=20

usage() {
  cat <<EOF
Installs the MakeWork node as the systemd service $unit_name, or updates it.

  sudo ./install.sh [start options] [--yes]
      Start options are saved in $options_file and used at every start, for example:
        --url https://mw.example.com   where its invite pages are reached
        --rtc-ports 40000-40100        UDP ports for calls (a fresh install uses $default_rtc_ports)
        --rtc-port 40000               the port members' call media comes in on
        --port 8080                    its web server
        --address IP                   its public address (found through STUN otherwise)
      Without options, the saved ones stay. --yes asks nothing.

  sudo ./install.sh --data-dir /mnt/disk/makework-node
      Keeps the node's data in that folder, on another drive say, moving what it has. It runs only while that drive
      is connected. Remembered for updates.

  sudo ./install.sh --uninstall [--purge]
      Removes the service and the program. Its data stays in $data unless --purge.

Program in $prefix, data in $data, run as the user $service_user.
EOF
}

say() { printf '%s\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

here="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"

# Opened from a file manager, the script has no terminal for the password, its questions and the node's code, so it
# runs again in a terminal window. Each entry is a terminal and the option that runs a command in it.
terminals=("xdg-terminal-exec" "x-terminal-emulator -e" "ptyxis --new-window --" "kgx --" "gnome-terminal --"
  "konsole -e" "xfce4-terminal -x" "mate-terminal -x" "alacritty -e" "kitty" "foot" "wezterm start --" "xterm -e")

open_in_terminal() {
  local entry words
  for entry in "${terminals[@]}"; do
    read -r -a words <<<"$entry"
    if command -v "${words[0]}" >/dev/null; then exec "${words[@]}" "$here/install.sh" --keep-open "$@"; fi
  done
  if command -v notify-send >/dev/null; then
    notify-send "MakeWork node" "Open a terminal and run: sudo \"$here/install.sh\""
  fi
  exit 1
}

# Keeps the window it opened until Enter, so the code or the error stays readable.
close_window() {
  local status=$?
  say ""
  read -r -p "Press Enter to close this window." _ </dev/tty || true
  exit "$status"
}

keep_open=false
unattended=false
for word in "$@"; do
  case "$word" in
    --keep-open) keep_open=true ;;
    -y|--yes) unattended=true ;;
  esac
done
if ! $keep_open && ! $unattended && [ ! -t 0 ] && [ ! -t 1 ] && [ ! -t 2 ] \
  && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
  open_in_terminal "$@"
fi
if $keep_open; then trap close_window EXIT; fi

if [ "$(id -u)" != 0 ]; then
  command -v sudo >/dev/null || die "Run it as root."
  if $keep_open; then
    say "Installing the MakeWork node needs administrator rights."
    # Asked here rather than by the sudo below, so a refused password ends at the pause instead of closing the window.
    sudo -v || die "Not installed: sudo didn't allow it."
  fi
  exec sudo -- "$here/install.sh" "$@"
fi

yes=false
uninstall=false
purge=false
given=()
new_data=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    -y|--yes) yes=true ;;
    --keep-open) ;;
    --uninstall) uninstall=true ;;
    --purge) purge=true ;;
    --data-dir) [ $# -gt 1 ] || die "--data-dir takes a folder."; new_data="$2"; shift ;;
    --data-dir=*) new_data="${1#*=}" ;;
    --data|--data=*) die "Use --data-dir for the folder the installed node keeps its data in." ;;
    --*=*) given+=("$1") ;;
    --*)
      if [ $# -gt 1 ] && [[ "$2" != --* ]]; then given+=("$1" "$2"); shift; else given+=("$1"); fi
      ;;
    *) die "Unknown argument \"$1\" (see --help)." ;;
  esac
  shift
done
for word in "${given[@]}"; do
  case "$word" in *[\"\\\$\`[:space:]]*) die "Options can't contain quotes, backslashes, \$, \` or spaces: $word" ;; esac
done

ask() {
  local question="$1" answer
  if $yes || [ ! -t 0 ]; then return 1; fi
  read -r -p "$question " answer
  printf '%s' "$answer"
}

# Where the installed node keeps its data, from its unit.
if [ -f "$unit" ] && grep -qF "$marker" "$unit"; then
  installed_data="$(sed -n 's/^Environment=MAKEWORK_NODE_DATA=//p' "$unit")"
  if [ -n "$installed_data" ]; then data="$installed_data"; fi
fi
if [ -n "$new_data" ]; then
  case "$new_data" in
    /*) ;;
    *) die "--data-dir takes a whole path, starting with /." ;;
  esac
  case "$new_data" in *[\"\\\$\`%[:space:]]*) die "The data folder's path can't contain quotes, backslashes, \$, \`, % or spaces." ;; esac
  case "$new_data" in /home/*|/root/*|/run/user/*) die "The service can't use folders in a home. Pick one outside /home." ;; esac
  new_data="${new_data%/}"
  [ -d "$(dirname "$new_data")" ] || die "$(dirname "$new_data") isn't there. Is the drive connected?"
fi

ours() { [ -f "$unit" ] && grep -qF "$marker" "$unit"; }

uninstall_node() {
  if [ -f "$unit" ] && ! ours; then die "$unit wasn't written by this installer; leaving it."; fi
  systemctl disable --now "$unit_name" 2>/dev/null || true
  rm -f "$unit" "$wrapper"
  systemctl daemon-reload
  rm -rf "$prefix" "$config_dir"
  if $purge; then
    rm -rf "$data"
    if id "$service_user" >/dev/null 2>&1; then userdel "$service_user" 2>/dev/null || true; fi
    say "The node, its service and its data are removed."
  else
    say "The node and its service are removed. Its data (key, workspaces, files) stays in $data:"
    say "installing again (with --data-dir $data) brings the same node back; delete that folder to remove it."
  fi
}

check_system() {
  [ "$(uname -s)" = Linux ] || die "This download is for Linux."
  [ -d /run/systemd/system ] || die "This system doesn't run systemd. Run \"$here/makework-node start\" another way."
  local glibc
  glibc="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')" || true
  [ -n "$glibc" ] || die "This system has no glibc (Alpine and other musl systems aren't supported)."
  if [ "$(printf '%s\n%s\n' "$glibc" "$min_glibc" | sort -V | head -1)" != "$min_glibc" ]; then
    die "glibc $glibc is too old: the node needs $min_glibc or newer."
  fi
  # e_machine in the ELF header of the bundled Node.js: 62 is x86_64, 183 aarch64.
  local machine expected
  machine="$(od -An -tu2 -j18 -N2 "$here/runtime/node" | tr -d ' ')"
  case "$(uname -m)" in
    x86_64) expected=62 ;;
    aarch64|arm64) expected=183 ;;
    *) die "There is no node for $(uname -m) yet: x86_64 and aarch64 only." ;;
  esac
  [ "$machine" = "$expected" ] || die "This download is for another processor than $(uname -m): get the one for $(uname -m)."
  "$here/runtime/node" --version >/dev/null || die "The bundled Node.js doesn't run here."
  local status=0
  "$here/node_modules/mediasoup/worker/out/Release/mediasoup-worker" >/dev/null 2>&1 || status=$?
  if [ "$status" != "$worker_runs_exit_code" ]; then
    say "Warning: the call worker doesn't run on this system, so calls stay between members instead of going"
    say "through this node. Everything else works."
  fi
}

ensure_user() {
  id "$service_user" >/dev/null 2>&1 && return
  useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin \
    --comment "MakeWork node" "$service_user"
}

home_of() { getent passwd "$1" | cut -d: -f6; }

# The data of a node run by hand before (in its user's ~/.makework-node), so the installed node keeps its identity
# and workspaces.
earlier_data() {
  local found=() dir
  for who in "${SUDO_USER:-}" "$service_user"; do
    [ -n "$who" ] && [ "$who" != root ] || continue
    dir="$(home_of "$who")/.makework-node"
    if [ -f "$dir/key.json" ] && [ "$dir" != "$data" ]; then found+=("$dir"); fi
  done
  if [ "${#found[@]}" = 1 ]; then printf '%s' "${found[0]}"; fi
}

# Whether the node with its data in $1 runs. A status from before the computer started doesn't count.
node_runs() {
  local file="$1/status.json" age pid up
  [ -f "$file" ] || return 1
  age=$(( $(date +%s) - $(stat -c %Y "$file") ))
  pid="$(sed -n 's/^  "pid": \([0-9]*\),\{0,1\}$/\1/p' "$file")"
  if [ -z "$pid" ]; then [ "$age" -lt "$running_without_pid_within_s" ]; return; fi
  read -r up _ < /proc/uptime
  [ "$age" -lt "$running_within_s" ] && [ "$age" -lt "${up%.*}" ] && [ -d "/proc/$pid" ]
}

adopt_earlier_data() {
  [ -f "$data/key.json" ] && return
  local old
  old="$(earlier_data)"
  [ -n "$old" ] || return 0
  if node_runs "$old"; then
    die "The node in $old is running. Stop it, then install again: the installed node takes over its data."
  fi
  local answer
  answer="$(ask "Move the node in $old here, so it keeps its code and workspaces? [Y/n]")" || answer=y
  case "$answer" in
    ""|y|Y|yes) ;;
    *) say "Starting a new node; $old stays as it is."; return ;;
  esac
  cp -a "$old/." "$data/"
  mv "$old" "$old.moved"
  say "Moved $old to $data (the old folder is now $old.moved)."
}

# Moves the installed node's data to the folder asked for, on this or another drive.
move_data() {
  if [ -z "$new_data" ] || [ "$new_data" = "$data" ]; then return 0; fi
  if [ -f "$data/key.json" ]; then
    [ ! -e "$new_data/key.json" ] || die "$new_data has a node's data already, and so does $data. Move one away first."
    say "Moving the node's data to $new_data..."
    mkdir -p "$new_data"
    cp -a "$data/." "$new_data/"
    rm -rf "$data"
  fi
  data="$new_data"
}

install_program() {
  if [ "$(readlink -f "$here")" = "$(readlink -f "$prefix")" ]; then return; fi
  rm -rf "$prefix.new"
  cp -R "$here/." "$prefix.new"
  chown -R root:root "$prefix.new"
  chmod -R u+rwX,go+rX,go-w "$prefix.new"
  rm -rf "$prefix.old"
  if [ -e "$prefix" ]; then mv "$prefix" "$prefix.old"; fi
  mv "$prefix.new" "$prefix"
  rm -rf "$prefix.old"
}

write_wrapper() {
  cat >"$wrapper" <<EOF
#!/bin/sh
$marker
# Runs a node command as the service's user, on its data: makework-node <code|list|unhost> [options].
cd /
run="env MAKEWORK_NODE_DATA=$data $prefix/makework-node"
if [ "\$(id -un)" = "$service_user" ]; then exec \$run "\$@"; fi
if [ "\$(id -u)" = 0 ]; then exec runuser -u "$service_user" -- \$run "\$@"; fi
exec sudo -u "$service_user" \$run "\$@"
EOF
  chmod 755 "$wrapper"
}

write_unit() {
  if [ -f "$unit" ] && ! ours; then
    cp "$unit" "$unit.bak"
    say "Your own $unit is saved as $unit.bak."
  fi
  cat >"$unit" <<EOF
$marker
# Start options: $options_file. Data: $data.
[Unit]
Description=MakeWork node
Wants=network-online.target
After=network-online.target
# Waits for the data's drive, and stops with it.
RequiresMountsFor=$data

[Service]
User=$service_user
Group=$service_user
EnvironmentFile=$options_file
Environment=MAKEWORK_NODE_DATA=$data
ExecStart=$prefix/makework-node start \$MAKEWORK_NODE_OPTIONS
Restart=always
RestartSec=5
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=$data

[Install]
WantedBy=multi-user.target
EOF
}

saved_options() {
  [ -f "$options_file" ] || return 0
  sed -n 's/^MAKEWORK_NODE_OPTIONS="\(.*\)"$/\1/p' "$options_file"
}

# The ports to open and whether an address is set, from the options and what node.json saved before: "<media port>
# <link ports> <web port> <url|nourl> <range|norange>".
node_settings() {
  # shellcheck disable=SC2016 # the ${...} are JavaScript's
  "$prefix/runtime/node" -e '
    const [dir, options] = process.argv.slice(1);
    let saved = {};
    try { saved = JSON.parse(require("fs").readFileSync(dir + "/node.json", "utf8")); } catch {}
    const words = options.split(/\s+/).filter(Boolean);
    const flag = (name) => {
      for (let i = 0; i < words.length; i++) {
        if (words[i] === "--" + name) return words[i + 1];
        if (words[i].startsWith("--" + name + "=")) return words[i].slice(name.length + 3);
      }
    };
    const range = flag("rtc-ports")?.split("-").map(Number) ?? (saved.rtcMinPort ? [saved.rtcMinPort, saved.rtcMaxPort] : null);
    const media = Number(flag("rtc-port") ?? saved.rtcPort ?? range?.[0] ?? 40000);
    const web = Number(flag("port") ?? saved.port ?? 8080);
    const links = !range ? "10000-59999" : media === range[0] ? `${range[0] + 1}-${range[1]}` : `${range[0]}-${range[1]}`;
    const url = flag("url") ?? saved.url;
    console.log([media, links, web, url ? "url" : "nourl", range ? "range" : "norange"].join(" "));
  ' "$data" "$1"
}

write_options() {
  local options
  if [ "${#given[@]}" -gt 0 ]; then options="${given[*]}"; else options="$(saved_options)"; fi
  local media links web url range
  read -r media links web url range < <(node_settings "$options")
  if [ "$url" = nourl ]; then
    local answer
    answer="$(ask "Address its invite pages are reached at, like https://mw.example.com (Enter to skip):")" || true
    if [ -n "$answer" ]; then
      case "$answer" in *[\"\\\$\`[:space:]]*) die "That address has characters it can't take." ;; esac
      options="$options --url $answer"
    fi
  fi
  if [ "$range" = norange ] && [ ! -f "$options_file" ]; then options="$options --rtc-ports $default_rtc_ports"; fi
  options="$(printf '%s' "$options" | sed 's/^ *//')"
  mkdir -p "$config_dir"
  printf '%s\n%s\nMAKEWORK_NODE_OPTIONS="%s"\n' "$marker" \
    "# The node's start options (makework-node help lists them). After a change: systemctl restart $unit_name" \
    "$options" >"$options_file"
  chmod 644 "$options_file"
}

start_service() {
  systemctl daemon-reload
  systemctl enable "$unit_name" >/dev/null 2>&1
  systemctl restart "$unit_name"
  local waited=0
  until systemctl is-active --quiet "$unit_name"; do
    waited=$((waited + 1))
    if [ "$waited" -ge "$start_timeout_s" ]; then break; fi
    sleep 1
  done
  sleep "$settle_s"
  if ! systemctl is-active --quiet "$unit_name" || [ "$(systemctl show -p NRestarts --value "$unit_name")" != 0 ]; then
    journalctl -u "$unit_name" -n 30 --no-pager >&2 || true
    die "The node didn't stay running (its log is above)."
  fi
}

firewall_hint() {
  local media="$1" links="$2" web="$3"
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    say "  With ufw: sudo ufw allow $media/udp && sudo ufw allow $media/tcp && sudo ufw allow ${links/-/:}/udp && sudo ufw allow $web/tcp"
  elif command -v firewall-cmd >/dev/null && [ "$(firewall-cmd --state 2>/dev/null)" = running ]; then
    say "  With firewalld: sudo firewall-cmd --permanent --add-port=$media/udp --add-port=$media/tcp --add-port=$links/udp --add-port=$web/tcp && sudo firewall-cmd --reload"
  fi
}

if $uninstall; then uninstall_node; exit 0; fi
if [ -n "${installed_data:-}" ] && [ ! -e "$data/key.json" ]; then
  die "The node's data isn't in $data. Is its drive connected? Without it this would become a new node."
fi
if $purge; then die "--purge goes with --uninstall."; fi

check_system
updating=false
if ours; then updating=true; fi
ensure_user
if systemctl is-active --quiet "$unit_name"; then systemctl stop "$unit_name"; fi
move_data
mkdir -p "$data"
adopt_earlier_data
chown -R "$service_user:$service_user" "$data"
chmod 700 "$data"
install_program
write_wrapper
write_options
write_unit
# Made before the first start, so the node and this script don't both make a pair secret.
code="$("$wrapper" code)"
say "Starting the node..."
start_service

read -r media links web _ _ < <(node_settings "$(saved_options)")
say ""
if $updating; then say "The MakeWork node is updated and running."; else say "The MakeWork node is installed and running. It starts with the computer."; fi
say ""
say "Its code:"
say ""
say "  $code"
say ""
say "Paste it in the app: Workspace settings > Nodes > Add a node."
say ""
say "Open these ports in the firewall, and forward them on the router if it is behind one:"
say "  $media UDP and TCP: calls through the node"
say "  $links UDP: calls shared with a workspace's other nodes"
say "  $web TCP: its invite pages, unless a web server in front of it serves its address"
firewall_hint "$media" "$links" "$web"
say "Syncing and files need no open port."
say ""
say "  makework-node list              what it hosts and how it is doing"
say "  makework-node code              its code again"
say "  journalctl -u $unit_name -f   its log"
say "  $options_file     its start options; after a change: sudo systemctl restart $unit_name"

#!/bin/bash
# Prints a small, read-only health snapshot every 5 seconds.
# Takes no input except "once", which prints a single snapshot.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
exec </dev/null

SERVICES="corekeeper postgresql@16-main docker nginx"
CORES=$(nproc)
CK_LOG=/opt/servers/corekeeper/server/CoreKeeperServerLog.txt
CK_MANIFEST=/opt/servers/corekeeper/server/steamapps/appmanifest_1963720.acf
CK_NEWEST=/var/lib/dashboard-game-update/newest
CK_WORLDS=/opt/servers/corekeeper/data/worlds
BACKUP_STATE=/var/lib/dashboard-backup
MAINTENANCE_STATE=/var/lib/dashboard-maintenance
MAINTENANCE_RUN=/run/dashboard-maintenance
DOCKER_STATE=/var/lib/dashboard-docker
DAILY_STATE=/var/lib/dashboard-daily-restart
APT_LOG=/var/log/apt/history.log
apt_log_seen='' update_runs=''
ck_log_seen='' ck_log_file='' ck_log_size=0 ck_log_lines=0 ck_players=''
ck_active='' ck_since=0 ck_steam_failed=0

# CPU time and memory of one service, without file cache.
service_usage() {
  local service=$1 group key value cpu='' memory=''
  group=$(systemctl show "$service" -p ControlGroup --value)
  [ -n "$group" ] || return 0
  while read -r key value; do
    if [ "$key" = usage_usec ]; then cpu=$value; fi
  done 2>/dev/null <"/sys/fs/cgroup$group/cpu.stat"
  while read -r key value; do
    if [ "$key" = anon ]; then memory=$value; fi
  done 2>/dev/null <"/sys/fs/cgroup$group/memory.stat"
  if [ -n "$cpu" ] && [ -n "$memory" ]; then echo "usage $service $cpu $memory"; fi
}

# Only reads Core Keeper's log and the save time of its world file.
corekeeper_details() {
  local seen inode size line file saved newest=0
  service_usage corekeeper

  # The log is read again only when it has changed. New lines are sent once.
  if [ -r "$CK_LOG" ] && seen=$(stat -c '%i %s %Y' "$CK_LOG"); then
    if [ "$seen" != "$ck_log_seen" ]; then
      read -r inode size _ <<<"$seen"
      # A new or shorter file means the game restarted, so start over.
      if [ "$inode" != "$ck_log_file" ] || [ "$size" -lt "$ck_log_size" ]; then
        ck_log_lines=0
      fi
      if [ "$ck_log_lines" = 0 ]; then echo "log-start corekeeper"; fi
      ck_players='' ck_steam_failed=0
      while IFS= read -r line; do
        case $line in
          "lines "*) ck_log_lines=${line#lines } ;;
          "steam failed") ck_steam_failed=1 ;;
          "player "*) ck_players+="$line"$'\n' ;;
          *) echo "$line" ;;
        esac
      done < <(awk -v sent="$ck_log_lines" '
        { gsub(/[[:cntrl:]]/, "") }
        /^\[userid:[0-9]+\] player .* connected islocalplayer=/ {
          id = $1; gsub(/[^0-9]/, "", id)
          name = $0
          sub(/^\[userid:[0-9]+\] player /, "", name)
          sub(/ connected islocalplayer=.*$/, "", name)
          online[id] = substr(name, 1, 100)
          joined = 1
        }
        /^Disconnected from userid:[0-9]+/ {
          id = $3; gsub(/[^0-9]/, "", id)
          delete online[id]
        }
        /^(Platform init Steam failed|No platform interface available)/ { failed = 1 }
        # The join code and anything like a password never leave the server.
        NR > sent && NF && tolower($0) !~ /game.?id|password|token/ {
          fresh[count++] = substr($0, 1, 300)
        }
        END {
          for (i = (count > 200 ? count - 200 : 0); i < count; i++) {
            print "log corekeeper " fresh[i]
          }
          if (failed && !joined) print "steam failed"
          for (id in online) print "player corekeeper " online[id]
          print "lines " NR
        }
      ' "$CK_LOG")
      ck_log_seen=$seen ck_log_file=$inode ck_log_size=$size
    fi
    echo "players corekeeper"
    printf '%s' "$ck_players"
  fi

  for file in "$CK_WORLDS"/*.world.gzip; do
    saved=$(stat -c %Y "$file" 2>/dev/null) || continue
    if [ "$saved" -gt "$newest" ]; then newest=$saved; fi
  done
  if [ "$newest" -gt 0 ]; then echo "world corekeeper $newest"; fi
}

# The service can stay on after the game itself gave up. Then nobody can join.
corekeeper_problem() {
  local changed group key value memory='' pid name
  [ "$ck_active" = active ] && [ "$ck_since" -gt 0 ] || return 0
  changed=$(stat -c %Y "$CK_LOG" 2>/dev/null) || return 0
  # An older log is from before this start.
  if [ "$ck_steam_failed" = 1 ] && [ "$changed" -ge "$ck_since" ]; then
    echo "problem corekeeper steam $ck_since"
    return 0
  fi
  # Gives the game time to start, and needs both signs: no game program and hardly any memory.
  if [ $((EPOCHSECONDS - ck_since)) -lt 60 ] || [ $((EPOCHSECONDS - changed)) -lt 30 ]; then return 0; fi
  group=/sys/fs/cgroup$(systemctl show corekeeper -p ControlGroup --value)
  while read -r key value; do
    if [ "$key" = anon ]; then memory=$value; fi
  done 2>/dev/null <"$group/memory.stat"
  [ -n "$memory" ] && [ "$memory" -lt 100000000 ] && [ -r "$group/cgroup.procs" ] || return 0
  while read -r pid; do
    name=''
    { read -r name <"/proc/$pid/comm"; } 2>/dev/null
    if [[ $name == CoreKeeperServe* ]]; then return 0; fi
  done <"$group/cgroup.procs"
  echo "problem corekeeper closed $((changed > ck_since ? changed : ck_since))"
}

# Results written by the backup script. Nothing is printed before backups are set up.
backup_results() {
  local kind saved size failed
  [ -d "$BACKUP_STATE" ] || return 0
  for kind in corekeeper dashboard; do
    saved=0 size=0 failed=0
    { read -r saved size <"$BACKUP_STATE/$kind.ok"; } 2>/dev/null
    { read -r failed <"$BACKUP_STATE/$kind.failed"; } 2>/dev/null
    echo "backup $kind ${saved:-0} ${size:-0} ${failed:-0}"
  done
  while read -r saved size; do
    echo "world-backup corekeeper $saved $size"
  done 2>/dev/null <"$BACKUP_STATE/corekeeper.list"
}

# The installed version, and the newest one that a separate helper asked Steam for.
corekeeper_version() {
  local key value build='' updated='' newest released checked
  while read -r key value; do
    value=${value//[!0-9]/}
    case $key in
      '"buildid"') build=$value ;;
      '"LastUpdated"') updated=$value ;;
    esac
  done 2>/dev/null <"$CK_MANIFEST"
  { read -r newest released checked <"$CK_NEWEST"; } 2>/dev/null || return 0
  if [ -n "$build" ]; then echo "game-version corekeeper $build ${updated:-0} $newest $released $checked"; fi
}

# Written once a minute by a separate helper, because this account may not use Docker.
docker_details() {
  [ -r "$DOCKER_STATE/containers" ] || return 0
  grep -E '^(docker|container) ' "$DOCKER_STATE/containers" | head -n 60
}

# Waiting updates and the 6:00am maintenance. Nothing is printed before it is set up.
maintenance_details() {
  local waiting checked reboot=0 since started finished outcome
  [ -d "$MAINTENANCE_STATE" ] || return 0
  if [ -e /run/reboot-required ]; then reboot=1; fi
  if { read -r waiting checked <"$MAINTENANCE_STATE/updates"; } 2>/dev/null; then
    echo "updates $waiting $checked $reboot"
  fi
  if { read -r since <"$MAINTENANCE_RUN/running"; } 2>/dev/null; then echo "maintenance $since"; fi
  if { read -r started finished outcome <"$MAINTENANCE_STATE/last"; } 2>/dev/null; then
    echo "maintenance-last $started $finished $outcome"
  fi
}

# When the 5:00am restart last ran, for each game. Nothing is printed before it is set up.
daily_restarts() {
  local file started finished
  for file in "$DAILY_STATE"/*; do
    { read -r started finished <"$file"; } 2>/dev/null || continue
    echo "daily-restart ${file##*/} $started $finished"
  done
}

# When software was last updated: start and end times only, read again only on change.
recent_update_runs() {
  local seen
  [ -r "$APT_LOG" ] && seen=$(stat -c '%i %s %Y' "$APT_LOG") || return 0
  if [ "$seen" != "$apt_log_seen" ]; then
    update_runs=$(awk '
      /^Start-Date: / { if (open) print "now"; print $2, $3; open = 1 }
      /^End-Date: / { if (open) print $2, $3; open = 0 }
      END { if (open) print "now" }
    ' "$APT_LOG" | tail -n 40 | date -f - +%s | paste -d ' ' - - | sed 's/^/update-run /')
    apt_log_seen=$seen
  fi
  if [ -n "$update_runs" ]; then echo "$update_runs"; fi
}

# CPU time, memory and file cache of every service, container and login session.
resource_details() {
  local group=/sys/fs/cgroup cpu memory cache unit file pid
  while read -r cpu memory cache unit; do
    if [[ $unit == docker-*.scope ]]; then
      # Recognises the dashboard's own container by what it runs.
      while read -r pid; do
        if [[ $(tr '\0' ' ' 2>/dev/null <"/proc/$pid/cmdline") == *"node dist/server.js"* ]]; then
          unit=dashboard-backend
          break
        fi
      done 2>/dev/null <"$group/system.slice/$unit/cgroup.procs"
    fi
    echo "resource $cpu $memory $cache $unit"
  done < <(grep -HsE '^(usage_usec|anon|file|shmem) ' \
    "$group"/system.slice/{*.service,docker-*.scope,*.slice/*.service}/{cpu,memory}.stat \
    "$group"/user.slice/{cpu,memory}.stat | awk '
      {
        unit = $1; key = $1
        sub(/\/(cpu|memory)\.stat:[a-z_]+$/, "", unit)
        sub(/^.*\//, "", unit)
        sub(/^.*:/, "", key)
        value[unit, key] = $2
        seen[unit] = 1
      }
      END {
        for (unit in seen) {
          if ((unit, "usage_usec") in value && (unit, "anon") in value) {
            shared = value[unit, "shmem"]
            printf "%.0f %.0f %.0f %s\n", value[unit, "usage_usec"], value[unit, "anon"] + shared, value[unit, "file"] - shared, unit
          }
        }
      }')
}

snapshot() {
  local up _ a b c user nice system idle iowait irq softirq steal
  echo "begin"
  read -r up _ </proc/uptime
  echo "uptime $up"
  read -r a b c _ </proc/loadavg
  echo "load $a $b $c"
  echo "cores $CORES"
  read -r _ user nice system idle iowait irq softirq steal _ </proc/stat
  echo "cpu $((user + nice + system + irq + softirq + steal)) $((idle + iowait))"

  local key value total=0 available=0 cached=0 buffers=0 reclaimable=0 shared=0
  while read -r key value _; do
    case $key in
      MemTotal:) total=$value ;;
      MemAvailable:) available=$value ;;
      Cached:) cached=$value ;;
      Buffers:) buffers=$value ;;
      SReclaimable:) reclaimable=$value ;;
      Shmem:) shared=$value ;;
    esac
  done </proc/meminfo
  echo "memory $total $available $((cached + buffers + reclaimable - shared))"

  local size used free
  read -r size used free < <(df -B1 --output=size,used,avail / | tail -n 1)
  echo "disk $size $used $free"

  local route nic
  route=$(ip -o route show default 2>/dev/null | head -n 1)
  nic=${route#* dev }
  nic=${nic%% *}
  if [ -n "$nic" ] && [ -r "/sys/class/net/$nic/statistics/rx_bytes" ]; then
    echo "network $(<"/sys/class/net/$nic/statistics/rx_bytes") $(<"/sys/class/net/$nic/statistics/tx_bytes")"
  fi

  local service load active since stopped restarts
  for service in $SERVICES; do
    load='' active='' since='' stopped='' restarts=''
    while IFS='=' read -r key value; do
      case $key in
        LoadState) load=$value ;;
        ActiveState) active=$value ;;
        ActiveEnterTimestamp) since=${value#@} ;;
        ActiveExitTimestamp) stopped=${value#@} ;;
        NRestarts) restarts=$value ;;
      esac
    done < <(systemctl show "$service" --timestamp=unix \
      -p LoadState,ActiveState,ActiveEnterTimestamp,ActiveExitTimestamp,NRestarts)
    echo "service $service ${load:-unknown} ${active:-unknown} ${since:-0} ${stopped:-0} ${restarts:-0}"
    if [ "$service" = corekeeper ]; then ck_active=$active ck_since=${since:-0}; fi
  done
  corekeeper_details
  corekeeper_problem
  corekeeper_version
  backup_results
  maintenance_details
  daily_restarts
  recent_update_runs
  resource_details
  docker_details
  echo "end"
}

if [ "$1" = once ]; then
  snapshot
  exit
fi
while snapshot; do sleep 5; done

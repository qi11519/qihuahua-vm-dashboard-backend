#!/bin/bash
# Prints a small, read-only health snapshot every 5 seconds.
# Takes no input except "once", which prints a single snapshot.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
exec </dev/null

SERVICES="corekeeper postgresql@16-main docker"
CORES=$(nproc)
CK_LOG=/opt/servers/corekeeper/server/CoreKeeperServerLog.txt
CK_WORLDS=/opt/servers/corekeeper/data/worlds
BACKUP_STATE=/var/lib/dashboard-backup
ck_log_seen='' ck_log_file='' ck_log_size=0 ck_log_lines=0 ck_players=''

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
      ck_players=''
      while IFS= read -r line; do
        case $line in
          "lines "*) ck_log_lines=${line#lines } ;;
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
        }
        /^Disconnected from userid:[0-9]+/ {
          id = $3; gsub(/[^0-9]/, "", id)
          delete online[id]
        }
        # The join code and anything like a password never leave the server.
        NR > sent && NF && tolower($0) !~ /game.?id|password|token/ {
          fresh[count++] = substr($0, 1, 300)
        }
        END {
          for (i = (count > 200 ? count - 200 : 0); i < count; i++) {
            print "log corekeeper " fresh[i]
          }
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

  local service load active since
  for service in $SERVICES; do
    load='' active='' since=''
    while IFS='=' read -r key value; do
      case $key in
        LoadState) load=$value ;;
        ActiveState) active=$value ;;
        ActiveEnterTimestamp) since=${value#@} ;;
      esac
    done < <(systemctl show "$service" --timestamp=unix -p LoadState,ActiveState,ActiveEnterTimestamp)
    echo "service $service ${load:-unknown} ${active:-unknown} ${since:-0}"
  done
  corekeeper_details
  backup_results
  echo "end"
}

if [ "$1" = once ]; then
  snapshot
  exit
fi
while snapshot; do sleep 5; done

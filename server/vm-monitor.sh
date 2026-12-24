#!/bin/bash
# Prints a small, read-only health snapshot every 5 seconds.
# Takes no input except "once", which prints a single snapshot.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
exec </dev/null

SERVICES="corekeeper postgresql@16-main docker"
CORES=$(nproc)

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
  echo "end"
}

if [ "$1" = once ]; then
  snapshot
  exit
fi
while snapshot; do sleep 5; done

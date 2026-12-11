#!/bin/sh
NOT_INSTALLED=127
NO_REPLY=1
DEADLINE_S=${HERDR_USAGE_AGY_DEADLINE_S:-25}
USAGE_SINCE=1001011
ACP_SINCE=1005000
ACP_CLOSE_ROUNDS=5
ACP_LIST_ID=2
ACP_RESUME_ID=3
ACP_LOAD_ID=4
ACP_CLOSE_ID=5
TIER_ARG=tier
TAB=$(printf '\t')
ACP_INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientInfo":{"name":"herdr-usage-limits","version":"1.0"}}}'

want_tier=$1
here=$(cd "$(dirname "$0")" && pwd)
awk_dir=$here/awk
brain=${HERDR_USAGE_AGY_HOME:-$HOME/.gemini/antigravity-cli}/brain

AGY=$(command -v "${HERDR_USAGE_AGY_BIN:-agy}" 2>/dev/null) || AGY="$HOME/.local/bin/agy"
[ -x "$AGY" ] || exit "$NOT_INSTALLED"

dir=$(mktemp -d "${TMPDIR:-/tmp}/herdr-agy-limits.XXXXXX") || exit "$NO_REPLY"
trap 'rm -rf "$dir"' EXIT
cd "$dir" || exit "$NO_REPLY"
end=$(($(date +%s) + DEADLINE_S))

ask() {
  "$AGY" "$@" </dev/null >out 2>err &
  pid=$!
  while [ "$(date +%s)" -lt "$end" ] && kill -0 "$pid" 2>/dev/null; do
    sleep 0.2
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
}

stop_with() {
  printf '{"problem":"%s"}\n' "$1"
  exit 0
}

version_number() {
  sed -n 's/^[^0-9]*\([0-9]\{1,\}\)\.\([0-9]\{1,\}\)\.\([0-9]\{1,\}\).*/\1 \2 \3/p' out | awk 'NR == 1 { print $1 * 1000000 + $2 * 1000 + $3 }'
}

json_cwd() {
  pwd_path=$(pwd -W 2>/dev/null || pwd)
  printf '%s' "$pwd_path" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

acp_reply() {
  grep "\"id\":$1[,}]" acp_out 2>/dev/null | awk -v id="$1" -v ok="$2" -f "$awk_dir/json-field.awk" -f "$awk_dir/acp-reply.awk"
}

acp_answered() {
  [ -n "$(acp_reply "$1")" ]
}

acp_still_waiting() {
  [ -f acp_active ] && [ "$(date +%s)" -lt "$end" ]
}

acp_wait() {
  while acp_still_waiting && ! acp_answered "$1"; do
    sleep 0.2
  done
  acp_answered "$1"
}

acp_send() {
  printf '{"jsonrpc":"2.0","id":%s,"method":"%s","params":{"sessionId":"%s"%s}}\n' "$1" "$2" "$3" "$4"
}

idle_conversation() {
  [ -d "$brain" ] || return 0
  sh "$here/agy-held-open.sh" "$brain" >held || return 0
  acp_reply "$ACP_LIST_ID" ok | awk -f "$awk_dir/json-field.awk" -f "$awk_dir/agy-sessions.awk" | LC_ALL=C sort >conversations
  while IFS="$TAB" read -r _ id cwd; do
    if ! grep -q -x -F -e "$id" held; then
      printf '%s\t%s\n' "$id" "$cwd"
      return 0
    fi
  done <conversations
}

acp_input() {
  printf '%s\n{"jsonrpc":"2.0","id":%s,"method":"session/list","params":{}}\n' "$ACP_INIT" "$ACP_LIST_ID"
  acp_wait "$ACP_LIST_ID" || return 0
  chosen=$(idle_conversation)
  [ -n "$chosen" ] || return 0
  sid=${chosen%%"$TAB"*}
  cwd=${chosen#*"$TAB"}
  [ -n "$cwd" ] || cwd=$(cd "$HOME" 2>/dev/null && json_cwd)
  opened=",\"cwd\":\"${cwd:-/}\",\"mcpServers\":[]"
  acp_send "$ACP_RESUME_ID" session/resume "$sid" "$opened"
  acp_wait "$ACP_RESUME_ID" || return 0
  if [ -z "$(acp_reply "$ACP_RESUME_ID" ok)" ]; then
    acp_send "$ACP_LOAD_ID" session/load "$sid" "$opened"
    acp_wait "$ACP_LOAD_ID" || return 0
  fi
  acp_send "$ACP_CLOSE_ID" session/close "$sid"
  r=0
  while [ "$r" -lt "$ACP_CLOSE_ROUNDS" ] && acp_still_waiting && ! acp_answered "$ACP_CLOSE_ID"; do
    sleep 0.2
    r=$((r + 1))
  done
}

ask_tier() {
  : >acp_out
  : >acp_active
  { acp_input; : >acp_finished; } 2>/dev/null | BROWSER=/usr/bin/false "$AGY" acp --log-file "$dir/acp.log" >acp_out 2>/dev/null &
  acp_pid=$!
  while [ "$(date +%s)" -lt "$end" ] && kill -0 "$acp_pid" 2>/dev/null && [ ! -f acp_finished ]; do
    sleep 0.2
  done
  rm -f acp_active
  kill "$acp_pid" 2>/dev/null
  wait 2>/dev/null
  acp_reply "$ACP_RESUME_ID" ok || true
  acp_reply "$ACP_LOAD_ID" ok || true
}

ask --version || stop_with unreachable
version=$(version_number)
[ "${version:-0}" -ge "$USAGE_SINCE" ] || stop_with old-version

if ! ask --log-file "$dir/log" models; then
  if grep -qi 'sign in' out err; then stop_with signed-out; fi
  stop_with unreachable
fi

ask -p /usage --output-format json --log-file "$dir/log"
usage_line=$(grep -m1 '^{' out)
[ -n "$usage_line" ] || exit "$NO_REPLY"
printf '%s\n' "$usage_line"

case "$usage_line" in
  *'"status":"SUCCESS"'*)
    if [ "$want_tier" = "$TIER_ARG" ] && [ "${version:-0}" -ge "$ACP_SINCE" ]; then ask_tier; fi
    ;;
esac

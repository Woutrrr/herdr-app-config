function sessions_from(s,   i, n, c, depth, quoted, from) {
  depth = 0; quoted = 0; n = length(s)
  for (i = 1; i <= n; i++) {
    c = substr(s, i, 1)
    if (quoted) {
      if (c == "\\") i++
      else if (c == "\"") quoted = 0
      continue
    }
    if (c == "\"") quoted = 1
    else if (c == "{" && depth++ == 0) from = i
    else if (c == "}" && --depth == 0) session(substr(s, from, i - from + 1))
    else if (c == "]" && depth == 0) return
  }
}
function utc_key(at) {
  if (at ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9](\.[0-9]+)?Z$/) return "0" substr(at, 1, 19)
  return "1"
}
function plain_path(raw,   t) {
  t = raw
  gsub(/\\\\/, "", t)
  if (raw == "" || index(t, "\\") || t ~ /[[:cntrl:]]/) return ""
  return raw
}
function session(o,   id) {
  id = topstr(o, "sessionId")
  if (length(id) != 36 || id !~ /^[0-9a-f-]+$/) return
  printf "%s\t%s\t%s\n", utc_key(topstr(o, "updatedAt")), id, plain_path(topstr(o, "cwd"))
}
{
  i = index($0, "\"sessions\":[")
  if (i) sessions_from(substr($0, i + 12))
}

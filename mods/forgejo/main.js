// Forgejo panel: the focused repo's open PRs (with CI), review requests, assigned issues and
// the notification inbox from one Forgejo instance. Token: a file holding a personal access token.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, theme, home, notify, openOverlay, props, knownAgents, run } from "herdr";

const HOST = "git.paro.software";
const API = `https://${HOST}/api/v1`;
const TOKEN_FILE = () => `${home()}/.config/forgejo-token`;
const POLL_MS = 60000;
const ISSUE_LIMIT = 50; // a repo's open issues fetched at once (Forgejo's default page cap)
// .env values a new worktree gets in place of the main checkout's, per repo: agents run on the host,
// where docker-only hostnames don't resolve.
const ENV_OVERRIDES = {
  "ParoSoftware/web-library": { ELASTICSEARCH_HOST: "127.0.0.1" },
};
const TABS =[["prs", "Repo PRs"], ["reviews", "Reviews"], ["issues", "Issues"], ["inbox", "Inbox"]];

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}

// git@host:owner/repo.git, ssh://git@host[:port]/owner/repo.git, https://host/owner/repo
function parseRemote(url) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m || m[1] !== HOST) return null;
  const [owner, repo] = m[2].split("/");
  return owner && repo ? { owner, repo } : null;
}

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!(s >= 0)) return "";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// issue-31-clear-hydroman-dirtree-cache-on-new: the number, then the title cut at a word.
function issueBranch(issue) {
  const words = issue.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  let slug = "";
  for (const w of words) { if (slug && slug.length + w.length + 1 > 40) break; slug = slug ? `${slug}-${w}` : w; }
  return slug ? `issue-${issue.number}-${slug}` : `issue-${issue.number}`;
}

// Notification subjects carry API urls; older servers have no html_url.
const htmlOf = (s) => s.html_url || (s.url ?? "").replace("/api/v1/repos/", "/").replace(/\/pulls\//, "/pulls/");

// .../repos/owner/repo/issues/12 or /pulls/12 → what the detail view needs.
function subjectRef(url) {
  const m = /\/repos\/([^/]+\/[^/]+)\/(issues|pulls)\/(\d+)$/.exec(url ?? "");
  return m ? { full: m[1], kind: m[2] === "pulls" ? "pull" : "issue", number: Number(m[3]) } : null;
}

// Forgejo hands out some links (CI runs, attachments) relative to the host.
const abs = (url) => !url ? url : /^[a-z]+:/i.test(url) ? url : `https://${HOST}${url.startsWith("/") ? "" : "/"}${url}`;

export default class Forgejo extends View {
  init(_props, cx) {
    this.tab = localStorage.getItem("tab") ?? "prs";
    this.data = { prs: [], reviews: [], issues: [], repoIssues: [], inbox: [] };
    this.seenReviews = new Set(JSON.parse(localStorage.getItem("seenReviews") ?? "[]"));
    this.firstLoad = this.seenReviews.size === 0;
    this.repo = null; this.error = null; this.note = null;
    this.detail = null; // the PR or issue clicked: shown in place of the list until Back
    this.labels = []; // the focused repo's labels (and its org's), for the Issues filter
    this.labelsOpen = false; this.issuesSeq = 0;
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
  }

  async api(path, options = {}) {
    const r = await fetch(`${API}${path}`, { ...options, headers: { Authorization: `token ${this.token}`, Accept: "application/json", ...(options.headers ?? {}) } });
    if (r.status === 401 || r.status === 403) throw new Error(`Forgejo refused the token (${r.status})`);
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.status === 204 || r.status === 205 ? null : r.json();
  }

  // The label names the Issues tab is filtered on, remembered per repo.
  filterOf(repo) { return repo ? JSON.parse(localStorage.getItem(`labels:${repo.owner}/${repo.repo}`) ?? "[]") : []; }

  // A repo's newest open issues, filtered by the server (it matches every label given).
  fetchRepoIssues(repo) {
    const names = this.filterOf(repo);
    const q = names.length ? `&labels=${encodeURIComponent(names.join(","))}` : "";
    return this.api(`/repos/${repo.owner}/${repo.repo}/issues?type=issues&state=open&limit=${ISSUE_LIMIT}${q}`);
  }

  toggleLabel(name, cx) {
    const repo = this.repo;
    if (!repo) return;
    const names = this.filterOf(repo);
    const next = name === null ? [] : names.includes(name) ? names.filter((n) => n !== name) : [...names, name];
    localStorage.setItem(`labels:${repo.owner}/${repo.repo}`, JSON.stringify(next));
    const seq = ++this.issuesSeq;
    this.issuesLoading = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const items = await this.fetchRepoIssues(repo);
        if (seq === this.issuesSeq && this.repo === repo) this.data.repoIssues = items;
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { if (seq === this.issuesSeq) this.issuesLoading = false; cx.notify(); }
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    const loc = location();
    this.context = JSON.stringify(loc);
    cx.spawn(async (cx) => {
      try {
        if (!this.token) {
          const text = await readTextFile(TOKEN_FILE()).catch(() => null);
          this.token = text?.trim() || null;
          if (!this.token) { this.error = "no-token"; return; }
        }
        const [reviews, issues, inbox] = await Promise.all([
          this.api("/repos/issues/search?type=pulls&state=open&review_requested=true&limit=50"),
          this.api("/repos/issues/search?type=issues&state=open&assigned=true&limit=50"),
          this.api("/notifications?limit=50"),
        ]);
        this.data.reviews = reviews; this.data.issues = issues; this.data.inbox = inbox;
        this.announce(reviews);
        await this.loadRepo(loc);
        this.error = null;
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  async loadRepo(loc) {
    this.repo = null; this.data.prs = []; this.data.repoIssues = []; this.labels = [];
    if (!loc.cwd) return;
    const r = await exec("git", ["remote", "get-url", "origin"], { cwd: loc.cwd, on: loc.on }).catch(() => null);
    const repo = r?.code === 0 ? parseRemote(r.stdout) : null;
    if (!repo) return;
    const seq = this.issuesSeq;
    const [prs, repoIssues, info, labels, orgLabels] = await Promise.all([
      this.api(`/repos/${repo.owner}/${repo.repo}/pulls?state=open&limit=50`),
      this.fetchRepoIssues(repo),
      this.api(`/repos/${repo.owner}/${repo.repo}`),
      this.api(`/repos/${repo.owner}/${repo.repo}/labels?limit=100`).catch(() => []),
      this.api(`/orgs/${repo.owner}/labels?limit=100`).catch(() => []), // a user's repo has no org
    ]);
    this.labels = [...(labels ?? []), ...(orgLabels ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    // A label clicked while this was loading has already fetched its own list.
    if (seq === this.issuesSeq) this.data.repoIssues = repoIssues;
    repo.openIssues = info?.open_issues_count ?? 0;
    repo.base = info?.default_branch || "master";
    await Promise.all(prs.map(async (pr) => {
      try { pr.ci = (await this.api(`/repos/${repo.owner}/${repo.repo}/commits/${pr.head.sha}/status`))?.state || ""; }
      catch { pr.ci = ""; }
    }));
    this.repo = { ...repo, ...loc };
    this.data.prs = prs;
  }

  // A toast per review request that wasn't there last time (none on the very first load).
  announce(reviews) {
    const ids = reviews.map((p) => p.id);
    if (!this.firstLoad) for (const p of reviews) if (!this.seenReviews.has(p.id)) {
      notify({ title: `Review requested: ${p.repository?.full_name}#${p.number}`, body: p.title, level: "info", timeout: 10000 });
    }
    this.firstLoad = false;
    this.seenReviews = new Set(ids);
    localStorage.setItem("seenReviews", JSON.stringify(ids));
  }

  openUrl(url) { exec("xdg-open", [url]).catch(() => {}); }

  openThread(n, cx) {
    const ref = (n.subject.type === "Pull" || n.subject.type === "Issue") ? subjectRef(n.subject.url) : null;
    if (ref) this.openDetail(ref.full, ref.number, ref.kind, { title: n.subject.title, html_url: htmlOf(n.subject) }, cx);
    else this.openUrl(htmlOf(n.subject));
    if (!n.unread) return;
    n.unread = false; cx.notify();
    cx.spawn(async () => { try { await this.api(`/notifications/threads/${n.id}`, { method: "PATCH" }); } catch {} });
  }

  // Shows a PR or issue in the panel: the list row is shown at once, the rest as it arrives.
  openDetail(full, number, kind, seed, cx) {
    const [owner, repo] = full.split("/");
    const d = this.detail = { owner, repo, number, kind, item: seed ?? null, comments: [], reviews: [], files: [], checks: null, loading: true, error: null };
    cx.notify();
    cx.spawn(async (cx) => {
      const base = `/repos/${owner}/${repo}`;
      const soft = (path) => this.api(path).catch(() => null);
      try {
        if (kind === "pull") {
          const [item, comments, reviews, files] = await Promise.all([
            this.api(`${base}/pulls/${number}`), soft(`${base}/issues/${number}/comments`),
            soft(`${base}/pulls/${number}/reviews`), soft(`${base}/pulls/${number}/files?limit=100`),
          ]);
          Object.assign(d, { item, comments: comments ?? [], reviews: reviews ?? [], files: files ?? [] });
          d.checks = item.head?.sha ? await soft(`${base}/commits/${item.head.sha}/status`) : null;
        } else {
          const [item, comments] = await Promise.all([this.api(`${base}/issues/${number}`), soft(`${base}/issues/${number}/comments`)]);
          Object.assign(d, { item, comments: comments ?? [] });
        }
      } catch (e) { d.error = String(e?.message ?? e); }
      finally { d.loading = false; if (this.detail === d) cx.notify(); }
    });
  }

  // Makes a local branch for the PR, then lets the worktree dialog check it out as a new space.
  checkout(pr, cx) {
    const repo = this.repo;
    if (!repo || this.busy) return;
    this.busy = true; this.note = `Fetching #${pr.number}…`; cx.notify();
    const same = pr.head.repo?.full_name === pr.base.repo?.full_name;
    const branch = same ? pr.head.ref : `pr-${pr.number}`;
    cx.spawn(async (cx) => {
      try {
        const git = (args) => exec("git", args, { cwd: repo.cwd, on: repo.on });
        const exists = (await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
        if (!exists) {
          const f = same
            ? await git(["fetch", "origin", `${branch}:refs/remotes/origin/${branch}`])
            : await git(["fetch", "origin", `refs/pull/${pr.number}/head:refs/heads/${branch}`]);
          if (f.code !== 0) throw new Error(f.stderr.trim());
          if (same) {
            const b = await git(["branch", "--track", branch, `origin/${branch}`]);
            if (b.code !== 0) throw new Error(b.stderr.trim());
          }
        }
        this.note = null;
        openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: repo.space, folder: repo.cwd, action: "new", branch } });
      } catch (e) { this.note = `Checkout failed: ${e?.message ?? e}`; }
      finally { this.busy = false; cx.notify(); }
    });
  }

  // Two clicks: the first says what will happen, the second makes a worktree for the issue
  // (fresh branch from origin/<default>, or the one that already exists) and starts an agent there.
  workOn(issue, cx) {
    const repo = this.repo;
    if (!repo || this.busy) return;
    const branch = issueBranch(issue);
    if (this.armed !== issue.id) {
      this.armed = issue.id;
      this.note = `Click Start again for a worktree on ${branch} (from origin/${repo.base}) with an agent on #${issue.number}.`;
      cx.timer.after(6000, (cx) => { if (this.armed === issue.id) { this.armed = null; this.note = null; cx.notify(); } });
      return cx.notify();
    }
    this.armed = null; this.busy = true; this.note = `Creating worktree ${branch}…`; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const git = (args) => exec("git", args, { cwd: repo.cwd, on: repo.on, timeout: 600000 });
        const out = async (args) => {
          const r = await git(args);
          if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || `git ${args[0]} failed`);
          return r.stdout.trim();
        };
        // A worktree that already has the branch is reused.
        const blocks = (await out(["worktree", "list", "--porcelain"])).split(/\n\n+/).map((b) => b.split("\n"));
        let path = blocks.find((ls) => ls.includes(`branch refs/heads/${branch}`))?.find((l) => l.startsWith("worktree "))?.slice(9);
        const common = await out(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
        const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
        if (!path) {
          const userHome = repo.on ? (await exec("sh", ["-c", 'printf %s "$HOME"'], { on: repo.on })).stdout.trim() : home();
          // Same place the worktree dialog uses: ~/.herdr/worktrees/<repo>/<branch>.
          path = `${userHome}/.herdr/worktrees/${main.split("/").pop()}/${branch}`;
          if ((await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0) {
            await out(["worktree", "add", path, branch]);
          } else {
            await out(["fetch", "origin", repo.base]);
            await out(["worktree", "add", "--no-track", "-b", branch, path, `origin/${repo.base}`]);
          }
        }
        const setup = await this.setupWorktree(path, main, repo, cx);
        const agents = await knownAgents({ on: repo.on }).catch(() => []);
        const agent = agents.find((a) => a.key === "claude" && a.installed) ?? agents.find((a) => a.agent && a.installed);
        const task = `Work on Forgejo issue ${repo.owner}/${repo.repo}#${issue.number}: "${issue.title}" (${issue.html_url}). `
          + `You are in a new git worktree on branch ${branch}, branched from origin/${repo.base}. `
          + (setup ? `Setup: ${setup} ` : "")
          + `First read the issue and its comments with forgejo-axi, then investigate and implement it. `
          + `Don't push, open a PR or comment on the issue unless I ask.`;
        run("space.new", { folder: path, machine: repo.on ?? "", argv: agent?.run ?? ["claude"], task });
        this.note = null;
      } catch (e) { this.note = `Couldn't start #${issue.number}: ${e?.message ?? e}`; }
      finally { this.busy = false; cx.notify(); }
    });
  }

  // Makes a worktree runnable: the main checkout's .env (with this repo's overrides) and vendor/.
  // Each step only fills in what's missing, so a reused worktree is left as it is.
  // Returns one sentence for the agent on what was done or failed ("" when nothing applied).
  async setupWorktree(path, main, repo, cx) {
    const sh = (script) => exec("sh", ["-c", script, "setup", main], { cwd: path, on: repo.on, timeout: 600000 });
    const tail = (r) => (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
    const done = [];
    const overrides = Object.entries(ENV_OVERRIDES[`${repo.owner}/${repo.repo}`] ?? {});
    const sed = overrides.length ? ` && sed -i ${overrides.map(([k, v]) => `-e 's|^${k}=.*|${k}=${v}|'`).join(" ")} .env` : "";
    const env = await sh(`if [ -e .env ]; then echo kept; elif [ -f "$1/.env" ]; then cp "$1/.env" .env${sed} && echo copied; fi`);
    if (env.code !== 0) done.push(`copying .env from ${main} failed (${tail(env)}).`);
    else if (env.stdout.trim() === "copied") done.push(`.env copied from ${main}${overrides.length ? ` with ${overrides.map(([k, v]) => `${k}=${v}`).join(", ")}` : ""}.`);
    const needsVendor = await sh(`[ -f composer.json ] && [ ! -d vendor ]`);
    if (needsVendor.code === 0) {
      this.note = "Running composer install…"; cx.notify();
      const c = await sh("composer install --no-interaction --no-progress");
      done.push(c.code === 0 ? "composer install done." : `composer install failed, run it before anything else (${tail(c)}).`);
    }
    return done.join(" ");
  }

  ciDot(state, t) {
    const color = { success: t.ansi2, pending: t.working, failure: t.ansi1, error: t.ansi1, warning: t.blocked }[state];
    return div().w(8).h(8).flex_none().rounded(4).bg(color ?? t.border);
  }

  row(id, t, { title, meta, onClick, lead, trail, bold }) {
    return h_flex().id(id).flex_none().px(8).py(6).gap(8).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx))
      .when(Boolean(lead), (e) => e.child(lead))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_color(t.foreground).when(bold, (e) => e.font_semibold()).child(title))
        .child(div().truncate().text_size(11).text_color(t.dim).child(meta)))
      .when(Boolean(trail), (e) => e.child(trail));
  }

  list(t) {
    const d = this.data;
    if (this.tab === "prs") {
      if (!this.repo) return [this.empty(t, `Focused folder isn't a ${HOST} repo`)];
      if (!d.prs.length) return [this.empty(t, `No open PRs in ${this.repo.owner}/${this.repo.repo}`)];
      return d.prs.map((pr) => this.row(`pr-${pr.id}`, t, {
        title: pr.title, meta: `#${pr.number} · ${pr.user?.login} · ${pr.head.ref} · ${ago(pr.updated_at)}`,
        lead: this.ciDot(pr.ci, t), onClick: (cx) => this.openDetail(`${this.repo.owner}/${this.repo.repo}`, pr.number, "pull", pr, cx),
        trail: div().id(`co-${pr.id}`).px(7).py(2).rounded(5).border_1().border_color(t.border).text_size(11).text_color(t.muted)
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => { cx.stop_propagation(); this.checkout(pr, cx); }).child("Worktree"),
      }));
    }
    if (this.tab === "inbox") {
      if (!d.inbox.length) return [this.empty(t, "Inbox zero")];
      return d.inbox.map((n) => this.row(`n-${n.id}`, t, {
        title: n.subject.title, bold: n.unread, meta: `${n.repository?.full_name} · ${n.subject.type} · ${ago(n.updated_at)}`,
        lead: div().w(6).h(6).flex_none().rounded(3).bg(n.unread ? t.accent : t.border), onClick: (cx) => this.openThread(n, cx),
      }));
    }
    const issueRow = (i) => this.row(`i-${i.id}`, t, {
      title: i.title, meta: `${i.repository?.full_name ?? `${this.repo?.owner}/${this.repo?.repo}`}#${i.number} · ${i.user?.login} · ${ago(i.updated_at)}`,
      onClick: (cx) => this.openDetail(i.repository?.full_name ?? `${this.repo.owner}/${this.repo.repo}`, i.number, i.pull_request ? "pull" : "issue", i, cx),
      // Starting work needs a local checkout: only in the focused repo's view.
      trail: this.tab === "issues" && this.repo
        ? div().id(`work-${i.id}`).px(7).py(2).rounded(5).border_1().text_size(11)
          .border_color(this.armed === i.id ? t.accent : t.border).text_color(this.armed === i.id ? t.accent : t.muted)
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => { cx.stop_propagation(); this.workOn(i, cx); })
          .child(this.armed === i.id ? "Start?" : "Start")
        : null,
    });
    if (this.tab === "issues" && this.repo) {
      const { mine, others } = this.issues();
      const names = this.filterOf(this.repo);
      if (!mine.length && !others.length) return [this.empty(t, this.issuesLoading ? "Loading…"
        : names.length ? `No open issues labelled ${names.join(" + ")}` : `No open issues in ${this.repo.owner}/${this.repo.repo}`)];
      // Fetch responses carry no headers here, so only the unfiltered total is known.
      const shown = this.data.repoIssues.length;
      const capped = shown >= ISSUE_LIMIT && (names.length ? `Showing the newest ${shown}: add a label to narrow it down.`
        : `Showing the newest ${shown} of ${this.repo.openIssues}: filter by label to narrow it down.`);
      return [
        this.section(t, "Assigned to you"),
        ...(mine.length ? mine.map(issueRow) : [this.empty(t, "None")]),
        ...(others.length ? [this.section(t, "Other open issues"), ...others.map(issueRow)] : []),
        ...(capped ? [this.empty(t, capped).text_size(11)] : []),
      ];
    }
    const items = d[this.tab];
    if (!items.length) return [this.empty(t, this.tab === "reviews" ? "No reviews waiting on you" : "No issues assigned to you")];
    return items.map(issueRow);
  }

  // In a repo: its open issues, split into assigned-to-you and the rest. Elsewhere: assigned issues from every repo.
  issues() {
    if (!this.repo) return { mine: this.data.issues, others: [] };
    const name = `${this.repo.owner}/${this.repo.repo}`.toLowerCase();
    const names = this.filterOf(this.repo);
    const mine = this.data.issues.filter((i) => i.repository?.full_name?.toLowerCase() === name
      && names.every((n) => i.labels?.some((l) => l.name === n)));
    const ids = new Set(mine.map((i) => i.id));
    return { mine, others: this.data.repoIssues.filter((i) => !ids.has(i.id)) };
  }

  labelChip(id, t, label, on, onClick) {
    const c = `#${label.color || "888888"}`;
    return h_flex().id(id).flex_none().px(6).py(1).gap(4).items_center().rounded(4).border_1().text_size(11).cursor_pointer()
      .border_color(on ? c : t.border).text_color(on ? t.foreground : t.muted).when(on, (e) => e.bg(`${c}40`))
      .hover((s) => s.bg(on ? `${c}60` : t.hover)).on_click((_e, cx) => onClick(cx))
      .child(div().w(7).h(7).flex_none().rounded(4).bg(c)).child(label.name);
  }

  // Issues tab: the chosen labels (click one to drop it) and a toggle for the rest.
  labelBar(t) {
    const names = this.filterOf(this.repo);
    const byName = new Map(this.labels.map((l) => [l.name, l]));
    return v_flex().flex_none().px(8).py(6).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().flex_wrap().gap(4).items_center()
        .child(this.button("labels", t, `Labels ${this.labelsOpen ? "▴" : "▾"}`, (cx) => { this.labelsOpen = !this.labelsOpen; cx.notify(); }, names.length > 0))
        .children(names.map((n) => this.labelChip(`on-${n}`, t, byName.get(n) ?? { name: n }, true, (cx) => this.toggleLabel(n, cx))))
        .when(names.length > 0, (e) => e.child(div().id("clear-labels").px(4).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.toggleLabel(null, cx)).child("Clear")))
        .when(Boolean(this.issuesLoading), (e) => e.child(div().text_size(11).text_color(t.dim).child("…"))))
      .when(this.labelsOpen, (e) => e.child(h_flex().flex_wrap().gap(4)
        .children(this.labels.filter((l) => !names.includes(l.name)).map((l) => this.labelChip(`l-${l.id}`, t, l, false, (cx) => this.toggleLabel(l.name, cx))))));
  }

  button(id, t, label, onClick, active = false) {
    return div().id(id).flex_none().px(7).py(2).rounded(5).border_1().text_size(11).cursor_pointer()
      .border_color(active ? t.accent : t.border).text_color(active ? t.accent : t.muted)
      .hover((s) => s.bg(t.raised).text_color(active ? t.accent : t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);
  }

  pill(t, text, color) {
    return div().flex_none().px(6).py(1).rounded(4).border_1().border_color(color).text_size(11).text_color(color).child(text);
  }

  markdown(id, text, t) {
    return div().w_full().min_w(0).text_color(t.foreground).child(
      TextView.markdown(id, text).selectable(true).on_link_click((url) => this.openUrl(abs(url))));
  }

  // The clicked PR or issue: state, labels and people, checks, description, files and the conversation.
  detailView(t) {
    const d = this.detail, it = d.item ?? {}, pull = d.kind === "pull";
    const full = `${d.owner}/${d.repo}`;
    const url = it.html_url ?? `https://${HOST}/${full}/${pull ? "pulls" : "issues"}/${d.number}`;
    // Worktree and Start need the local checkout, so only for the focused repo.
    const local = this.repo && `${this.repo.owner}/${this.repo.repo}`.toLowerCase() === full.toLowerCase() && !d.loading && !d.error;
    const bar = h_flex().flex_none().px(6).py(6).gap(6).items_center().border_b(1).border_color(t.border)
      .child(this.button("back", t, "← Back", (cx) => { this.detail = null; cx.notify(); }))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${full}#${d.number}`))
      .when(Boolean(local && pull && it.state === "open"), (e) => e.child(this.button("d-co", t, "Worktree", (cx) => this.checkout(it, cx))))
      .when(Boolean(local && !pull && it.state === "open"), (e) => e.child(
        this.button("d-work", t, this.armed === it.id ? "Start?" : "Start", (cx) => this.workOn(it, cx), this.armed === it.id)))
      .child(this.button("d-open", t, "Open ↗", () => this.openUrl(url)));

    const [stateText, stateColor] = pull
      ? it.merged ? ["Merged", t.ansi5] : it.state === "closed" ? ["Closed", t.ansi1] : it.draft ? ["Draft", t.dim] : ["Open", t.ansi2]
      : it.state === "closed" ? ["Closed", t.ansi5] : ["Open", t.ansi2];
    const by = [it.user?.login && `${it.user.login} opened ${ago(it.created_at)} ago`, it.updated_at && `updated ${ago(it.updated_at)} ago`].filter(Boolean).join(" · ");
    const head = v_flex().gap(6)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(it.title ?? ""))
      .child(h_flex().gap(8).items_center()
        .when(Boolean(it.state), (e) => e.child(this.pill(t, stateText, stateColor)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(by)));

    const parts = [head];
    if (pull && it.head?.ref) {
      const stats = [it.additions != null && `+${it.additions} −${it.deletions}`, it.changed_files != null && `${it.changed_files} files`,
        it.state === "open" && !it.merged && it.mergeable != null && (it.mergeable ? "no conflicts" : "conflicts")].filter(Boolean).join(" · ");
      parts.push(v_flex().gap(2).text_size(12)
        .child(div().truncate().text_color(t.muted).child(`${it.head.ref} → ${it.base?.ref ?? ""}`))
        .when(Boolean(stats), (e) => e.child(div().text_size(11).text_color(it.mergeable === false && it.state === "open" ? t.ansi1 : t.dim).child(stats))));
    }

    const facts = [
      ["Labels", (it.labels ?? []).length ? h_flex().flex_wrap().gap(4).children(it.labels.map((l) =>
        div().px(6).py(1).rounded(4).text_size(11).bg(`#${l.color}40`).border_1().border_color(`#${l.color}`).text_color(t.foreground).child(l.name))) : null],
      ["Assignees", (it.assignees ?? []).map((a) => a.login).join(", ")],
      ["Reviewers", (it.requested_reviewers ?? []).map((a) => a.login).join(", ")],
      ["Milestone", it.milestone?.title],
    ].filter(([, v]) => v);
    if (facts.length) parts.push(v_flex().gap(4).children(facts.map(([k, v]) => h_flex().gap(8).items_start().text_size(12)
      .child(div().w(70).flex_none().text_color(t.dim).child(k))
      .child(typeof v === "string" ? div().flex_1().min_w(0).text_color(t.muted).child(v) : div().flex_1().min_w(0).child(v)))));

    if (d.error) parts.push(div().text_size(11).text_color(t.ansi1).child(d.error));
    else if (d.loading) parts.push(div().text_size(11).text_color(t.dim).child("Loading…"));

    const statuses = d.checks?.statuses ?? [];
    if (statuses.length) parts.push(v_flex().gap(2)
      .child(h_flex().gap(6).items_center().child(this.section(t, "Checks").px(0)).child(this.ciDot(d.checks.state, t)))
      .children(statuses.map((s, i) => h_flex().id(`chk-${i}`).gap(8).px(4).py(3).items_center().rounded(5).cursor_pointer()
        .hover((x) => x.bg(t.hover)).on_click(() => s.target_url && this.openUrl(abs(s.target_url)))
        .child(this.ciDot(s.status, t))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12).text_color(t.foreground).child(s.context))
          .when(Boolean(s.description), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(s.description)))))));

    if (!d.loading || it.body) parts.push(v_flex().gap(4).child(this.section(t, "Description").px(0))
      .child(it.body?.trim() ? this.markdown(`body-${full}-${d.number}`, it.body, t) : div().text_size(12).text_color(t.dim).child("No description")));

    if (d.files.length) {
      const shown = d.files.slice(0, 40);
      parts.push(v_flex().gap(1).child(this.section(t, `Files (${it.changed_files ?? d.files.length})`).px(0))
        .children(shown.map((f, i) => h_flex().id(`file-${i}`).gap(8).px(4).py(2).rounded(5).text_size(11).cursor_pointer()
          .hover((x) => x.bg(t.hover)).on_click(() => this.openUrl(`${url}/files`))
          .child(div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_start()
            .text_color(f.status === "added" ? t.ansi2 : f.status === "removed" || f.status === "deleted" ? t.ansi1 : t.muted).child(f.filename))
          .child(div().flex_none().text_color(t.ansi2).child(`+${f.additions}`))
          .child(div().flex_none().text_color(t.ansi1).child(`−${f.deletions}`))))
        .when(d.files.length > shown.length, (e) => e.child(div().px(4).text_size(11).text_color(t.dim).child(`${d.files.length - shown.length} more…`))));
    }

    // Comments and reviews, oldest first, as on the web page.
    const reviewState = { APPROVED: ["approved", t.ansi2], REQUEST_CHANGES: ["requested changes", t.ansi1], COMMENT: ["reviewed", t.muted] };
    const events = [
      ...d.comments.map((c) => ({ id: `c-${c.id}`, who: c.user?.login, at: c.created_at, body: c.body })),
      ...d.reviews.filter((r) => reviewState[r.state] && (r.state !== "COMMENT" || r.body?.trim() || r.comments_count)).map((r) => ({
        id: `r-${r.id}`, who: r.user?.login, at: r.submitted_at, body: r.body, review: reviewState[r.state],
        extra: r.comments_count ? `${r.comments_count} inline comment${r.comments_count === 1 ? "" : "s"}` : null,
      })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (events.length) parts.push(v_flex().gap(8).child(this.section(t, `Conversation (${events.length})`).px(0))
      .children(events.map((ev) => v_flex().gap(4).p(8).rounded(7).border_1().border_color(t.border)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().font_semibold().text_color(t.foreground).child(ev.who ?? "?"))
          .when(Boolean(ev.review), (e) => e.child(div().text_color(ev.review[1]).child(ev.review?.[0] ?? "")))
          .when(Boolean(ev.extra), (e) => e.child(div().text_color(t.dim).child(`· ${ev.extra}`)))
          .child(div().flex_1())
          .child(div().text_color(t.dim).child(`${ago(ev.at)} ago`)))
        .when(Boolean(ev.body?.trim()), (e) => e.child(this.markdown(ev.id, ev.body ?? "", t))))));
    else if (!d.loading && !d.error) parts.push(div().text_size(11).text_color(t.dim).child("No comments yet"));

    return [bar, v_flex().id(`forgejo-detail-${full}-${d.number}`).flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(14).children(parts)];
  }

  section(t, text) {
    return div().px(8).pt(8).pb(2).text_size(11).font_semibold().text_color(t.dim).child(text);
  }

  empty(t, text) { return div().p(8).text_color(t.dim).child(text); }

  setup(t) {
    return v_flex().p(14).gap(8).text_color(t.muted)
      .child(div().text_color(t.foreground).font_semibold().child("Connect Forgejo"))
      .child(div().child(`Create a token at https://${HOST}/user/settings/applications with read access to repository, issue, notification and user (write on notification to mark items read).`))
      .child(div().child(`Save it to ${TOKEN_FILE()} (chmod 600), then click Retry.`))
      .child(div().id("retry").px(10).py(5).rounded(6).bg(t.solid).text_color(t.solid_foreground).cursor_pointer()
        .on_click((_e, cx) => { this.token = null; this.refresh(cx); }).child("Retry"))
      .child(div().id("open-settings").text_color(t.accent).cursor_pointer()
        .on_click(() => this.openUrl(`https://${HOST}/user/settings/applications`)).child("Open token settings"));
  }

  render(cx) {
    if (this.token && !this.loading && JSON.stringify(location()) !== this.context) this.refresh(cx);
    const t = theme();
    const count = { prs: this.data.prs.length, reviews: this.data.reviews.length, issues: (({ mine, others }) => mine.length + others.length)(this.issues()), inbox: this.data.inbox.filter((n) => n.unread).length };
    const header = h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Forgejo"))
      .child(div().text_size(11).text_color(t.dim).truncate().child(this.repo ? `${this.repo.owner}/${this.repo.repo}` : HOST))
      .child(div().flex_1())
      .child(div().id("refresh").text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          this.refresh(cx);
          const d = this.detail;
          if (d && !d.loading) this.openDetail(`${d.owner}/${d.repo}`, d.number, d.kind, d.item, cx);
        }).child(this.loading || this.detail?.loading ? "…" : "↻"));
    // A popup is sized by its content, where flex_1 lists collapse: give it a size of its own.
    const root = v_flex().id("forgejo").size_full().min_h(0).when(Boolean(props()?.overlay), (e) => e.w(520).h(600)).rounded(10).overflow_hidden().bg(t.background)
      .border_1().border_color(t.border).text_color(t.foreground).text_size(13).child(header);
    if (this.error === "no-token") return root.child(this.setup(t));
    if (this.detail) {
      const [bar, body] = this.detailView(t);
      return root.child(bar)
        .when(Boolean(this.note), (e) => e.child(div().px(12).py(6).text_size(11).text_color(t.muted).child(this.note)))
        .child(body);
    }
    return root
      .child(h_flex().flex_none().px(6).py(6).gap(4).border_b(1).border_color(t.border).children(TABS.map(([id, label]) =>
        h_flex().id(`tab-${id}`).px(8).py(3).gap(5).items_center().rounded(6).cursor_pointer().text_size(12)
          .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.tab = id; localStorage.setItem("tab", id); cx.notify(); })
          .child(label).when(count[id] > 0, (e) => e.child(div().text_size(10).text_color(t.dim).child(String(count[id])))))))
      .when(Boolean(this.error), (e) => e.child(div().px(12).py(6).text_size(11).text_color(t.ansi1).child(this.error)))
      .when(Boolean(this.note), (e) => e.child(div().px(12).py(6).text_size(11).text_color(t.muted).child(this.note)))
      .when(this.tab === "issues" && Boolean(this.repo) && this.labels.length > 0, (e) => e.child(this.labelBar(t)))
      .child(v_flex().id("forgejo-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(2).children(this.list(t)));
  }
}

import { appHome, exec, shared } from "herdr";
import { runSh } from "./sh.js";
import { KEY_BINDINGS, codexBinding, sessionReadResult } from "../lib/session-binding.js";
import { MOD } from "../lib/mod.js";
import { helperArgs } from "../lib/fetch-state.js";
import { agentOfApp, isReadWithoutNumbers } from "../lib/session-agents.js";

const SPEND_HELPER_DEADLINE_MS = 15 * 1000;
const SESSION_HELPER_DEADLINE_MS = 15 * 1000;
const NO_SESSION = { session: null, choices: null, manual: false };

const helperPath = (helper) => `${appHome()}/mods/${MOD}/${helper}`;
const folderName = (cwd) => (cwd ?? "").split("/").pop();

export function runProviderHelper(p, withPlan = false) {
  const args = [helperPath(p.helper), ...helperArgs(p, withPlan)];
  return p.kind === "spend" ? runSh(args, { timeout: SPEND_HELPER_DEADLINE_MS }) : runSh(args);
}

function bindingFor(agent, terminal, pid) {
  if (!agent.offersPicker) return null;
  return codexBinding(shared(KEY_BINDINGS), terminal, pid, shared("patchbay.chat.bindings"), shared("patchbay.sessions")?.boot);
}

export async function readTerminalSession(terminal, { claudeDirs = [], numbers = true } = {}) {
  try {
    const info = JSON.parse((await exec("hc", ["get", terminal])).stdout);
    const agent = agentOfApp(info.status?.app);
    const pid = info.foreground?.pid;
    if (!agent || !pid || (!numbers && !isReadWithoutNumbers(agent))) return NO_SESSION;
    const binding = bindingFor(agent, terminal, pid);
    const args = [helperPath("helpers/session.sh"), agent.mode, String(pid)];
    if (binding) args.push(binding.id, binding.identity);
    if (agent.tracksAccount) args.push(...claudeDirs);
    const result = await runSh(args, { timeout: SESSION_HELPER_DEADLINE_MS });
    return sessionReadResult(result, agent.mode, binding, pid, folderName(info.cwd));
  } catch {
    return NO_SESSION;
  }
}

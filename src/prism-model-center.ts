import { invoke } from "@tauri-apps/api/core";

interface Model {
  label: string;
  model: string;
  vision: boolean;
  selection: string | null;
}
interface Status {
  models: Model[];
  cliCount: number;
  mcpEnabled: number;
  toolEnabled: number;
  toolTotal: number;
  gatewayEnabled: boolean;
}
interface Answer {
  text: string;
  model: string;
  elapsedMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  billed: string | null;
}

// Deliberately session-only. Keep neither prompts nor answers in the meter.
let chosen: string | undefined;
const recent = new Map<string, string>();
const status = () => invoke<Status>("model_center_status");

function summary(answer: Answer) {
  const count = (n: number | null) => n == null ? "—" : n.toLocaleString("zh-CN");
  return [
    answer.model, "本机耗时 " + answer.elapsedMs.toLocaleString("zh-CN") + " ms",
    "Token 输入 " + count(answer.inputTokens) + " / 输出 " + count(answer.outputTokens) + " / 合计 " + count(answer.totalTokens),
    "账单 " + (answer.billed ?? "—"),
  ].join(" · ");
}

async function consult(target: string, role: string, question: string, evidence: string) {
  const reply = await invoke<Answer>("model_center_ask", { target, role, question, evidence });
  const receipt = summary(reply);
  recent.set(target, receipt);
  if (recent.size > 32) recent.delete(recent.keys().next().value!);
  return { text: reply.text, receipt };
}

/** Pass onReceipt when feeding the plain answer into another step. */
export async function askRole(
  role: string, question: string, evidence: string, onReceipt?: (summary: string) => void,
): Promise<string> {
  if (!role.trim() || !question.trim()) throw Error("请选择岗位并填写问题");
  const snapshot = await status();
  const target = chosen ?? snapshot.models.find(m => m.selection)?.selection;
  if (!target) throw Error("请在模型中心将可用的 API 模型加入本机内置大脑");
  if (!snapshot.models.some(m => m.selection === target)) {
    throw Error("选定模型已变更，请到模型中心重新选择");
  }
  chosen = target;
  const result = await consult(target, role, question, evidence);
  if (onReceipt) {
    onReceipt(result.receipt);
    return result.text;
  }
  return result.text + "\n\n" + result.receipt;
}

const probeQuestion = "请只回答 23 加 19 的结果，使用阿拉伯数字。";
let probing = false;
let showingProbe = false;
let repaintProbe: (()=>void) | undefined;

export function renderModelCenter(root: HTMLElement): void {
  root.innerHTML = `
    <section class="pr-model" aria-label="模型中心">
      <header><strong>模型中心</strong>
        <button type="button" data-manage>管理模型</button>
        <button type="button" data-refresh>刷新配置</button>
      </header>
      <p data-status role="status">正在读取本机配置…</p>
      <div data-content hidden>
        <label>智库直连模型 <select data-target aria-label="智库直连模型"></select></label>
        <p>选择仅在本次会话生效，保留岗位原账号。智库只提交当前问题与所选文字材料，不读取聊天记录，不调用电脑、CLI 或 MCP。</p>
        <div data-models></div>
        <p data-tools></p>
        <p data-recent></p>
        <details ${showingProbe?"open":""}>
          <summary>验证文字直连</summary>
          <p>仅发起一次试问「${probeQuestion}」，使用当前模型额度。费用由服务商结算，未返回时显示为 —。</p>
          <label><input type="checkbox" data-consent> 使用所选模型试问一次</label>
          <button type="button" data-probe disabled>发送一次试问</button>
          <output aria-live="polite"></output>
        </details>
      </div>
    </section>`;
  const panel = root.querySelector<HTMLElement>(".pr-model")!;
  const el = <T extends HTMLElement = HTMLElement>(key: string) => panel.querySelector<T>("[data-" + key + "]")!;
  const details=panel.querySelector("details")!;
  details.ontoggle=()=>{if(root.contains(panel))showingProbe=details.open;};
  el("manage").onclick = () => window.dispatchEvent(new Event("prism-open-model-settings"));
  el("refresh").onclick = () => renderModelCenter(root);
  void status().then(snapshot => {
    if (!root.contains(panel)) return;
    const routes = snapshot.models.filter(m => !!m.selection);
    const select = el<HTMLSelectElement>("target");
    for (const model of snapshot.models) {
      const name = model.label && model.label !== model.model ? model.label + " · " + model.model : model.model;
      if (model.selection) select.add(new Option(name, model.selection));
      const row = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = name;
      const note = document.createElement("span");
      note.textContent = [
        model.selection ? "可选直连" : "未加入本机直连",
        model.vision ? "已配置图片输入" : "文字输入",
      ].join(" · ");
      row.append(title, note);
      el("models").append(row);
    }
    el("content").hidden = false;
    el("tools").textContent = "本地 CLI 模型 " + snapshot.cliCount +
      " · 已启用 MCP 服务 " + snapshot.mcpEnabled +
      " · 注册工具启用 " + snapshot.toolEnabled + "/" + snapshot.toolTotal +
      " · 网关" + (snapshot.gatewayEnabled ? "已配置启用" : "已关闭") +
      "。图片输入标记来自配置，智库当前仅收文字。图片、视频制作请走对应岗位工具。";
    el("status").textContent = routes.length
      ? "已配置 " + snapshot.models.length + " 个 API 模型，其中 " + routes.length + " 个可选。刷新配置不会调用模型。"
      : "暂无可直连模型。请在管理模型中配置 API 并关联本机内置大脑。";
    const consent = el<HTMLInputElement>("consent");
    const probe = el<HTMLButtonElement>("probe");
    const output = panel.querySelector("output")!;
    select.disabled = !routes.length;
    if (chosen && !routes.some(m => m.selection === chosen)) {
      select.add(new Option("模型已变更，请重新选择", ""), 0);
      select.value = "";
    } else if (chosen) {
      select.value = chosen;
    } else if (select.value) {
      chosen = select.value;
    }
    const reset = () => {
      consent.checked = false;
      consent.disabled = !select.value;
      probe.disabled = true;
      output.textContent = probing?"等待模型答复…":"";
      if(probing)select.disabled=consent.disabled=true;
      const last = recent.get(select.value);
      el("recent").textContent = last ? "本次会话最近回执 · " + last : "";
    };
    const repaint=()=>{
      if(!root.contains(panel))return;
      select.disabled=!routes.length;
      reset();
    };
    repaintProbe=repaint;
    reset();
    select.onchange = () => {
      if (select.value) chosen = select.value;
      reset();
    };
    consent.onchange = () => { probe.disabled = !consent.checked || !select.value; };
    probe.onclick = async () => {
      if (!consent.checked || !select.value || probing) return;
      probing = true;
      const target = select.value;
      probe.disabled = select.disabled = consent.disabled = true;
      consent.checked = false;
      el<HTMLButtonElement>("refresh").disabled = true;
      output.textContent = "等待模型答复…";
      try {
        const result = await consult(target, "文字验证", probeQuestion, "");
        const verdict = result.text.trim() === "42" ? "文字试问通过" : "已收到答复，结果与预期 42 不符";
        recent.set(target, verdict+" · "+result.receipt);
        output.textContent = verdict;
        el("recent").textContent = "本次会话最近回执 · " + recent.get(target);
      } catch (error) {
        recent.set(target, "文字试问失败，请核对连接和模型状态");
        output.textContent = String(error);
      } finally {
        probing = false;
        if(repaintProbe!==repaint)repaintProbe?.();
        select.disabled = consent.disabled = el<HTMLButtonElement>("refresh").disabled = false;
      }
    };
  }).catch(error => {
    el("status").textContent = "无法读取模型配置。请稍后重试，或检查本机模型连接。";
  });
}

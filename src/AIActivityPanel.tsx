import { useEffect, useRef, type FormEvent, type RefObject } from "react";
import { ArrowUp, Check, Circle, Square, Sparkles } from "lucide-react";
import type { Project } from "../shared/workspace";
import TurnstileWidget from "./TurnstileWidget";

type Props = {
  project: Project | null;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  onToken: (token: string | null) => void;
  token: string | null;
  turnstileEpoch: number;
  busy: boolean;
  generating: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  error: string | null;
};

const STATUS_LABEL = { running: "处理中", succeeded: "已完成", failed: "失败", interrupted: "已中断" };

export default function AIActivityPanel(props: Props) {
  const { project, generating, busy } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const latest = project?.generations.at(-1);
  useEffect(() => {
    follow.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [project?.id]);
  useEffect(() => {
    if (follow.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [latest?.content, latest?.status, latest?.steps.length, latest?.retries?.length, project?.generations.length]);

  return (
    <aside className="ai-panel" aria-label="AI 处理记录">
      <div className="ai-panel-head">
        <span className="ai-panel-icon"><Sparkles size={16} /></span>
        <div><strong>AI 助手</strong><small>处理进度与应用迭代</small></div>
        {generating && <span className="ai-live"><span className="spinner" />处理中</span>}
      </div>
      <div className="ai-history" ref={scrollRef} onScroll={() => {
        const node = scrollRef.current;
        if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
      }}>
        {!project?.generations.length ? (
          <div className="ai-welcome">
            <Sparkles size={26} />
            <h2>{project?.spec ? "继续完善你的应用" : "从一个想法开始"}</h2>
            <p>{project?.spec ? "在下方描述要增加的字段、筛选或其他调整，AI 会更新当前应用。" : "提交需求后，这里会实时显示处理步骤、模型正文和应用结构。"}</p>
          </div>
        ) : project.generations.map((generation) => (
          <section className="ai-turn" key={generation.id} aria-label={generation.mode === "create" ? "生成记录" : "迭代记录"}>
            <div className="ai-user-message"><small>{generation.mode === "create" ? "创建应用" : "迭代应用"}</small><p>{generation.prompt}</p></div>
            <div className="ai-turn-status">
              <Sparkles size={13} /><strong>AI 处理</strong>
              <span className={`ai-status ${generation.status}`}>{STATUS_LABEL[generation.status]}</span>
            </div>
            <details className="ai-steps" open>
              <summary>思考与处理步骤 <span>步骤摘要</span></summary>
              <ol>{generation.steps.map((step, index) => (
                <li key={index}>
                  {step.stage === "completed" ? <Check size={12} /> : <Circle size={9} />}
                  <span>{step.message}</span>
                </li>
              ))}</ol>
            </details>
            {generation.summary && <p className="ai-summary">{generation.summary}</p>}
            {generation.content && (
              <details className="ai-output" open={generation.status === "running" || generation.status === "failed" || generation.status === "interrupted"}>
                <summary>模型正文 <span>{generation.content.length} 字符</span></summary>
                <pre>{generation.content}</pre>
              </details>
            )}
            {(generation.corrections ?? []).map((text, index) => (
              <details className="ai-output" key={index} open={generation.status !== "succeeded"}>
                <summary>自动修正正文 <span>{text.length} 字符</span></summary>
                <pre>{text}</pre>
              </details>
            ))}
            {generation.retries.map((text, index) => (
              <details className="ai-output" key={`retry-${index}`} open={generation.status !== "succeeded"}>
                <summary>重新生成正文 <span>{text.length} 字符</span></summary>
                <pre>{text}</pre>
              </details>
            ))}
            {generation.appSpec && (
              <details className="ai-output">
                <summary>已应用的结构 <span>{generation.appSpec.fields.length} 个字段</span></summary>
                <pre>{JSON.stringify(generation.appSpec, null, 2)}</pre>
              </details>
            )}
            {generation.error && <p className="inline-error" role="alert">{generation.error}</p>}
            <small className="ai-turn-time">{new Date(generation.startedAt).toLocaleString("zh-CN")}</small>
          </section>
        ))}
      </div>
      {project ? (
        <form className="ai-composer" onSubmit={props.onSubmit}>
          <label htmlFor="ai-prompt">{project.spec ? "继续迭代当前应用" : "补充需求或重试生成"}</label>
          <textarea
            id="ai-prompt"
            ref={props.inputRef}
            value={props.value}
            onChange={(event) => props.onChange(event.target.value.slice(0, 1600))}
            placeholder={project.spec ? "例如：增加优先级字段，支持按优先级筛选" : "描述要生成的应用，或重新提交上一次需求"}
            rows={3}
            maxLength={1600}
            disabled={busy}
          />
          <div className="ai-composer-meta"><span>处理记录保存在此设备</span><span>{props.value.length}/1600</span></div>
          {props.error && <p className="inline-error" role="alert">{props.error}</p>}
          {!busy && <TurnstileWidget key={props.turnstileEpoch} onToken={props.onToken} />}
          <div className="ai-composer-actions">
            {generating ? (
              <button type="button" className="outline-button" onClick={props.onCancel}><Square size={12} />停止处理</button>
            ) : (
              <button type="submit" className="primary-small" disabled={busy || !props.token || props.value.trim().length < 8}>
                {project.spec ? "发送并更新" : "生成应用"}<ArrowUp size={14} />
              </button>
            )}
          </div>
        </form>
      ) : <div className="ai-panel-note">在中间填写需求，开始生成你的应用。</div>}
    </aside>
  );
}

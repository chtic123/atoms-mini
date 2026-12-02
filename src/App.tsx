import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  CircleHelp,
  ClipboardList,
  Database,
  Filter,
  LayoutGrid,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { keepsFieldTypes, type AppField } from "../shared/app-spec";
import { MAX_GENERATIONS, MAX_MODEL_TEXT, type Generation } from "../shared/generation";
import {
  emptyWorkspace,
  loadWorkspace,
  saveWorkspace,
  type AppRecord,
  type Project,
  type Workspace,
  STORAGE_KEY,
} from "../shared/workspace";
import TurnstileWidget from "./TurnstileWidget";
import AIActivityPanel from "./AIActivityPanel";
import { generateStream, GenerationError } from "./generate-stream";

const EXAMPLES = [
  "做一个任务清单，包含任务名称、截止日期、优先级和完成状态，支持按状态筛选",
  "我想记录每月的家庭支出，包含金额、类别、日期和备注，可以按类别查找",
  "创建一个读书清单，记录书名、作者、阅读状态和评分，方便搜索和筛选",
];

const ERROR_TEXT: Record<string, string> = {
  AI_DISABLED: "生成服务暂时关闭，请稍后再试。",
  AI_REMOTE_REQUIRED: "当前本地模式不会调用 Workers AI。开通 workers.dev 后运行 npm run dev:remote，或配置 OpenAI 兼容模型。",
  TURNSTILE_NOT_CONFIGURED: "服务端还没有配置 Turnstile Secret，请联系项目维护者。",
  TURNSTILE_REJECTED: "人机验证已失效，请重新验证后再试。",
  TURNSTILE_UNAVAILABLE: "人机验证服务暂不可用，请稍后重试。",
  RATE_LIMITED: "请求太频繁，请稍等一分钟后再试。",
  AI_TIMEOUT: "模型生成超时。你的需求已保留，可以再试一次。",
  AI_PROVIDER_NOT_CONFIGURED: "模型服务还没有配置完整，请联系项目维护者。",
  AI_PROVIDER_UNSUPPORTED: "当前模型服务配置不可用。",
  AI_INVALID_JSON: "模型返回格式异常，请重试。",
  APP_SPEC_INVALID: "模型生成的应用结构不符合要求，请重试。",
  AI_PROVIDER_ERROR: "生成服务暂时不可用，请稍后重试。",
};

function now(): string {
  return new Date().toISOString();
}

function newId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();

  // randomUUID is unavailable on some non-secure LAN origins. Keep IDs usable there too.
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function valueForField(field: AppField): unknown {
  if (field.type === "boolean") return false;
  if (field.type === "select") return field.options?.[0] || "";
  return "";
}

function isCompletedValue(field: AppField, value: unknown): boolean {
  if (field.type === "boolean") return Boolean(value);
  if (field.type !== "select") return false;
  return /^(已完成|完成|done|completed|complete|closed)$/i.test(String(value || "").trim());
}


function displayDate(value: string): string {
  if (!value) return "—";
  const date = new Date(value + (value.length === 10 ? "T00:00:00" : ""));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(date);
}

function App() {
  const [initial] = useState(() => loadWorkspace());
  const [workspace, setWorkspace] = useState<Workspace>(() => ({
    ...initial.workspace,
    currentProjectId: initial.workspace.projects.find(
      (project) => project.id === initial.workspace.currentProjectId,
    )?.id ?? initial.workspace.projects[0]?.id ?? null,
  }));
  const [storageIssue, setStorageIssue] = useState<string | null>(initial.issue);
  const [corruptRaw, setCorruptRaw] = useState<string | null>(initial.rawValue);
  const [showGenerator, setShowGenerator] = useState(initial.workspace.projects.length === 0);
  const [prompt, setPrompt] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileEpoch, setTurnstileEpoch] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filterField, setFilterField] = useState("");
  const [filterValue, setFilterValue] = useState("");
  const [editor, setEditor] = useState<{ record: AppRecord | null; values: Record<string, unknown> } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState("本地保存");
  const [savedAt, setSavedAt] = useState<string | null>(workspace.updatedAt);
  const [iterationPrompt, setIterationPrompt] = useState("");
  const [runningProjectId, setRunningProjectId] = useState<string | null>(null);
  const workspaceRef = useRef(workspace);
  const requestRef = useRef<AbortController | null>(null);
  const flushRef = useRef<(() => void) | null>(null);
  const aiInputRef = useRef<HTMLTextAreaElement>(null);

  const selectedProject = workspace.projects.find((project) => project.id === workspace.currentProjectId) || null;
  const activeProject = selectedProject?.spec ? { ...selectedProject, spec: selectedProject.spec } : null;

  const persist = useCallback((next: Workspace | ((current: Workspace) => Workspace)) => {
    const updated = { ...(typeof next === "function" ? next(workspaceRef.current) : next), updatedAt: now() };
    workspaceRef.current = updated;
    setWorkspace(updated);
    if (corruptRaw) {
      setSaveMessage("原始损坏数据已保留，请备份并重置后再保存。");
      return;
    }
    const result = saveWorkspace(updated);
    if (result.ok) {
      setStorageIssue(null);
      setCorruptRaw(null);
      setSaveMessage("已保存到此设备");
      setSavedAt(updated.updatedAt);
    } else {
      setSaveMessage(result.message);
      setStorageIssue(result.message);
    }
  }, [corruptRaw]);

  useEffect(() => {
    if (initial.workspace.projects.length > 0 && !initial.issue) persist((current) => current);
  }, [initial, persist]);

  useEffect(() => {
    const saveOnExit = () => {
      flushRef.current?.();
      if (!corruptRaw) saveWorkspace(workspaceRef.current);
    };
    window.addEventListener("pagehide", saveOnExit);
    return () => {
      window.removeEventListener("pagehide", saveOnExit);
      flushRef.current?.();
      requestRef.current?.abort();
    };
  }, [corruptRaw]);

  const setActiveProject = useCallback((projectId: string) => {
    const next = { ...workspace, currentProjectId: projectId, updatedAt: now() };
    persist(next);
    setShowGenerator(false);
    setQuery("");
    setFilterValue("");
    setFilterField("");
    setEditor(null);
    setIterationPrompt("");
    setGenerateError(null);
  }, [persist, workspace]);

  const requestGeneration = async (userPrompt: string, target?: Project) => {
    if (requestRef.current) return;
    setGenerateError(null);
    const trimmedPrompt = userPrompt.trim();
    if (trimmedPrompt.length < 8) {
      setGenerateError("请再多描述一点，至少输入 8 个字。");
      return;
    }
    if (!turnstileToken) {
      setGenerateError("请先完成下方的人机验证。");
      return;
    }
    if (corruptRaw) {
      setGenerateError("请先下载损坏数据的备份并重置本地工作区，再生成应用。");
      return;
    }
    if (!target && workspaceRef.current.projects.length >= 30) {
      setGenerateError("最多保存 30 个应用，请先删除不再使用的应用。");
      return;
    }
    if (target && target.generations.length >= MAX_GENERATIONS) {
      setGenerateError("当前应用已保存 100 次处理记录，请新建应用继续使用。");
      return;
    }

    const stamp = now();
    const projectId = target?.id ?? newId();
    let generation: Generation = {
      id: newId(), mode: target?.spec ? "modify" : "create",
      prompt: trimmedPrompt, status: "running", content: "", corrections: [], retries: [], startedAt: stamp,
      steps: [{ stage: "queued", message: "已提交需求，等待生成服务校验。", at: stamp }],
    };
    const controller = new AbortController();
    requestRef.current = controller;
    setRunningProjectId(projectId);
    setIsGenerating(true);
    setShowGenerator(false);
    setEditor(null);
    clearFilters();
    persist((current) => ({
      ...current,
      currentProjectId: projectId,
      projects: target
        ? current.projects.map((project) => project.id === projectId ? {
          ...project, updatedAt: stamp, generations: [...project.generations, generation],
        } : project)
        : [{
          id: projectId, spec: null, originalPrompt: trimmedPrompt, records: [],
          createdAt: stamp, updatedAt: stamp, generations: [generation],
        }, ...current.projects],
    }));
    setPrompt("");
    setIterationPrompt("");
    let dirty = false;
    const flush = () => {
      if (!dirty) return;
      dirty = false;
      const snapshot = generation;
      persist((current) => ({
        ...current,
        projects: current.projects.map((project) => project.id === projectId ? {
          ...project,
          updatedAt: now(),
          generations: project.generations.map((item) => item.id === snapshot.id ? snapshot : item),
        } : project),
      }));
    };
    let pageExited = false;
    flushRef.current = () => {
      pageExited = true;
      if (generation.status === "running") {
        generation = {
          ...generation,
          status: "interrupted",
          finishedAt: now(),
          error: "页面已关闭或刷新，本次处理已中断。可以继续输入需求重试。",
          steps: [...generation.steps, { stage: "interrupted", message: "页面已关闭或刷新，保留已收到的处理记录。", at: now() }],
        };
        dirty = true;
      }
      flush();
      controller.abort();
    };
    const flushTimer = setInterval(flush, 200);
    let clientTimedOut = false;
    const timeout = setTimeout(() => { clientTimedOut = true; controller.abort(); }, 110_000);
    try {
      await generateStream(target?.spec ? {
        mode: "modify", prompt: trimmedPrompt, turnstileToken, currentSpec: target.spec,
      } : { mode: "create", prompt: trimmedPrompt, turnstileToken }, (event) => {
        if (event.type === "started") generation = { ...generation, requestId: event.requestId };
        if (event.type === "progress") generation = {
          ...generation, steps: [...generation.steps, { stage: event.stage, message: event.message, at: now() }],
        };
        if (event.type === "delta") {
          if (generation.content.length + event.text.length > MAX_MODEL_TEXT) throw new GenerationError("模型正文过长，未应用结果。");
          generation = { ...generation, content: generation.content + event.text };
        }
        if (event.type === "retry") {
          generation = { ...generation, retries: [...generation.retries, event.text] };
        }
        if (event.type === "result") {
          if (target?.spec && !keepsFieldTypes(target.spec, event.appSpec)) throw new GenerationError("更新改变了已有字段类型，未应用修改。");
          generation = {
            ...generation, status: "succeeded", summary: event.summary, appSpec: event.appSpec,
            finishedAt: now(),
            steps: [...generation.steps, { stage: "completed", message: "应用结构校验通过，已应用到工作台并保留原有记录。", at: now() }],
          };
          const snapshot = generation;
          persist((current) => ({
            ...current,
            projects: current.projects.map((project) => project.id === projectId ? {
              ...project,
              spec: event.appSpec,
              originalPrompt: generation.mode === "create" ? trimmedPrompt : project.originalPrompt,
              records: project.records.map((record) => ({
                ...record,
                values: {
                  ...Object.fromEntries(event.appSpec.fields.map((field) => [field.id, valueForField(field)])),
                  ...record.values,
                },
              })),
              updatedAt: now(),
              generations: project.generations.map((item) => item.id === snapshot.id ? snapshot : item),
            } : project),
          }));
          if (workspaceRef.current.currentProjectId === projectId) {
            clearFilters();
            setEditor(null);
          }
          dirty = false;
          return;
        }
        dirty = true;
        if (event.type !== "delta") flush();
      }, controller.signal);
    } catch (error) {
      const interrupted = !clientTimedOut && (controller.signal.aborted || (error instanceof GenerationError && error.code === "STREAM_INTERRUPTED"));
      const message = clientTimedOut ? "处理连接超时，已保留收到的内容，请重试。"
        : pageExited ? "页面已关闭或刷新，本次处理已中断。可以继续输入需求重试。"
        : interrupted ? "处理已停止或连接中断，原有应用保持可用。可以继续输入需求重试。"
        : error instanceof GenerationError ? (error.message || ERROR_TEXT[error.code] || "生成失败，请重试。")
        : "处理流中断或格式异常，已保留收到的内容，请重试。";
      generation = {
        ...generation, status: interrupted ? "interrupted" : "failed", error: message,
        finishedAt: now(),
        steps: pageExited ? generation.steps : [...generation.steps, { stage: interrupted ? "interrupted" : "failed", message, at: now() }],
      };
      dirty = true;
      flush();
      if (workspaceRef.current.currentProjectId === projectId) setIterationPrompt(trimmedPrompt);
    } finally {
      flush();
      clearInterval(flushTimer);
      clearTimeout(timeout);
      flushRef.current = null;
      requestRef.current = null;
      setIsGenerating(false);
      setRunningProjectId(null);
      setTurnstileToken(null);
      setTurnstileEpoch((value) => value + 1);
    }
  };

  const handleGenerate = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void requestGeneration(prompt);
  };

  const handleIterate = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selectedProject) void requestGeneration(iterationPrompt, selectedProject);
  };

  const startNewApp = () => {
    setPrompt("");
    setGenerateError(null);
    setShowGenerator(true);
    setEditor(null);
  };

  const deleteProject = (project: Project) => {
    if (isGenerating) return;
    if (!window.confirm(`删除应用“${project.spec?.title || project.originalPrompt.slice(0, 24)}”？该应用及其 ${project.records.length} 条记录和 AI 处理记录将一并删除，此操作无法撤销。`)) return;

    const projects = workspace.projects.filter((item) => item.id !== project.id);
    const deletingCurrentProject = workspace.currentProjectId === project.id;
    persist({
      ...workspace,
      projects,
      currentProjectId: deletingCurrentProject ? projects[0]?.id ?? null : workspace.currentProjectId,
    });
    if (deletingCurrentProject) {
      setQuery("");
      setFilterField("");
      setFilterValue("");
      setEditor(null);
      setFormError(null);
    }
    if (projects.length === 0) startNewApp();
  };

  const updateRecord = (recordId: string, values: Record<string, unknown>) => {
    if (!activeProject) return;
    const stamp = now();
    const updatedProject = {
      ...activeProject,
      updatedAt: stamp,
      records: activeProject.records.map((record) =>
        record.id === recordId ? { ...record, values, updatedAt: stamp } : record,
      ),
    };
    persist({
      ...workspace,
      currentProjectId: activeProject.id,
      projects: workspace.projects.map((project) => project.id === activeProject.id ? updatedProject : project),
    });
  };

  const deleteRecord = (record: AppRecord) => {
    if (!activeProject) return;
    const titleField = activeProject.spec.fields.find((field) => field.type === "text") || activeProject.spec.fields[0];
    const title = safeText(record.values[titleField.id]);
    if (!window.confirm("删除“" + title + "”？此操作无法撤销。")) return;
    const stamp = now();
    const updatedProject = {
      ...activeProject,
      updatedAt: stamp,
      records: activeProject.records.filter((item) => item.id !== record.id),
    };
    persist({
      ...workspace,
      projects: workspace.projects.map((project) => project.id === activeProject.id ? updatedProject : project),
    });
  };

  const saveRecord = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeProject || !editor) return;
    setFormError(null);

    const values: Record<string, unknown> = {};
    for (const field of activeProject.spec.fields) {
      const raw = editor.values[field.id];
      if (field.type === "boolean") {
        values[field.id] = Boolean(raw);
        continue;
      }
      const text = raw === null || raw === undefined ? "" : String(raw).trim();
      if (field.required && !text) {
        setFormError("请填写必填字段：“" + field.label + "”。");
        return;
      }
      if (field.type === "number" && text) {
        const number = Number(text);
        if (!Number.isFinite(number)) {
          setFormError("“" + field.label + "”需要填写有效数字。");
          return;
        }
        values[field.id] = number;
      } else {
        values[field.id] = text;
      }
    }

    const stamp = now();
    if (editor.record) {
      const updatedProject = {
        ...activeProject,
        updatedAt: stamp,
        records: activeProject.records.map((record) =>
          record.id === editor.record?.id ? { ...record, values, updatedAt: stamp } : record,
        ),
      };
      persist({
        ...workspace,
        projects: workspace.projects.map((project) => project.id === activeProject.id ? updatedProject : project),
      });
    } else {
      const record: AppRecord = { id: newId(), values, createdAt: stamp, updatedAt: stamp };
      const updatedProject = { ...activeProject, updatedAt: stamp, records: [record, ...activeProject.records] };
      persist({
        ...workspace,
        projects: workspace.projects.map((project) => project.id === activeProject.id ? updatedProject : project),
      });
    }
    setEditor(null);
  };

  const visibleRecords = useMemo(() => {
    if (!activeProject) return [];
    const spec = activeProject.spec;
    const searchFields = spec.view.searchFields.length ? spec.view.searchFields : spec.fields.map((field) => field.id);
    const needle = query.trim().toLocaleLowerCase();
    return activeProject.records.filter((record) => {
      const matchesQuery = !needle || searchFields.some((id) => safeText(record.values[id]).toLocaleLowerCase().includes(needle));
      const matchesFilter = !filterField || !filterValue || safeText(record.values[filterField]) === filterValue;
      return matchesQuery && matchesFilter;
    });
  }, [activeProject, filterField, filterValue, query]);

  const filterOptions = useMemo(() => {
    if (!activeProject || !filterField) return [];
    const field = activeProject.spec.fields.find((item) => item.id === filterField);
    const configured = field?.options || [];
    const values = activeProject.records.map((record) => safeText(record.values[filterField])).filter((value) => value !== "—");
    const defaults = field?.type === "boolean" ? ["是", "否"] : [];
    return [...new Set([...defaults, ...configured, ...values])];
  }, [activeProject, filterField]);

  const completeField = activeProject?.spec.fields.find((field) => field.type === "boolean")
    || activeProject?.spec.fields.find((field) =>
      field.type === "select"
      && /完成|状态|status|done/i.test(field.label)
      && (field.options || []).some((option) => isCompletedValue(field, option)),
    )
    || null;
  const completedCount = activeProject && completeField
    ? activeProject.records.filter((record) => isCompletedValue(completeField, record.values[completeField.id])).length
    : 0;

  const downloadBackup = () => {
    if (!corruptRaw) return;
    const blob = new Blob([corruptRaw], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "atoms-mini-workspace-backup.json";
    link.click();
    URL.revokeObjectURL(url);
  };

  const resetBrokenWorkspace = () => {
    if (!window.confirm("先前损坏的数据已可下载备份。确定清除此设备上的工作区并重新开始吗？")) return;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      setStorageIssue(null);
      setCorruptRaw(null);
      const empty = emptyWorkspace();
      workspaceRef.current = empty;
      setWorkspace(empty);
      setShowGenerator(true);
      setSaveMessage("工作区已重置");
    } catch {
      setStorageIssue("无法清除浏览器中的旧工作区数据。");
    }
  };

  const openEditor = (record: AppRecord | null) => {
    if (!activeProject) return;
    const values = record
      ? { ...record.values }
      : Object.fromEntries(activeProject.spec.fields.map((field) => [field.id, valueForField(field)]));
    setFormError(null);
    setEditor({ record, values });
  };

  const toggleComplete = (record: AppRecord) => {
    if (!completeField) return;
    if (completeField.type === "boolean") {
      updateRecord(record.id, { ...record.values, [completeField.id]: !Boolean(record.values[completeField.id]) });
      return;
    }
    const options = completeField.options || [];
    const currentIsDone = isCompletedValue(completeField, record.values[completeField.id]);
    const nextValue = currentIsDone
      ? options.find((option) => /待办|未完成|进行中|todo|open|pending|doing/i.test(option)) || options[0]
      : options.find((option) => isCompletedValue(completeField, option));
    if (nextValue) updateRecord(record.id, { ...record.values, [completeField.id]: nextValue });
  };

  const clearFilters = () => {
    setQuery("");
    setFilterValue("");
    setFilterField("");
  };

  const generatorForm = (
    <section className="prompt-card">
      <div className="prompt-card-top">
        <div>
          <div className="card-kicker">描述你的应用</div>
          <h2>你想管理什么？</h2>
        </div>
        <Sparkles size={18} className="prompt-card-sparkle" />
      </div>

      <form onSubmit={handleGenerate}>
        <label className="sr-only" htmlFor="app-prompt">应用需求</label>
        <textarea
          id="app-prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value.slice(0, 1600))}
          placeholder="例如：做一个项目任务看板，记录名称、截止日期、优先级和完成情况……"
          maxLength={1600}
          rows={5}
        />
        <div className="prompt-meta">
          <span>描述得越具体，生成结果越贴合</span>
          <span>{prompt.length}/1600</span>
        </div>

        <div className="examples">
          <span className="examples-label">试试这些</span>
          {EXAMPLES.map((example, index) => (
            <button className="example-chip" type="button" key={example} onClick={() => { setPrompt(example); setGenerateError(null); }}>
              <span>0{index + 1}</span>{example}
            </button>
          ))}
        </div>

        <div className="form-footer">
          <TurnstileWidget key={turnstileEpoch} onToken={setTurnstileToken} />
          <button className="generate-button" type="submit" disabled={isGenerating || !turnstileToken || prompt.trim().length < 8}>
            {isGenerating ? <span className="spinner" /> : <Sparkles size={16} />}
            {isGenerating ? "正在生成" : "生成应用"}
            {!isGenerating && <ArrowRight size={15} />}
          </button>
        </div>

        {generateError && <div className="inline-error" role="alert">{generateError}</div>}
        <p className="privacy-line"><ShieldCheck size={13} />只生成经过校验的数据结构，不执行模型生成的代码。</p>
      </form>
    </section>
  );

  return (
    <div className="app-frame">
      <header className="topbar">
        <button className="brand-button" onClick={() => { setShowGenerator(false); }} aria-label="返回工作台">
          <span className="brand-mark"><span /><span /><span /><span /></span>
          <span className="brand-name">atoms<span>mini</span></span>
        </button>
        <div className="topbar-right">
          <span className="local-chip"><span className="status-dot" />无需登录</span>
        </div>
      </header>

      {storageIssue && (
        <div className="storage-warning">
          <AlertTriangle size={17} />
          <span>{storageIssue}</span>
          {corruptRaw && <button onClick={downloadBackup}>下载原始备份</button>}
          {corruptRaw && <button className="warning-reset" onClick={resetBrokenWorkspace}>重置本地工作区</button>}
        </div>
      )}

      {workspace.projects.length === 0 ? (
        <main className="generator-page">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" />从一句话开始</div>
            <h1>把想法，变成<br /><em>马上能用的小应用。</em></h1>
            <p className="hero-lede">描述你想整理什么。Atoms 会搭好结构，让你直接开始使用。</p>
            <div className="hero-proof">
              <span><Check size={14} />字段按需生成</span>
              <span><Check size={14} />预览真实可操作</span>
              <span><Check size={14} />数据留在本机</span>
            </div>
          </div>

          {generatorForm}

          <div className="hero-aside">
            <div className="aside-orbit orbit-one" />
            <div className="aside-orbit orbit-two" />
            <div className="aside-orbit orbit-three" />
            <div className="aside-card">
              <div className="aside-card-head"><span className="tiny-dot" />一个清晰的起点</div>
              <div className="mock-title">轻量应用，刚刚好。</div>
              <div className="mock-row"><span className="mock-icon violet"><ClipboardList size={15} /></span><span>任务清单</span><span className="mock-count">04</span></div>
              <div className="mock-row"><span className="mock-icon green"><Database size={15} /></span><span>费用记录</span><span className="mock-count">12</span></div>
              <div className="mock-row"><span className="mock-icon orange"><LayoutGrid size={15} /></span><span>读书计划</span><span className="mock-count">08</span></div>
              <div className="aside-card-foot"><span>结构化生成</span><span>本地保存</span></div>
            </div>
            <div className="floating-note"><span className="floating-check"><Check size={13} /></span><span>刷新后，数据依然在</span></div>
            <p className="aside-caption">从列表与数据管理开始。<br />轻巧、具体、马上可用。</p>
          </div>

        </main>
      ) : (
        <main className="workspace-page">
          <aside className="workspace-sidebar">
            <div className="sidebar-label">你的工作区</div>
            <button className="new-project-button" onClick={startNewApp}><Plus size={16} />新建应用</button>
            <div className="sidebar-divider" />
            <div className="sidebar-label">最近使用</div>
            <div className="project-nav">
              {workspace.projects.map((project) => (
                <div className={!showGenerator && project.id === activeProject?.id ? "project-nav-item active" : "project-nav-item"} key={project.id}>
                  <button className="project-nav-open" onClick={() => setActiveProject(project.id)}>
                    <span className="project-nav-icon"><LayoutGrid size={15} /></span>
                    <span className="project-nav-text">
                      <strong>{project.spec?.title || project.originalPrompt.slice(0, 24)}</strong>
                      <small>{project.spec ? `${project.records.length} 条记录` : project.generations.at(-1)?.status === "running" ? "生成中…" : "待完成应用"}</small>
                    </span>
                    {!showGenerator && project.id === activeProject?.id && <span className="nav-current" />}
                  </button>
                  <button
                    className="project-nav-delete"
                    onClick={() => deleteProject(project)}
                    aria-label={`删除应用“${project.spec?.title || project.originalPrompt.slice(0, 24)}”`}
                    title={isGenerating ? "请等待应用生成完成后再删除" : "删除应用"}
                    disabled={isGenerating}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
            <div className="sidebar-bottom">
              <div className="local-storage-card">
                <span className="storage-card-icon"><Database size={15} /></span>
                <span><strong>仅保存在此设备</strong><small>数据不会上传到云端</small></span>
              </div>
              <a href="https://help.atoms.dev/zh" target="_blank" rel="noreferrer" className="help-link"><CircleHelp size={15} />使用说明</a>
            </div>
          </aside>

          {showGenerator ? (
            <section className="workspace-content workspace-generator">
              <div className="workspace-breadcrumb">
                <button onClick={() => setShowGenerator(false)}>应用工作台</button><span>/</span><strong>新建应用</strong>
              </div>
              <div className="workspace-title-row">
                <div>
                  <div className="workspace-kicker"><Sparkles size={12} />从一句话开始</div>
                  <h1>新建应用</h1>
                  <p>描述你想整理什么，生成后就可以开始添加记录。</p>
                </div>
              </div>
              {generatorForm}
            </section>
          ) : !activeProject ? (
            <section className="workspace-content workspace-pending">
              <div className="workspace-breadcrumb"><span>应用工作台</span><span>/</span><strong>生成应用</strong></div>
              <div className="pending-application">
                <span className="pending-icon">{isGenerating && runningProjectId === selectedProject?.id ? <span className="spinner" /> : <Sparkles size={26} />}</span>
                <h1>{isGenerating && runningProjectId === selectedProject?.id ? "正在搭建你的应用" : "应用尚未生成完成"}</h1>
                <p>{isGenerating && runningProjectId === selectedProject?.id ? "处理进度会实时显示在右侧。应用结构校验通过后，这里会自动展示可用的应用。" : "已保留你的需求和处理记录，可以在右侧补充需求或重新生成。"}</p>
                {selectedProject && <blockquote>{selectedProject.originalPrompt}</blockquote>}
              </div>
            </section>
          ) : (
          <section className="workspace-content">
            <div className="workspace-breadcrumb">
              <button onClick={startNewApp}>应用工作台</button><span>/</span><strong>{activeProject.spec.title}</strong>
            </div>
            <div className="workspace-title-row">
              <div>
                <div className="workspace-kicker"><span className="workspace-kicker-dot" />你的应用</div>
                <h1>{activeProject.spec.title}</h1>
                <p>{activeProject.spec.description || "轻松整理你的日常事项。"}</p>
              </div>
              <button className="outline-button" onClick={() => aiInputRef.current?.focus()}>
                <Sparkles size={15} />迭代应用
              </button>
            </div>

            <div className="summary-grid">
              <div className="summary-card">
                <span className="summary-icon purple"><ClipboardList size={17} /></span>
                <div><span>全部记录</span><strong>{activeProject.records.length.toString().padStart(2, "0")}</strong></div>
                <small>本地工作区</small>
              </div>
              <div className="summary-card">
                <span className="summary-icon green"><CheckCheck size={17} /></span>
                <div><span>{completeField ? "已完成" : "筛选字段"}</span><strong>{completeField ? completedCount.toString().padStart(2, "0") : activeProject.spec.view.filterFields.length.toString().padStart(2, "0")}</strong></div>
                <small>{completeField ? "完成状态" : "按类别整理"}</small>
              </div>
              <div className="summary-card save-summary">
                <span className="summary-icon orange"><ShieldCheck size={17} /></span>
                <div><span>保存状态</span><strong className="saved-word">{saveMessage.startsWith("已保存") ? "已保存" : "本机存储"}</strong></div>
                <small>{savedAt ? "更新于 " + displayDate(savedAt.slice(0, 10)) : "自动保存"}</small>
              </div>
            </div>

            <div className="records-panel">
              <div className="records-panel-head">
                <div><div className="card-kicker">数据预览</div><h2>所有记录 <span>{visibleRecords.length}</span></h2></div>
                <button className="primary-small" onClick={() => openEditor(null)}><Plus size={15} />新增记录</button>
              </div>
              <div className="records-toolbar">
                <label className="search-box">
                  <Search size={16} />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索记录..." />
                  {query && <button aria-label="清除搜索" onClick={() => setQuery("")}><X size={14} /></button>}
                </label>
                <div className="filter-selects">
                  <label className="select-wrap">
                    <Filter size={14} />
                    <select value={filterField} onChange={(event) => { setFilterField(event.target.value); setFilterValue(""); }}>
                      <option value="">全部类别</option>
                      {activeProject.spec.view.filterFields.map((id) => {
                        const field = activeProject.spec.fields.find((item) => item.id === id);
                        return field ? <option key={id} value={id}>{field.label}</option> : null;
                      })}
                    </select>
                    <ChevronDown size={14} />
                  </label>
                  {filterField && (
                    <label className="select-wrap value-filter">
                      <select value={filterValue} onChange={(event) => setFilterValue(event.target.value)}>
                        <option value="">全部</option>
                        {filterOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                      </select>
                      <ChevronDown size={14} />
                    </label>
                  )}
                </div>
              </div>

              {activeProject.records.length > 0 ? (
                visibleRecords.length > 0 ? (
                  <div className="records-list">
                    <div className="record-list-head" style={{ gridTemplateColumns: "repeat(" + activeProject.spec.view.listFields.length + ", minmax(96px, 1fr)) 82px" }}>
                      {activeProject.spec.view.listFields.map((id) => {
                        const field = activeProject.spec.fields.find((item) => item.id === id);
                        return <span key={id}>{field?.label}</span>;
                      })}
                      <span className="actions-heading">操作</span>
                    </div>
                    {visibleRecords.map((record) => (
                      <div className="record-row" key={record.id} style={{ gridTemplateColumns: "repeat(" + activeProject.spec.view.listFields.length + ", minmax(96px, 1fr)) 82px" }}>
                        {activeProject.spec.view.listFields.map((id) => {
                          const field = activeProject.spec.fields.find((item) => item.id === id);
                          const value = record.values[id];
                          const isDone = completeField?.id === id && isCompletedValue(completeField, value);
                          return (
                            <span className={isDone ? "record-cell completed-cell" : "record-cell"} key={id}>
                              {field?.type === "boolean" || (field?.type === "select" && completeField?.id === id) ? (
                                <button
                                  className={isDone ? "boolean-pill is-yes" : "boolean-pill"}
                                  onClick={() => completeField?.id === id
                                    ? toggleComplete(record)
                                    : updateRecord(record.id, { ...record.values, [id]: !Boolean(value) })}
                                >
                                  {isDone ? <Check size={12} /> : <span className="empty-check" />}
                                  {field.type === "boolean" ? (Boolean(value) ? "是" : "否") : safeText(value)}
                                </button>
                              ) : field?.type === "select" ? (
                                <span className="value-pill">{safeText(value)}</span>
                              ) : field?.type === "date" ? (
                                <span className="date-value">{displayDate(safeText(value) === "—" ? "" : String(value))}</span>
                              ) : (
                                safeText(value)
                              )}
                            </span>
                          );
                        })}
                        <span className="record-actions">
                          {completeField && !activeProject.spec.view.listFields.includes(completeField.id) && (
                            <button className={isCompletedValue(completeField, record.values[completeField.id]) ? "quick-complete done" : "quick-complete"} title={isCompletedValue(completeField, record.values[completeField.id]) ? "标记为未完成" : "标记为完成"} onClick={() => toggleComplete(record)}>
                              <Check size={14} />
                            </button>
                          )}
                          <button title="编辑记录" onClick={() => openEditor(record)}><Pencil size={14} /></button>
                          <button title="删除记录" className="delete-action" onClick={() => deleteRecord(record)}><Trash2 size={14} /></button>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-state-icon"><Search size={20} /></span>
                    <strong>没有找到符合条件的记录</strong>
                    <span>试试修改搜索词或清除筛选条件。</span>
                    <button onClick={clearFilters}>清除筛选</button>
                  </div>
                )
              ) : (
                <div className="empty-state">
                  <span className="empty-state-icon"><ClipboardList size={20} /></span>
                  <strong>从第一条记录开始</strong>
                  <span>应用结构已经准备好，添加一条数据试试。</span>
                  <button onClick={() => openEditor(null)}><Plus size={14} />新增第一条记录</button>
                </div>
              )}

              <div className="records-panel-foot">
                <span><ShieldCheck size={13} />数据只存储在当前浏览器</span>
                <span>结构包含 {activeProject.spec.fields.length} 个字段</span>
              </div>
            </div>

            <div className="original-prompt">
              <span className="prompt-dot" />
              <span>根据你的描述生成</span>
              <p>{activeProject.originalPrompt}</p>
              <button onClick={() => aiInputRef.current?.focus()}><Pencil size={13} />继续迭代</button>
            </div>
          </section>
          )}
          <AIActivityPanel
            project={showGenerator ? null : selectedProject}
            value={iterationPrompt}
            onChange={setIterationPrompt}
            onSubmit={handleIterate}
            onCancel={() => requestRef.current?.abort()}
            onToken={setTurnstileToken}
            token={turnstileToken}
            turnstileEpoch={turnstileEpoch}
            busy={isGenerating}
            generating={isGenerating && runningProjectId === selectedProject?.id}
            inputRef={aiInputRef}
            error={generateError}
          />
        </main>
      )}

      <footer className="global-footer">
        <span>Atoms Mini</span>
        <span>应用定义由 AI 生成 · 记录留在你的浏览器</span>
        <a href="https://github.com/chtic123/atoms-mini" target="_blank" rel="noreferrer">项目源码 <ArrowRight size={13} /></a>
      </footer>

      {editor && activeProject && (
        <div className="modal-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditor(null); }}>
          <section className="editor-modal" role="dialog" aria-modal="true" aria-labelledby="editor-title">
            <div className="modal-head">
              <div><div className="card-kicker">{editor.record ? "编辑数据" : "新增数据"}</div><h2 id="editor-title">{editor.record ? "更新这条记录" : "添加一条记录"}</h2></div>
              <button className="modal-close" onClick={() => setEditor(null)} aria-label="关闭"><X size={18} /></button>
            </div>
            <form onSubmit={saveRecord}>
              <div className="field-grid">
                {activeProject.spec.fields.map((field) => (
                  <FieldInput
                    key={field.id}
                    field={field}
                    value={editor.values[field.id]}
                    onChange={(value) => setEditor((current) => current ? { ...current, values: { ...current.values, [field.id]: value } } : current)}
                  />
                ))}
              </div>
              {formError && <p className="form-error" role="alert">{formError}</p>}
              <div className="modal-actions">
                <button type="button" className="outline-button" onClick={() => setEditor(null)}>取消</button>
                <button type="submit" className="primary-small"><Check size={15} />保存记录</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: AppField; value: unknown; onChange: (value: unknown) => void }) {
  const id = "field-" + field.id;
  if (field.type === "boolean") {
    return (
      <label className="field-control boolean-control" htmlFor={id}>
        <span className="field-label">{field.label}{field.required && <i>*</i>}</span>
        <span className="boolean-input-row">
          <input id={id} type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} />
          <span>{Boolean(value) ? "是" : "否"}</span>
        </span>
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <label className="field-control" htmlFor={id}>
        <span className="field-label">{field.label}{field.required && <i>*</i>}</span>
        <span className="field-select-wrap">
          <select id={id} value={String(value ?? "")} onChange={(event) => onChange(event.target.value)}>
            {!field.required && <option value="">请选择</option>}
            {(field.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
          <ChevronDown size={14} />
        </span>
      </label>
    );
  }
  return (
    <label className="field-control" htmlFor={id}>
      <span className="field-label">{field.label}{field.required && <i>*</i>}</span>
      <input
        id={id}
        type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
        value={String(value ?? "")}
        onChange={(event) => onChange(event.target.value)}
        placeholder={"填写" + field.label}
        required={field.required}
        step={field.type === "number" ? "any" : undefined}
      />
    </label>
  );
}

export default App;

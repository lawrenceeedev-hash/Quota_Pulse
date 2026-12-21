import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Loader2,
  Pencil,
  Plus,
  Server,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CustomHttpFieldMapping,
  CustomProviderInput,
  CustomProviderPublic,
  QuotaSnapshot,
} from '@quota/shared';
import { formatPercent, getPrimaryWindow } from '../lib/format';

interface ProviderModalProps {
  open: boolean;
  providers: CustomProviderPublic[];
  onClose: () => void;
  onRefreshList: () => Promise<CustomProviderPublic[]>;
  onSave: (
    input: CustomProviderInput,
    existingId?: string,
  ) => Promise<CustomProviderPublic | null>;
  onDelete: (id: string) => Promise<boolean>;
  onTest: (
    id: string,
  ) => Promise<{ ok: boolean; snapshot?: QuotaSnapshot; error?: string }>;
}

type CustomKind = CustomProviderInput['kind'];

const KIND_OPTIONS: Array<{
  value: CustomKind;
  label: string;
  desc: string;
  defaultEndpoint: string;
}> = [
  {
    value: 'sub2api',
    label: 'Sub2API 兼容中转站',
    desc: '支持 /v1/usage 与余额/日统计查询（兼容 VexlAPI 等中转站）',
    defaultEndpoint: '/v1/usage',
  },
  {
    value: 'opencode_go',
    label: 'OpenCode Go 兼容',
    desc: '兼容 OpenCode Go 5h / 周 / 月滑动窗口订阅查询接口',
    defaultEndpoint: '',
  },
  {
    value: 'custom_http',
    label: '通用 HTTP JSON 接口',
    desc: '任意返回 JSON 的额度接口，按点路径映射余额、百分比与重置时间',
    defaultEndpoint: '',
  },
];

const ACCENT_PRESETS = [
  '#34d399',
  '#38bdf8',
  '#a78bfa',
  '#f59e0b',
  '#fb7185',
  '#2dd4bf',
];

interface FormState {
  name: string;
  subtitle: string;
  kind: CustomKind;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  authHeader: string;
  authPrefix: string;
  websiteUrl: string;
  accentColor: string;
  enabled: boolean;
  pollIntervalSec: number;
  fieldMapping: CustomHttpFieldMapping;
}

const EMPTY_FORM: FormState = {
  name: '',
  subtitle: '',
  kind: 'sub2api',
  baseUrl: '',
  endpointPath: '/v1/usage',
  apiKey: '',
  authHeader: 'Authorization',
  authPrefix: 'Bearer ',
  websiteUrl: '',
  accentColor: '#34d399',
  enabled: true,
  pollIntervalSec: 180,
  fieldMapping: {
    remainingPath: '',
    usedPath: '',
    limitPath: '',
    remainingPercentPath: '',
    usedPercentPath: '',
    resetsAtPath: '',
    planNamePath: '',
    unit: 'USD',
    windowLabel: '剩余额度',
  },
};

function formFromProvider(p: CustomProviderPublic): FormState {
  return {
    name: p.name,
    subtitle: p.subtitle ?? '',
    kind: p.kind,
    baseUrl: p.baseUrl,
    endpointPath: p.endpointPath ?? '',
    apiKey: '',
    authHeader: p.authHeader || 'Authorization',
    authPrefix: p.authPrefix ?? 'Bearer ',
    websiteUrl: p.websiteUrl ?? '',
    accentColor: p.accentColor || '#34d399',
    enabled: p.enabled,
    pollIntervalSec: p.pollIntervalSec || 180,
    fieldMapping: {
      remainingPath: p.fieldMapping?.remainingPath ?? '',
      usedPath: p.fieldMapping?.usedPath ?? '',
      limitPath: p.fieldMapping?.limitPath ?? '',
      remainingPercentPath: p.fieldMapping?.remainingPercentPath ?? '',
      usedPercentPath: p.fieldMapping?.usedPercentPath ?? '',
      resetsAtPath: p.fieldMapping?.resetsAtPath ?? '',
      planNamePath: p.fieldMapping?.planNamePath ?? '',
      unit: p.fieldMapping?.unit ?? 'USD',
      windowLabel: p.fieldMapping?.windowLabel ?? '剩余额度',
    },
  };
}

export function ProviderModal({
  open,
  providers,
  onClose,
  onRefreshList,
  onSave,
  onDelete,
  onTest,
}: ProviderModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  useEffect(() => {
    if (open) {
      void onRefreshList();
    } else {
      setShowForm(false);
      setEditingId(null);
    }
  }, [onRefreshList, open]);

  if (!open) return null;

  const startCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  };

  const startEdit = (provider: CustomProviderPublic) => {
    setEditingId(provider.id);
    setForm(formFromProvider(provider));
    setShowForm(true);
  };

  const handleKindChange = (kind: CustomKind) => {
    const preset = KIND_OPTIONS.find((opt) => opt.value === kind);
    setForm((prev) => ({
      ...prev,
      kind,
      endpointPath:
        !editingId && preset ? preset.defaultEndpoint : prev.endpointPath,
    }));
  };

  const buildInput = (): CustomProviderInput => {
    const cleanedMapping: CustomHttpFieldMapping = {};
    if (form.kind === 'custom_http') {
      const fm = form.fieldMapping;
      if (fm.remainingPath?.trim()) cleanedMapping.remainingPath = fm.remainingPath.trim();
      if (fm.usedPath?.trim()) cleanedMapping.usedPath = fm.usedPath.trim();
      if (fm.limitPath?.trim()) cleanedMapping.limitPath = fm.limitPath.trim();
      if (fm.remainingPercentPath?.trim())
        cleanedMapping.remainingPercentPath = fm.remainingPercentPath.trim();
      if (fm.usedPercentPath?.trim())
        cleanedMapping.usedPercentPath = fm.usedPercentPath.trim();
      if (fm.resetsAtPath?.trim()) cleanedMapping.resetsAtPath = fm.resetsAtPath.trim();
      if (fm.planNamePath?.trim()) cleanedMapping.planNamePath = fm.planNamePath.trim();
      if (fm.unit?.trim()) cleanedMapping.unit = fm.unit.trim();
      if (fm.windowLabel?.trim()) cleanedMapping.windowLabel = fm.windowLabel.trim();
    }

    return {
      name: form.name.trim(),
      subtitle: form.subtitle.trim() || undefined,
      kind: form.kind,
      baseUrl: form.baseUrl.trim(),
      endpointPath: form.endpointPath.trim() || undefined,
      apiKey: form.apiKey.trim() || undefined,
      authHeader: form.authHeader.trim() || 'Authorization',
      authPrefix: form.authPrefix,
      websiteUrl: form.websiteUrl.trim() || undefined,
      accentColor: form.accentColor,
      enabled: form.enabled,
      pollIntervalSec: Math.max(30, Number(form.pollIntervalSec) || 180),
      fieldMapping: form.kind === 'custom_http' ? cleanedMapping : undefined,
    };
  };

  const handleSubmit = async (e: React.FormEvent, andTest = false) => {
    e.preventDefault();
    if (!form.name.trim() || !form.baseUrl.trim() || saving) return;
    setSaving(true);
    const saved = await onSave(buildInput(), editingId ?? undefined);
    setSaving(false);
    if (saved) {
      setShowForm(false);
      setEditingId(null);
      if (andTest) {
        await handleTest(saved.id);
      }
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    const result = await onTest(id);
    setTestingId(null);
    if (result.ok && result.snapshot) {
      const win = getPrimaryWindow(result.snapshot);
      const summary = win
        ? `${win.label} ${formatPercent(win.remainingPercent)}`
        : result.snapshot.headline || '连接正常';
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: true,
          message: `连接成功 · ${summary}${result.snapshot?.latencyMs ? ` (${result.snapshot.latencyMs}ms)` : ''}`,
        },
      }));
    } else {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, message: result.error || '连接失败' },
      }));
    }
  };

  const editingProvider = editingId
    ? providers.find((p) => p.id === editingId) ?? null
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#15181f] shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-emerald-400" />
            <h3 className="text-[14px] font-semibold text-[#edf0f7]">
              {showForm
                ? editingId
                  ? '编辑自定义平台'
                  : '接入新订阅 / 中转站'
                : '自定义订阅与中转站管理'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#7c8599] hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {!showForm ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#101319] px-3 py-2.5 text-[12px] text-[#98a2b3]">
                <span>
                  内置 4 个主力平台会自动从本机与 CC Switch 读取；此处可随时扩展接入其他中转站或自定义额度接口。
                </span>
                <button
                  type="button"
                  onClick={startCreate}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1.5 text-[12px] font-semibold text-[#06130c] hover:bg-emerald-400"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新增接入
                </button>
              </div>

              {providers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] py-10 text-center">
                  <p className="text-[13px] text-[#98a2b3]">暂无自定义平台</p>
                  <p className="mt-1 text-[11.5px] text-[#667085]">
                    支持 Sub2API 兼容中转站、OpenCode Go 兼容站点及任意通用 HTTP JSON 接口
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {providers.map((provider) => {
                    const testRes = testResults[provider.id];
                    const kindLabel =
                      KIND_OPTIONS.find((k) => k.value === provider.kind)?.label ??
                      provider.kind;

                    return (
                      <div
                        key={provider.id}
                        className="rounded-xl border border-white/[0.08] bg-[#101319] p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: provider.accentColor }}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[13px] font-semibold text-[#edf0f7]">
                                  {provider.name}
                                </span>
                                <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-[1px] text-[10px] text-[#98a2b3]">
                                  {kindLabel}
                                </span>
                                {!provider.enabled && (
                                  <span className="rounded border border-zinc-500/30 bg-zinc-500/10 px-1.5 py-[1px] text-[10px] text-zinc-400">
                                    已停用
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono-num text-[11px] text-[#737d91]">
                                <span className="truncate">{provider.baseUrl}</span>
                                {provider.hasApiKey && (
                                  <span>· Key: {provider.apiKeyHint || '已配置'}</span>
                                )}
                                <span>· {provider.pollIntervalSec}s</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleTest(provider.id)}
                              disabled={testingId === provider.id}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.1] bg-[#15181f] px-2 text-[11.5px] text-[#d4d9e5] hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
                            >
                              {testingId === provider.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FlaskConical className="h-3.5 w-3.5" />
                              )}
                              测试
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(provider)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:text-white"
                              title="编辑"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDelete(provider.id)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#15181f] text-[#98a2b3] hover:border-rose-500/35 hover:text-rose-300"
                              title="删除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {testRes && (
                          <div
                            className={`mt-2 flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                              testRes.ok
                                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                                : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
                            }`}
                          >
                            {testRes.ok ? (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span className="truncate">{testRes.message}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e, false)} className="space-y-3.5">
              {/* Kind selector */}
              <div>
                <label className="mb-1.5 block text-[11.5px] font-medium text-[#98a2b3]">
                  协议类型
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {KIND_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleKindChange(opt.value)}
                      className={`rounded-lg border p-2.5 text-left transition ${
                        form.kind === opt.value
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-white/[0.08] bg-[#101319] hover:border-white/[0.16]'
                      }`}
                    >
                      <div className="text-[12px] font-semibold text-[#edf0f7]">
                        {opt.label}
                      </div>
                      <div className="mt-0.5 text-[10.5px] leading-snug text-[#7c8599]">
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Basic fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    显示名称 *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="例如：My Sub2API Relay"
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 text-[12.5px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    副标题（可选）
                  </label>
                  <input
                    type="text"
                    value={form.subtitle}
                    onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
                    placeholder="例如：主力 Claude 备用线路"
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 text-[12.5px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    接口 Base URL *
                  </label>
                  <input
                    type="url"
                    required
                    value={form.baseUrl}
                    onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                    placeholder="https://api.example.com"
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    路径（Endpoint）
                  </label>
                  <input
                    type="text"
                    value={form.endpointPath}
                    onChange={(e) =>
                      setForm({ ...form, endpointPath: e.target.value })
                    }
                    placeholder="/v1/usage"
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    API Key / Token
                  </label>
                  <input
                    type="password"
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                    placeholder={
                      editingProvider?.hasApiKey
                        ? `留空保留现有密钥（${editingProvider.apiKeyHint || '已设置'}）`
                        : 'sk-...'
                    }
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    轮询间隔（秒）
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={3600}
                    value={form.pollIntervalSec}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        pollIntervalSec: Number(e.target.value) || 180,
                      })
                    }
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    鉴权 Header
                  </label>
                  <input
                    type="text"
                    value={form.authHeader}
                    onChange={(e) => setForm({ ...form, authHeader: e.target.value })}
                    placeholder="Authorization"
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    Header 前缀
                  </label>
                  <input
                    type="text"
                    value={form.authPrefix}
                    onChange={(e) => setForm({ ...form, authPrefix: e.target.value })}
                    placeholder="Bearer "
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-[#98a2b3]">
                    控制台网址（可选）
                  </label>
                  <input
                    type="url"
                    value={form.websiteUrl}
                    onChange={(e) => setForm({ ...form, websiteUrl: e.target.value })}
                    placeholder="https://..."
                    className="h-8 w-full rounded-md border border-white/[0.1] bg-[#101319] px-2.5 font-mono-num text-[12px] text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
              </div>

              {/* Accent color & enabled toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-[11.5px] text-[#98a2b3]">标识色</span>
                  <div className="flex items-center gap-1.5">
                    {ACCENT_PRESETS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setForm({ ...form, accentColor: color })}
                        className={`h-5 w-5 rounded-full border-2 transition ${
                          form.accentColor === color
                            ? 'scale-110 border-white'
                            : 'border-transparent opacity-75 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#c7cddb]">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  启用定时轮询监控
                </label>
              </div>

              {/* JSON Path Mapping for custom_http */}
              {form.kind === 'custom_http' && (
                <div className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#101319] p-3">
                  <div className="text-[12px] font-semibold text-[#edf0f7]">
                    JSON 响应字段路径映射
                  </div>
                  <p className="text-[11px] text-[#737d91]">
                    使用点路径提取字段，例如 <code className="text-[#c7cddb]">data.remaining</code> 或{' '}
                    <code className="text-[#c7cddb]">quota.percent_left</code>
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {(
                      [
                        ['remainingPercentPath', '剩余百分比路径', 'data.remaining_percent'],
                        ['usedPercentPath', '已用百分比路径', 'data.used_percent'],
                        ['remainingPath', '剩余数值路径', 'data.balance'],
                        ['limitPath', '总额度路径', 'data.limit'],
                        ['usedPath', '已用数值路径', 'data.used'],
                        ['resetsAtPath', '重置时间路径', 'data.resets_at'],
                        ['planNamePath', '套餐名路径', 'data.plan'],
                        ['windowLabel', '窗口显示名', '剩余额度'],
                        ['unit', '数值单位', 'USD'],
                      ] as const
                    ).map(([field, label, placeholder]) => (
                      <div key={field}>
                        <label className="mb-0.5 block text-[11px] text-[#8b95a8]">
                          {label}
                        </label>
                        <input
                          type="text"
                          value={form.fieldMapping[field] ?? ''}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              fieldMapping: {
                                ...form.fieldMapping,
                                [field]: e.target.value,
                              },
                            })
                          }
                          placeholder={placeholder}
                          className="h-7 w-full rounded border border-white/[0.09] bg-[#15181f] px-2 font-mono-num text-[11.5px] text-white outline-none focus:border-emerald-500/45"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Form Footer */}
              <div className="flex items-center justify-between border-t border-white/[0.08] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setEditingId(null);
                  }}
                  className="rounded-md border border-white/[0.09] px-3 py-1.5 text-[12px] text-[#98a2b3] hover:bg-white/[0.05] hover:text-white"
                >
                  返回列表
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saving || !form.name.trim() || !form.baseUrl.trim()}
                    onClick={(e) => void handleSubmit(e, true)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-3 py-1.5 text-[12px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <FlaskConical className="h-3.5 w-3.5" />
                    保存并测试
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !form.name.trim() || !form.baseUrl.trim()}
                    className="rounded-md bg-emerald-500 px-3.5 py-1.5 text-[12px] font-semibold text-[#06130c] hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {saving ? '保存中…' : '保存配置'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

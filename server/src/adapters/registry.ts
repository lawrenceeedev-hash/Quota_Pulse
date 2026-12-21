import type { AppSettings } from '@quota/shared';
import { createCustomHttpAdapter } from './customHttp.js';
import { createGoogleAgyAdapter } from './googleAgy.js';
import { createOpenAICodexAdapter } from './openaiCodex.js';
import { createOpenCodeGoAdapter } from './opencodeGo.js';
import { createSub2ApiAdapter } from './sub2api.js';
import type { QuotaAdapter, ResolvedCustomProvider } from './types.js';

export function createBuiltinAdapters(options?: {
  syncFromCcSwitch?: boolean;
}): QuotaAdapter[] {
  const syncFromCcSwitch = options?.syncFromCcSwitch ?? true;
  return [
    createGoogleAgyAdapter(),
    createOpenAICodexAdapter(),
    createOpenCodeGoAdapter({ syncFromCcSwitch }),
    createSub2ApiAdapter({ syncFromCcSwitch }),
  ];
}

export function createCustomAdapter(
  provider: ResolvedCustomProvider,
): QuotaAdapter {
  switch (provider.kind) {
    case 'sub2api':
      return createSub2ApiAdapter(provider);
    case 'opencode_go':
      return createOpenCodeGoAdapter(provider);
    case 'custom_http':
      return createCustomHttpAdapter(provider);
  }
}

export function buildAllAdapters(
  customProviders: ResolvedCustomProvider[],
  settings: AppSettings,
): QuotaAdapter[] {
  const builtins = createBuiltinAdapters({
    syncFromCcSwitch: settings.syncFromCcSwitch,
  });

  const adapterMap = new Map<string, QuotaAdapter>();
  for (const adapter of builtins) {
    adapterMap.set(adapter.id, adapter);
  }

  for (const provider of customProviders) {
    if (!provider.enabled) {
      continue;
    }
    adapterMap.set(provider.id, createCustomAdapter(provider));
  }

  return Array.from(adapterMap.values());
}

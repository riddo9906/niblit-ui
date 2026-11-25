from pathlib import Path

path = Path(r"C:\Users\Riyaad\Documents\GitHub\niblit-ui\src\pages\ChatPage.tsx")
source = path.read_text(encoding="utf-8")
original = source

source = source.replace(
"import { type ChatAttachment, indexAttachment, documentContext } from '../services/attachmentsApi';",
"import { type ChatAttachment, indexAttachment, documentContext } from '../services/attachmentsApi';\nimport { sendAgenticChat, type AgentToolTrace } from '../services/agenticChatApi';",
1,
)
source = source.replace(
"  attachments?: ChatAttachment[];\n}",
"  attachments?: ChatAttachment[];\n  toolTrace?: AgentToolTrace[];\n}",
1,
)
marker = "type ChatMode = 'runtime' | 'inference';\n"
helper = """type ChatMode = 'runtime' | 'inference';

function safeToolArguments(value: Record<string, unknown> | undefined): string {
  if (!value) return '';
  return JSON.stringify(value, (key, item) =>
    /token|secret|password|credential|api[_-]?key/i.test(key) ? '[REDACTED]' : item, 2,
  );
}
"""
assert source.count(marker) == 1
source = source.replace(marker, helper, 1)

old_effect = """      if (ids.length > 0) {
        setSelectedModel(preferences.defaultModel === 'niblit' || ids.includes(preferences.defaultModel) ? preferences.defaultModel : 'niblit');
      } else {
        setChatMode('runtime');
      }"""
new_effect = """      if (ids.length > 0) {
        const localModels = ids.filter(id => !id.startsWith('openai/'));
        const preferred = localModels.includes(preferences.defaultModel)
          ? preferences.defaultModel
          : localModels.find(id => /qwen2\\.5-coder-3b/i.test(id)) || localModels[0] || ids[0];
        setSelectedModel(preferred);
        setChatMode(preferred === 'niblit' ? 'runtime' : 'inference');
      } else {
        setSelectedModel('niblit');
        setChatMode('runtime');
      }"""
assert source.count(old_effect) == 1
source = source.replace(old_effect, new_effect, 1)

start = source.index("  async function runInferenceChat(")
end = source.index("\n  /** Abort an in-flight generation.", start)
new_function = """  async function runInferenceChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const history: CloudChatMessage[] = messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({
        role: message.role as 'user' | 'assistant',
        content: message.text,
      }));
    const attachmentContext = await documentContext(documents, text, signal);
    history.push({ role: 'user', content: attachmentContext + text });

    // Paid provider adapters remain conversation-only. Local GGUF models use
    // Core's governed loop: schema validation, permission checks and dispatch
    // all remain on the Core side of the inference boundary.
    if (selectedModel.startsWith('openai/')) {
      let accumulated = '';
      await streamInferenceChat(history, selectedModel, (token) => {
        accumulated += token;
        updateAssistantText(assistantId, accumulated, true);
      }, signal, (meta) => {
        setExecutedModel(meta.executed_model ?? null);
        setExecutedMeta({
          requested: meta.requested_model ?? null,
          resolved: meta.resolved_model ?? null,
          fallback: meta.fallback ?? null,
          fallbackReason: meta.fallback_reason ?? null,
          requestId: meta.request_id ?? null,
        });
      });
      updateAssistantText(assistantId, accumulated || '[no response]', false);
      return;
    }

    const result = await sendAgenticChat(history, selectedModel, signal);
    const model = result.niblit_model;
    setExecutedModel(model?.executed_model ?? selectedModel);
    setExecutedMeta({
      requested: model?.requested_model ?? selectedModel,
      resolved: model?.resolved_model ?? selectedModel,
      fallback: model?.fallback ?? false,
      fallbackReason: model?.fallback_reason ?? null,
      requestId: result.request_id ?? null,
    });
    const citations = result.memory_retrieval?.citations?.length
      ? '\n\nRetrieved sources:\n' + result.memory_retrieval.citations.map(item => '- ' + item).join('\n')
      : '';
    updateAssistantText(assistantId, (result.text || '[no response]') + citations, false);
    setMessages(current => current.map(message =>
      message.id === assistantId
        ? { ...message, toolTrace: result.tool_trace, streaming: false }
        : message,
    ));
  }
"""
source = source[:start] + new_function + source[end:]

source = source.replace(
"onChange={(event) => {\n                setSelectedModel(event.target.value);\n              }}",
"onChange={(event) => {\n                const nextModel = event.target.value;\n                setSelectedModel(nextModel);\n                setChatMode(nextModel === 'niblit' ? 'runtime' : 'inference');\n              }}",
1,
)
source = source.replace(
'<option value="inference" disabled={!models.length}>Model chat</option>',
'<option value="inference" disabled={!models.length}>Agentic GGUF chat</option>',
1,
)
source = source.replace(
"{busy && selectedModel === 'niblit' ? 'Waiting for governed inference or generating…' : activity.label}",
"{busy && chatMode === 'inference' && !selectedModel.startsWith('openai/') ? 'Agent running · Core-governed tools…' : busy && selectedModel === 'niblit' ? 'Waiting for governed inference or generating…' : activity.label}",
1,
)
source = source.replace(
"                    streaming…",
"                    {chatMode === 'inference' && !selectedModel.startsWith('openai/') ? 'agent running…' : 'streaming…'}",
1,
)

needle = """              </div>
            </article>
          ))"""
replacement = """              </div>
              {message.toolTrace && message.toolTrace.length > 0 && (
                <details className="chat-tool-trace">
                  <summary>Tool activity · {message.toolTrace.length} call{message.toolTrace.length === 1 ? '' : 's'}</summary>
                  <div className="chat-tool-trace__items">
                    {message.toolTrace.map((trace, index) => (
                      <section className="chat-tool-trace__item" key={trace.tool_call_id || trace.tool + '-' + index}>
                        <div className="chat-tool-trace__heading">
                          <code>{trace.tool}</code>
                          <span className={'chat-tool-trace__status chat-tool-trace__status--' + trace.status}>
                            {trace.status.replaceAll('_', ' ')}
                          </span>
                          {trace.duration_ms != null && <span className="chat-tool-trace__duration">{trace.duration_ms.toFixed(1)} ms</span>}
                        </div>
                        {trace.arguments && Object.keys(trace.arguments).length > 0 && (
                          <pre>{safeToolArguments(trace.arguments)}</pre>
                        )}
                        {trace.error && <p className="chat-tool-trace__error">{trace.error}</p>}
                        {trace.note && <p>{trace.note}</p>}
                      </section>
                    ))}
                  </div>
                </details>
              )}
            </article>
          ))"""
assert source.count(needle) == 1
source = source.replace(needle, replacement, 1)

assert source != original
path.write_text(source, encoding="utf-8", newline="\n")
print("CHAT_PAGE_AGENTIC_GGUF_PATCH=APPLIED")
print("tool trace renderer:", "chat-tool-trace" in source)
print("governed agent transport:", "sendAgenticChat" in source)

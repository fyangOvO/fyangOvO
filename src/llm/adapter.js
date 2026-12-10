/**
 * LLM 接頭（預留層，MVP 預設關閉）。
 *
 * 設計原則：
 * 1. 遠端模型只能「換句話說」，不能改狀態。它拿到的是一個唯讀的上下文快照，
 *    回傳的文字只被塞進某個節點的旁白欄位；屬性、旗標、節點跳轉仍由本地圖譜決定。
 * 2. 沒有 API key 或 enabled=false 時，generate() 直接回 null，呼叫端要能優雅跳過。
 * 3. 任何請求都帶超時與字數上限，失敗一律回 null，不影響遊戲流程。
 */
export function createLlmAdapter(options = {}) {
  const enabled = Boolean(options.enabled);
  const endpoint = options.endpoint || '';
  const apiKey = options.apiKey || '';
  const timeoutMs = options.timeoutMs || 8000;
  const maxChars = options.maxChars || 220;

  async function generate(prompt, context = {}) {
    if (!enabled || !endpoint) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          prompt,
          context: {
            scene: context.scene || '',
            speaker: context.speaker || '',
            realm: context.realm || '',
            day: context.day || 0
          },
          constraints: {
            maxChars,
            style: '文言白話之間，第三人稱，不可出現現代詞彙',
            forbidden: ['改寫玩家屬性', '新增地點', '提及原著具體人物']
          }
        }),
        signal: controller.signal
      });
      if (!res.ok) return null;
      const data = await res.json();
      const text = typeof data === 'string' ? data : data && data.text;
      if (typeof text !== 'string') return null;
      return [...text].slice(0, maxChars).join('');
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return { enabled, generate };
}

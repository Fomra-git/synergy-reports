// Meta WhatsApp Business Cloud API (direct): upload the file once, then send it with an approved template.
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function graph(cfg, path, init) {
  const res = await fetch(`https://graph.facebook.com/${cfg.apiVersion}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.accessToken}`, ...(init.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error || {};
    throw new Error(`WhatsApp API ${res.status}${e.code ? ` (code ${e.code})` : ''}: ${e.error_data?.details || e.message || res.statusText}`);
  }
  return body;
}

export async function uploadDocument(cfg, buffer, filename) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', XLSX_MIME);
  form.append('file', new Blob([buffer], { type: XLSX_MIME }), filename);
  const body = await graph(cfg, `${cfg.phoneNumberId}/media`, { method: 'POST', body: form });
  return body.id;
}

export async function sendReport(cfg, { to, mediaId, filename, template, language, reportName, date }) {
  const body = await graph(cfg, `${cfg.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to, type: 'template',
      template: {
        name: template, language: { code: language },
        components: [
          { type: 'header', parameters: [{ type: 'document', document: { id: mediaId, filename } }] },
          { type: 'body', parameters: [{ type: 'text', text: reportName }, { type: 'text', text: date }] },
        ],
      },
    }),
  });
  return body.messages?.[0]?.id || '';
}

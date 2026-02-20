const API_BASE = (import.meta.env.VITE_API_BASE || 'http://localhost:3000') as string;

export async function getAvailableModels(): Promise<string[]> {
  const res = await fetch(`${API_BASE}/api/models`);
  return res.json();
}

export async function getModelFileUrl(name: string) {
  return `${API_BASE}/models/${encodeURIComponent(name)}`;
}

export async function initModelOnServer(name: string, elements: Array<{ globalId: string; expressId?: number }>) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(name)}/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ elements })
  });
  return res.json(); // { modelId, elements }
}

export async function fetchElements(name: string) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(name)}/elements`);
  return res.json();
}

export async function postStatus(modelId: string, globalId: string, newStatus: string, userName: string | null) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(modelId)}/elements/${encodeURIComponent(globalId)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newStatus, userName })
  });
  return res.json();
}

export async function postComment(modelId: string, globalId: string, text: string, authorName: string | null, status?: string) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(modelId)}/elements/${encodeURIComponent(globalId)}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, authorName, status })
  });
  return res.json();
}

export async function fetchComments(modelId: string, globalId: string) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(modelId)}/elements/${encodeURIComponent(globalId)}/comments`);
  return res.json();
}

export async function fetchHistory(modelId: string, globalId: string) {
  const res = await fetch(`${API_BASE}/api/models/${encodeURIComponent(modelId)}/elements/${encodeURIComponent(globalId)}/history`);
  return res.json();
}
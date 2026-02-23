import React, { useEffect, useState, useRef } from 'react';
import IfcViewer from './IfcViewer';
import io from 'socket.io-client';
import { fetchElements, postStatus, postComment, fetchComments, fetchHistory } from './api';
import { IfcViewerHandle } from './types';

const SOCKET_URL = (import.meta.env.VITE_API_BASE || 'http://localhost:3000') as string;
const socket = io(SOCKET_URL, { transports: ['websocket','polling'] });

type ElementRow = {
  id: string; model_id: string; global_id: string; express_id: number|null;
  current_status: string; last_modified_by?: string; last_modified_at?: string;
};
type Notif = { id: number; globalId: string; text: string; author: string; role: string; time: string };

// Все возможные статусы
const SI: Record<string, { label: string; color: string; bg: string; btn: string }> = {
  OK:               { label: 'OK',                      color: '#155724', bg: '#d4edda', btn: '#28a745' },
  NOT_OK:           { label: 'НЕ ОК',                   color: '#721c24', bg: '#f8d7da', btn: '#dc3545' },
  SENT_FOR_REVIEW:  { label: 'Отправлено на проверку',  color: '#7c4a03', bg: '#fff3cd', btn: '#f59e0b' },
  NOT_CHECKED:      { label: 'Не проверен',             color: '#5a6470', bg: '#f1f5f9', btn: '#6c757d' },
};

const ROLE_LABELS: Record<string, string> = {
  inspector: 'Проверяющий',
  fixer:     'Исправляющий',
};

let nid = 0;
function fmt(ts?: string) { return ts ? ts.slice(0,16).replace('T',' ') : ''; }
function toModelName(f: string) { return f.replace(/\.ifc$/i,'').replace(/\s+/g,'_'); }

export default function App() {
  const [role, setRole]               = useState<'inspector'|'fixer'>(() => (localStorage.getItem('role') as any)||'inspector');
  const [userName, setUserName]       = useState(() => localStorage.getItem('userName')||'user1');
  const [elements, setElements]       = useState<Record<string,ElementRow>>({});
  const [selectedId, setSelectedId]   = useState<string|null>(null);
  const [comments, setComments]       = useState<any[]>([]);
  const [history, setHistory]         = useState<any[]>([]);
  const [commentText, setCommentText] = useState('');
  const [availableFiles, setAvailableFiles] = useState<string[]>([]);
  const [loadedFiles, setLoadedFiles]       = useState<string[]>([]);
  const [flightMode, setFlightMode]         = useState(false);
  const [notifs, setNotifs]                 = useState<Notif[]>([]);
  const [uploading, setUploading]           = useState(false);
  const [activeTab, setActiveTab]           = useState<'comments'|'history'>('comments');
  const [connected, setConnected]           = useState(false);

  const viewerRef   = useRef<IfcViewerHandle>(null);
  const selectedRef = useRef<string|null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { localStorage.setItem('role', role); }, [role]);
  useEffect(() => { localStorage.setItem('userName', userName); }, [userName]);
  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { loadFileList(); }, []);

  const loadFileList = async () => {
    try { const r = await fetch(`${SOCKET_URL}/api/models/files`); setAvailableFiles(await r.json()); }
    catch(e) { console.error(e); }
  };

  const loadModelElements = async (modelName: string) => {
    try {
      const r = await fetchElements(modelName);
      if (r.elements?.length) {
        setElements(prev => {
          const next = {...prev};
          r.elements.forEach((el: ElementRow) => { next[el.global_id] = el; });
          return next;
        });
      }
    } catch(e) { console.error(e); }
  };

  useEffect(() => {
    socket.on('connect',    () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('fileListChanged', () => loadFileList());

    socket.on('elementUpdated', (data: any) => {
      const { globalId, newStatus, userName: u, last_modified_at } = data;
      setElements(prev => {
        const el = prev[globalId]; if (!el) return prev;
        return { ...prev, [globalId]: { ...el, current_status: newStatus, last_modified_by: u, last_modified_at } };
      });
      if (selectedRef.current === globalId)
        fetchHistory(globalId).then(r => setHistory(r.history||[]));
    });

    socket.on('commentAdded', (data: any) => {
      const { globalId, authorName, authorRole, text, created_at } = data;
      const notif: Notif = {
        id: nid++, globalId,
        text: text||'(без текста)',
        author: authorName||'?',
        role: authorRole||'',
        time: fmt(created_at),
      };
      setNotifs(p => [notif,...p].slice(0,8));
      setTimeout(() => setNotifs(p => p.filter(n => n.id!==notif.id)), 7000);
      if (selectedRef.current===globalId)
        fetchComments(globalId).then(r => setComments(r.comments||[]));
    });

    setConnected(socket.connected);
    return () => {
      socket.off('connect'); socket.off('disconnect'); socket.off('fileListChanged');
      socket.off('elementUpdated'); socket.off('commentAdded');
    };
  }, []);

  const onElementSelected = async (globalId: string|null) => {
    setSelectedId(globalId); setCommentText('');
    if (globalId) {
      const [c,h] = await Promise.all([fetchComments(globalId), fetchHistory(globalId)]);
      setComments(c.comments||[]); setHistory(h.history||[]); setActiveTab('comments');
    } else { setComments([]); setHistory([]); }
  };

  // Отправка статуса с ролью
  const changeStatus = async (s: string) => {
    if (!selectedId) return;
    await fetch(`${SOCKET_URL}/api/elements/${encodeURIComponent(selectedId)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newStatus: s, userName, userRole: role }),
    });
  };

  // Отправка комментария с ролью (без recipient)
  const sendComment = async (withStatus?: string) => {
    if (!selectedId || !commentText.trim()) return;
    await fetch(`${SOCKET_URL}/api/elements/${encodeURIComponent(selectedId)}/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: commentText, authorName: userName, authorRole: role, status: withStatus }),
    });
    setCommentText('');
    const c = await fetchComments(selectedId);
    setComments(c.comments||[]);
  };

  const handleFileClick = async (fileName: string) => {
    if (!viewerRef.current) return;
    if (loadedFiles.includes(fileName)) await viewerRef.current.unloadModel(fileName);
    else await viewerRef.current.loadModel(fileName);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    if (!file.name.toLowerCase().endsWith('.ifc')) return alert('Только .ifc файлы');
    setUploading(true);
    try {
      const fd = new FormData(); fd.append('file', file);
      const r = await fetch(`${SOCKET_URL}/api/upload`, { method:'POST', body:fd });
      if (!r.ok) throw new Error(await r.text());
      await loadFileList();
    } catch(err: any) { alert('Ошибка: ' + err.message); }
    finally { setUploading(false); if(fileInputRef.current) fileInputRef.current.value=''; }
  };

  const selectedEl    = selectedId ? elements[selectedId] : null;
  const currentStatus = selectedEl?.current_status || 'NOT_CHECKED';
  const statusInfo    = SI[currentStatus] || SI.NOT_CHECKED;
  const elemStatuses  = Object.fromEntries(Object.entries(elements).map(([k,v])=>[k,v.current_status]));

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100vh', fontFamily:'system-ui,sans-serif', overflow:'hidden' }}>

      {/* Уведомления */}
      <div style={{ position:'fixed', top:12, right:12, zIndex:9999, display:'flex', flexDirection:'column', gap:8, maxWidth:300 }}>
        {notifs.map(n => (
          <div key={n.id} style={{
            background:'#1e293b', color:'#f1f5f9', padding:'9px 12px', borderRadius:8,
            fontSize:12, boxShadow:'0 4px 14px rgba(0,0,0,.4)', borderLeft:'4px solid #38bdf8',
            animation:'slideIn .2s ease',
          }}>
            <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:3 }}>
              <b style={{ color:'#38bdf8' }}>💬 {n.author}</b>
              {n.role && <RoleBadge role={n.role} small />}
              <span style={{ opacity:.5, fontSize:10, marginLeft:'auto' }}>{n.time}</span>
            </div>
            <div style={{ marginBottom:5, lineHeight:1.4, opacity:.9 }}>{n.text}</div>
            <button onClick={() => onElementSelected(n.globalId)} style={{
              padding:'2px 8px', fontSize:11, background:'#38bdf8', color:'#0f172a',
              border:'none', borderRadius:4, cursor:'pointer', fontWeight:700,
            }}>Перейти →</button>
          </div>
        ))}
      </div>

      {/* Шапка: файлы */}
      <div style={{ padding:'6px 12px', borderBottom:'1px solid #e2e8f0', background:'#f8fafc', flexShrink:0 }}>
        <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center' }}>
          <span style={{ fontSize:12, color:'#94a3b8', fontWeight:600 }}>IFC файлы:</span>
          {availableFiles.map(file => {
            const loaded = loadedFiles.includes(file);
            return (
              <div key={file} onClick={() => handleFileClick(file)} style={{
                padding:'3px 11px', borderRadius:20, cursor:'pointer', fontSize:12,
                background:loaded?'#dcfce7':'#f1f5f9',
                border:`1px solid ${loaded?'#4ade80':'#cbd5e1'}`,
                fontWeight:loaded?600:400, transition:'all .15s',
              }}>
                {loaded?'✓ ':''}{file}
              </div>
            );
          })}
          <input ref={fileInputRef} type="file" accept=".ifc" style={{ display:'none' }} onChange={handleUpload} />
          <button onClick={() => fileInputRef.current?.click()} disabled={uploading} style={{
            padding:'3px 10px', borderRadius:20, fontSize:12, cursor:uploading?'wait':'pointer',
            background:uploading?'#e2e8f0':'#e0f2fe', border:'1px solid #7dd3fc', color:'#0369a1', fontWeight:600,
          }}>
            {uploading ? '⏳...' : '+ Загрузить .ifc'}
          </button>
        </div>
      </div>

      {/* Тулбар */}
      <div style={{ padding:'5px 12px', borderBottom:'1px solid #e2e8f0', background:'#f8fafc', display:'flex', gap:10, alignItems:'center', flexWrap:'wrap', flexShrink:0 }}>
        <label style={{ fontSize:13, display:'flex', alignItems:'center', gap:4 }}>
          Имя:
          <input value={userName} onChange={e=>setUserName(e.target.value)}
            style={{ padding:'2px 6px', border:'1px solid #cbd5e1', borderRadius:4, fontSize:13, width:90 }} />
        </label>
        <label style={{ fontSize:13, display:'flex', alignItems:'center', gap:4 }}>
          Роль:
          <select value={role} onChange={e=>setRole(e.target.value as any)}
            style={{ padding:'2px 6px', border:'1px solid #cbd5e1', borderRadius:4, fontSize:13 }}>
            <option value="inspector">Проверяющий</option>
            <option value="fixer">Исправляющий</option>
          </select>
        </label>
        <div style={{ display:'flex', alignItems:'center', gap:4, fontSize:12 }}>
          <div style={{ width:7, height:7, borderRadius:'50%', background:connected?'#4ade80':'#f87171' }} />
          {connected?'Online':'Offline'}
        </div>
        <button onClick={() => setFlightMode(f=>!f)} style={{
          padding:'4px 12px', borderRadius:6, border:'none', cursor:'pointer', fontSize:12, marginLeft:'auto',
          background:flightMode?'#16a34a':'#64748b', color:'#fff', fontWeight:600,
        }}>
          {flightMode ? '✈ Полёт ВКЛ' : '✈ Режим полёта'}
        </button>
      </div>

      {/* Основная область */}
      <div style={{ display:'flex', flex:1, minHeight:0 }}>

        <div style={{ flex:1, minWidth:0, position:'relative' }}>
          <IfcViewer
            ref={viewerRef}
            onElementSelected={onElementSelected}
            elementsStatuses={elemStatuses}
            onModelLoaded={async (f) => { setLoadedFiles(p=>[...p,f]); await loadModelElements(toModelName(f)); }}
            onModelUnloaded={f => setLoadedFiles(p=>p.filter(x=>x!==f))}
            flightMode={flightMode}
            onFlightExit={() => setFlightMode(false)}
          />
        </div>

        {/* Боковая панель */}
        <div style={{ width:360, borderLeft:'1px solid #e2e8f0', display:'flex', flexDirection:'column', background:'#fff', flexShrink:0 }}>

          {/* Элемент + статус */}
          <div style={{ padding:12, borderBottom:'1px solid #f1f5f9', flexShrink:0 }}>
            <div style={{ fontSize:11, color:'#94a3b8', marginBottom:3, fontWeight:600, letterSpacing:.5 }}>ЭЛЕМЕНТ</div>
            {selectedId ? (
              <>
                <div style={{ fontSize:11, fontFamily:'monospace', color:'#475569', wordBreak:'break-all', marginBottom:8, lineHeight:1.4 }}>
                  {selectedId}
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8, flexWrap:'wrap' }}>
                  <span style={{ padding:'2px 10px', borderRadius:12, fontSize:12, fontWeight:700, background:statusInfo.bg, color:statusInfo.color }}>
                    {statusInfo.label}
                  </span>
                  {selectedEl?.last_modified_by && (
                    <span style={{ fontSize:10, color:'#94a3b8' }}>
                      {selectedEl.last_modified_by} · {fmt(selectedEl.last_modified_at)}
                    </span>
                  )}
                </div>

                {/* Кнопки статуса — зависят от роли */}
                <div style={{ display:'flex', gap:5, flexWrap:'wrap' }}>
                  {role === 'inspector' && (
                    <>
                      <StatusBtn status="OK"          current={currentStatus} onClick={() => changeStatus('OK')} />
                      <StatusBtn status="NOT_OK"      current={currentStatus} onClick={() => changeStatus('NOT_OK')} />
                      <StatusBtn status="NOT_CHECKED" current={currentStatus} onClick={() => changeStatus('NOT_CHECKED')} />
                    </>
                  )}
                  {role === 'fixer' && (
                    <>
                      <StatusBtn status="SENT_FOR_REVIEW" current={currentStatus} onClick={() => changeStatus('SENT_FOR_REVIEW')} />
                      <StatusBtn status="NOT_CHECKED"     current={currentStatus} onClick={() => changeStatus('NOT_CHECKED')} />
                    </>
                  )}
                </div>
              </>
            ) : (
              <div style={{ color:'#cbd5e1', fontSize:13 }}>← кликните на элемент в 3D</div>
            )}
          </div>

          {/* Комментарий */}
          {selectedId && (
            <div style={{ padding:12, borderBottom:'1px solid #f1f5f9', flexShrink:0 }}>
              <div style={{ fontSize:11, fontWeight:700, color:'#64748b', marginBottom:5 }}>КОММЕНТАРИЙ</div>
              <textarea
                value={commentText}
                onChange={e => setCommentText(e.target.value)}
                onKeyDown={e => { if(e.key==='Enter'&&e.ctrlKey) sendComment(); }}
                placeholder="Текст… (Ctrl+Enter)"
                style={{ width:'100%', height:64, resize:'vertical', fontSize:13, padding:6, border:'1px solid #e2e8f0', borderRadius:6, boxSizing:'border-box', fontFamily:'inherit' }}
              />
              <div style={{ display:'flex', gap:5, marginTop:5, flexWrap:'wrap' }}>
                <button onClick={() => sendComment()} style={{ padding:'3px 10px', background:'#3b82f6', color:'#fff', border:'none', borderRadius:5, cursor:'pointer', fontSize:12, fontWeight:600 }}>
                  Отправить
                </button>
                {role === 'inspector' && (
                  <>
                    <button onClick={() => sendComment('NOT_OK')} style={{ padding:'3px 10px', background:'#dc2626', color:'#fff', border:'none', borderRadius:5, cursor:'pointer', fontSize:12 }}>
                      + НЕ ОК
                    </button>
                    <button onClick={() => sendComment('OK')} style={{ padding:'3px 10px', background:'#16a34a', color:'#fff', border:'none', borderRadius:5, cursor:'pointer', fontSize:12 }}>
                      + ОК
                    </button>
                  </>
                )}
                {role === 'fixer' && (
                  <button onClick={() => sendComment('SENT_FOR_REVIEW')} style={{ padding:'3px 10px', background:'#f59e0b', color:'#fff', border:'none', borderRadius:5, cursor:'pointer', fontSize:12, fontWeight:600 }}>
                    + На проверку
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Вкладки */}
          {selectedId && (
            <div style={{ display:'flex', borderBottom:'1px solid #e2e8f0', flexShrink:0 }}>
              {(['comments','history'] as const).map(tab => (
                <button key={tab} onClick={() => setActiveTab(tab)} style={{
                  flex:1, padding:'7px 0', border:'none', background:'none', cursor:'pointer', fontSize:12, fontWeight:600,
                  color:activeTab===tab?'#3b82f6':'#94a3b8',
                  borderBottom:activeTab===tab?'2px solid #3b82f6':'2px solid transparent',
                }}>
                  {tab==='comments' ? `Комментарии (${comments.length})` : `История (${history.length})`}
                </button>
              ))}
            </div>
          )}

          {/* Содержимое вкладок */}
          <div style={{ flex:1, overflowY:'auto', padding:10 }}>
            {!selectedId && (
              <div style={{ textAlign:'center', color:'#e2e8f0', marginTop:60, fontSize:13 }}>
                Выберите элемент в 3D вьювере
              </div>
            )}

            {selectedId && activeTab==='comments' && (
              comments.length===0
                ? <div style={{ color:'#cbd5e1', fontSize:12, textAlign:'center', marginTop:20 }}>Нет комментариев</div>
                : [...comments].reverse().map(c => (
                    <div key={c.id} style={{
                      marginBottom:8, padding:'8px 10px', background:'#f8fafc',
                      borderRadius:6, fontSize:12, borderLeft:'3px solid #93c5fd',
                    }}>
                      <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:3, flexWrap:'wrap' }}>
                        <span style={{ fontWeight:700 }}>{c.author_name||'?'}</span>
                        {c.author_role && <RoleBadge role={c.author_role} />}
                        {c.status_at_moment && (
                          <span style={{
                            padding:'1px 7px', borderRadius:10, fontSize:10, fontWeight:600, marginLeft:'auto',
                            background:SI[c.status_at_moment]?.bg||'#f1f5f9',
                            color:SI[c.status_at_moment]?.color||'#475569',
                          }}>
                            {SI[c.status_at_moment]?.label||c.status_at_moment}
                          </span>
                        )}
                      </div>
                      <div style={{ lineHeight:1.5, whiteSpace:'pre-wrap', wordBreak:'break-word', marginBottom:3 }}>{c.text}</div>
                      <div style={{ color:'#94a3b8', fontSize:10 }}>{fmt(c.created_at)}</div>
                    </div>
                  ))
            )}

            {selectedId && activeTab==='history' && (
              history.length===0
                ? <div style={{ color:'#cbd5e1', fontSize:12, textAlign:'center', marginTop:20 }}>Нет истории</div>
                : [...history].reverse().map(h => (
                    <div key={h.id} style={{ marginBottom:6, padding:'6px 10px', background:'#f8fafc', borderRadius:6, fontSize:12 }}>
                      <div style={{ display:'flex', gap:5, alignItems:'center', flexWrap:'wrap' }}>
                        <span style={{ color:'#94a3b8', fontSize:10 }}>{fmt(h.timestamp)}</span>
                        <span style={{ fontWeight:600 }}>{h.user_name||'?'}</span>
                        {h.user_role && <RoleBadge role={h.user_role} />}
                        <span style={{ color:'#94a3b8' }}>{SI[h.old_status]?.label||h.old_status}</span>
                        <span>→</span>
                        <span style={{ fontWeight:700, color:SI[h.new_status]?.btn||'#475569' }}>
                          {SI[h.new_status]?.label||h.new_status}
                        </span>
                      </div>
                    </div>
                  ))
            )}
          </div>
        </div>
      </div>

      <style>{`@keyframes slideIn{from{opacity:0;transform:translateX(20px)}to{opacity:1;transform:none}}`}</style>
    </div>
  );
}

// ── Вспомогательные компоненты ────────────────────────────────────────────────

function RoleBadge({ role, small = false }: { role: string; small?: boolean }) {
  const isInspector = role === 'inspector';
  return (
    <span style={{
      padding: small ? '1px 5px' : '1px 6px',
      borderRadius: 10,
      fontSize: small ? 9 : 10,
      fontWeight: 600,
      background: isInspector ? '#dbeafe' : '#fef3c7',
      color:      isInspector ? '#1e40af' : '#92400e',
      whiteSpace: 'nowrap',
    }}>
      {ROLE_LABELS[role] || role}
    </span>
  );
}

function StatusBtn({ status, current, onClick }: { status: string; current: string; onClick: () => void }) {
  const info = SI[status] || SI.NOT_CHECKED;
  const active = current === status;
  return (
    <button onClick={onClick} style={{
      padding: '3px 10px', fontSize: 11, border: 'none', borderRadius: 5, cursor: 'pointer',
      background: active ? info.btn : '#f1f5f9',
      color:      active ? '#fff'  : '#475569',
      fontWeight: active ? 700 : 400,
    }}>
      {info.label}
    </button>
  );
}

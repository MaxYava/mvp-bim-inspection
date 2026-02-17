import React, { useEffect, useState } from 'react';
import IfcViewer from './IfcViewer';
import io from 'socket.io-client';
import { fetchElements, postStatus, postComment, fetchComments, fetchHistory } from './api';

const SOCKET_URL = (import.meta.env.VITE_API_BASE || 'http://localhost:3000') as string;
const socket = io(SOCKET_URL);

type ElementRow = {
  id: string;
  model_id: string;
  global_id: string;
  express_id: number | null;
  current_status: string;
};

export default function App() {
  const modelName = 'sample.ifc'; // имя файла, должен лежать в backend/models/
  const [role, setRole] = useState<'inspector' | 'fixer'>(() => (localStorage.getItem('role') as 'inspector' | 'fixer') || 'inspector');
  const [userName, setUserName] = useState<string>(() => localStorage.getItem('userName') || 'user1');
  const [elements, setElements] = useState<Record<string, ElementRow>>({});
  const [selectedGlobalId, setSelectedGlobalId] = useState<string | null>(null);
  const [comments, setComments] = useState<Array<any>>([]);
  const [history, setHistory] = useState<Array<any>>([]);
  const [commentText, setCommentText] = useState('');

  useEffect(() => {
    localStorage.setItem('role', role);
  }, [role]);

  useEffect(() => {
    localStorage.setItem('userName', userName);
  }, [userName]);

  // Загружаем существующие элементы с сервера при старте
  useEffect(() => {
    reloadElements();
  }, []);

  async function reloadElements() {
    try {
      const res = await fetchElements(modelName);
      if (res.elements && res.elements.length > 0) {
        const map: Record<string, ElementRow> = {};
        res.elements.forEach((el: any) => {
          map[el.global_id] = el;
        });
        setElements(map);
      } else {
        console.log('No elements yet, they will be added after model loads');
      }
    } catch (error) {
      console.error('Failed to fetch elements:', error);
    }
  }

  // socket updates
  useEffect(() => {
    socket.on('elementUpdated', (data: any) => {
      const { globalId, newStatus, userName: u, last_modified_at } = data;
      setElements(prev => {
        const el = prev[globalId];
        if (!el) return prev;
        return { ...prev, [globalId]: { ...el, current_status: newStatus, last_modified_by: u, last_modified_at } };
      });
      if (selectedGlobalId === globalId) {
        loadComments(globalId);
        loadHistory(globalId);
      }
    });
    socket.on('commentAdded', (data: any) => {
      const { globalId } = data;
      if (selectedGlobalId === globalId) loadComments(globalId);
    });
    return () => {
      socket.off('elementUpdated');
      socket.off('commentAdded');
    };
  }, [selectedGlobalId]);

  async function onElementSelected(globalId: string | null) {
    setSelectedGlobalId(globalId);
    setCommentText('');
    if (globalId) {
      await loadComments(globalId);
      await loadHistory(globalId);
    } else {
      setComments([]);
      setHistory([]);
    }
  }

  async function loadComments(globalId: string) {
    const res = await fetchComments(globalId);
    setComments(res.comments || []);
  }
  async function loadHistory(globalId: string) {
    const res = await fetchHistory(globalId);
    setHistory(res.history || []);
  }

  async function changeStatus(newStatus: string) {
    if (!selectedGlobalId) return alert('Сначала выберите элемент в 3D-вьювере');
    await postStatus(selectedGlobalId, newStatus, userName);
    // сокет обновит map
  }

  async function sendComment(withStatus?: string) {
    if (!selectedGlobalId) return alert('Выберите элемент');
    await postComment(selectedGlobalId, commentText, userName, withStatus);
    setCommentText('');
    await loadComments(selectedGlobalId);
  }

  return (
    <div className="app">
      <div className="topbar">
        <div>
          <label>Имя:</label>
          <input value={userName} onChange={(e) => setUserName(e.target.value)} />
        </div>
        <div>
          <label>Роль:</label>
          <select value={role} onChange={(e) => setRole(e.target.value as any)}>
            <option value="inspector">Проверяющий</option>
            <option value="fixer">Исправляющий</option>
          </select>
        </div>
        <div className="role-indicator">Текущая роль: {role === 'inspector' ? 'Проверяющий' : 'Исправляющий'}</div>
      </div>

      <div className="main">
        <div className="viewer">
          <IfcViewer 
            modelName={modelName} 
            onElementSelected={onElementSelected} 
            elementsStatuses={Object.fromEntries(Object.entries(elements).map(([k,v]) => [k, v.current_status]))}
            onElementsInitialized={reloadElements}  // новый пропс
          />
        </div>

        <div className="panel">
          <h3>Элемент: {selectedGlobalId || '-'}</h3>
          <div>
            <strong>Текущий статус:</strong>{' '}
            {selectedGlobalId ? (elements[selectedGlobalId]?.current_status || 'NOT_CHECKED') : '-'}
          </div>

          <div className="actions">
            <button onClick={() => changeStatus('OK')}>Пометить OK (зеленый)</button>
            <button onClick={() => changeStatus('NOT_OK')}>Пометить NOT OK (красный)</button>
            <button onClick={() => changeStatus('NOT_CHECKED')}>Пометить NOT CHECKED (серый)</button>
          </div>

          <div className="comment-box">
            <h4>Комментарий</h4>
            <textarea value={commentText} onChange={(e) => setCommentText(e.target.value)} />
            <div>
              <button onClick={() => sendComment()}>Отправить комментарий</button>
              <button onClick={() => sendComment('NOT_OK')}>Отправить + пометить NOT OK</button>
              <button onClick={() => sendComment('OK')}>Отправить + пометить OK</button>
            </div>
          </div>

          <div className="history">
            <h4>История статусов</h4>
            <ul>
              {history.map((h) => (
                <li key={h.id}>
                  [{h.timestamp}] {h.user_name} : {h.old_status} → {h.new_status}
                </li>
              ))}
            </ul>
          </div>

          <div className="comments">
            <h4>Комментарии</h4>
            <ul>
              {comments.map((c) => (
                <li key={c.id}>
                  [{c.created_at}] <b>{c.author_name}</b>: {c.text} {c.status_at_moment ? `(status: ${c.status_at_moment})` : ''}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
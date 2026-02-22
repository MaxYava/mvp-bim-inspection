import React, { useEffect, useState, useRef } from 'react';
import IfcViewer from './IfcViewer';
import io from 'socket.io-client';
import { fetchElements, postStatus, postComment, fetchComments, fetchHistory } from './api';
import { IfcViewerHandle } from './types';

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
  const [role, setRole] = useState<'inspector' | 'fixer'>(() => (localStorage.getItem('role') as 'inspector' | 'fixer') || 'inspector');
  const [userName, setUserName] = useState<string>(() => localStorage.getItem('userName') || 'user1');
  const [elements, setElements] = useState<Record<string, ElementRow>>({});
  const [selectedGlobalId, setSelectedGlobalId] = useState<string | null>(null);
  const [comments, setComments] = useState<Array<any>>([]);
  const [history, setHistory] = useState<Array<any>>([]);
  const [commentText, setCommentText] = useState('');

  // Состояния для списков файлов
  const [availableFiles, setAvailableFiles] = useState<string[]>([]);
  const [loadedFiles, setLoadedFiles] = useState<string[]>([]);

  const viewerRef = useRef<IfcViewerHandle>(null);

  useEffect(() => {
    localStorage.setItem('role', role);
  }, [role]);

  useEffect(() => {
    localStorage.setItem('userName', userName);
  }, [userName]);

  // Загружаем список доступных IFC-файлов с бэкенда
  useEffect(() => {
    fetchAvailableFiles();
  }, []);

  const fetchAvailableFiles = async () => {
    try {
      const res = await fetch('http://localhost:3000/api/models/files');
      const files = await res.json();
      setAvailableFiles(files);
    } catch (error) {
      console.error('Failed to fetch file list:', error);
    }
  };

  // socket updates (без изменений)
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

  // Обработчик выбора элемента
  const onElementSelected = async (globalId: string | null) => {
    setSelectedGlobalId(globalId);
    setCommentText('');
    if (globalId) {
      await loadComments(globalId);
      await loadHistory(globalId);
    } else {
      setComments([]);
      setHistory([]);
    }
  };

  const loadComments = async (globalId: string) => {
    const res = await fetchComments(globalId);
    setComments(res.comments || []);
  };

  const loadHistory = async (globalId: string) => {
    const res = await fetchHistory(globalId);
    setHistory(res.history || []);
  };

  const changeStatus = async (newStatus: string) => {
    if (!selectedGlobalId) return alert('Сначала выберите элемент в 3D-вьювере');
    await postStatus(selectedGlobalId, newStatus, userName);
    // сокет обновит map
  };

  const sendComment = async (withStatus?: string) => {
    if (!selectedGlobalId) return alert('Выберите элемент');
    await postComment(selectedGlobalId, commentText, userName, withStatus);
    setCommentText('');
    await loadComments(selectedGlobalId);
  };

  // Обработчики загрузки/выгрузки моделей
  const handleModelLoaded = (fileName: string) => {
    setLoadedFiles(prev => [...prev, fileName]);
  };

  const handleModelUnloaded = (fileName: string) => {
    setLoadedFiles(prev => prev.filter(f => f !== fileName));
  };

  const handleFileClick = async (fileName: string) => {
    if (loadedFiles.includes(fileName)) {
      // Если уже загружен – выгружаем
      if (viewerRef.current) {
        await viewerRef.current.unloadModel(fileName);
      }
    } else {
      // Если не загружен – загружаем
      if (viewerRef.current) {
        await viewerRef.current.loadModel(fileName);
      }
    }
  };

  return (
    <div className="app">
      {/* Верхняя панель со списками файлов (чипсы) */}
      <div style={{ padding: '10px', borderBottom: '1px solid #ccc', background: '#f7f7f7' }}>
        <div style={{ marginBottom: '10px' }}>
          <h4 style={{ margin: '0 0 8px 0' }}>Доступные файлы</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {availableFiles.map(file => (
              <div
                key={file}
                onClick={() => handleFileClick(file)}
                style={{
                  padding: '4px 12px',
                  backgroundColor: loadedFiles.includes(file) ? '#d4edda' : '#e9ecef',
                  border: `1px solid ${loadedFiles.includes(file) ? '#28a745' : '#ced4da'}`,
                  borderRadius: '20px',
                  cursor: 'pointer',
                  fontSize: '14px',
                  transition: 'all 0.2s',
                }}
              >
                {file}
              </div>
            ))}
          </div>
        </div>
        <div>
          <h4 style={{ margin: '0 0 8px 0' }}>Загруженные файлы</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {loadedFiles.map(file => (
              <div
                key={file}
                onClick={() => handleFileClick(file)}
                style={{
                  padding: '4px 12px',
                  backgroundColor: '#c3e6cb',
                  border: '1px solid #28a745',
                  borderRadius: '20px',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: 'bold',
                }}
              >
                {file}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Нижняя часть: имя, роль, вьювер и правая панель (как в исходной версии) */}
      <div style={{ padding: '8px', borderBottom: '1px solid #ddd', display: 'flex', gap: '12px', alignItems: 'center', background: '#f7f7f7' }}>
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
        <div style={{ fontWeight: 'bold' }}>Текущая роль: {role === 'inspector' ? 'Проверяющий' : 'Исправляющий'}</div>
      </div>

      <div style={{ display: 'flex', height: 'calc(100vh - 130px)' }}>
        <div style={{ flex: 1 }}>
          <IfcViewer
            ref={viewerRef}
            onElementSelected={onElementSelected}
            elementsStatuses={Object.fromEntries(Object.entries(elements).map(([k, v]) => [k, v.current_status]))}
            onModelLoaded={handleModelLoaded}
            onModelUnloaded={handleModelUnloaded}
          />
        </div>

        <div style={{ width: '360px', borderLeft: '1px solid #ddd', padding: '12px', overflowY: 'auto', background: '#fff' }}>
          <h3>Элемент: {selectedGlobalId || '-'}</h3>
          <div>
            <strong>Текущий статус:</strong>{' '}
            {selectedGlobalId ? (elements[selectedGlobalId]?.current_status || 'NOT_CHECKED') : '-'}
          </div>

          <div style={{ marginTop: '8px' }}>
            <button onClick={() => changeStatus('OK')}>Пометить OK</button>
            <button onClick={() => changeStatus('NOT_OK')}>Пометить NOT OK</button>
            <button onClick={() => changeStatus('NOT_CHECKED')}>Пометить NOT CHECKED</button>
          </div>

          <div style={{ marginTop: '16px' }}>
            <h4>Комментарий</h4>
            <textarea value={commentText} onChange={(e) => setCommentText(e.target.value)} style={{ width: '100%', height: '80px' }} />
            <div style={{ marginTop: '8px' }}>
              <button onClick={() => sendComment()}>Отправить комментарий</button>
              <button onClick={() => sendComment('NOT_OK')}>Отправить + пометить NOT OK</button>
              <button onClick={() => sendComment('OK')}>Отправить + пометить OK</button>
            </div>
          </div>

          <div style={{ marginTop: '16px' }}>
            <h4>История статусов</h4>
            <ul>
              {history.map((h) => (
                <li key={h.id}>
                  [{h.timestamp}] {h.user_name} : {h.old_status} → {h.new_status}
                </li>
              ))}
            </ul>
          </div>

          <div style={{ marginTop: '16px' }}>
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
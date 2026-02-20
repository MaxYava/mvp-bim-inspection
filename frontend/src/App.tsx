import React, { useEffect, useState, useRef } from 'react';
import IfcViewer, { IfcViewerHandle } from './IfcViewer';
import io from 'socket.io-client';
import { 
  getAvailableModels, 
  fetchElements, 
  postStatus, 
  postComment, 
  fetchComments, 
  fetchHistory 
} from './api';

const SOCKET_URL = (import.meta.env.VITE_API_BASE || 'http://localhost:3000') as string;
const socket = io(SOCKET_URL);

type ElementRow = {
  id: string;
  model_id: string;
  global_id: string;
  express_id: number | null;
  current_status: string;
};

type ModelInfo = {
  id: string;      // UUID из БД
  name: string;    // имя файла
};

export default function App() {
  const [role, setRole] = useState<'inspector' | 'fixer'>(() => (localStorage.getItem('role') as 'inspector' | 'fixer') || 'inspector');
  const [userName, setUserName] = useState<string>(() => localStorage.getItem('userName') || 'user1');
  const [availableModels, setAvailableModels] = useState<string[]>([]); // имена файлов в папке models
  const [loadedModels, setLoadedModels] = useState<ModelInfo[]>([]);    // модели, уже загруженные в БД
  const [elementsMap, setElementsMap] = useState<Record<string, Record<string, ElementRow>>>({}); // modelId -> globalId -> row
  const [selectedElement, setSelectedElement] = useState<{ modelId: string; globalId: string } | null>(null);
  const [comments, setComments] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [commentText, setCommentText] = useState('');

  const viewerRef = useRef<IfcViewerHandle>(null);

  useEffect(() => {
    localStorage.setItem('role', role);
  }, [role]);

  useEffect(() => {
    localStorage.setItem('userName', userName);
  }, [userName]);

  // Загружаем список доступных файлов из папки models
  useEffect(() => {
    getAvailableModels().then(setAvailableModels).catch(console.error);
  }, []);

  // Загружаем уже загруженные модели из БД (при старте)
  useEffect(() => {
    fetch('/api/models/db')
      .then(res => res.json())
      .then((models: ModelInfo[]) => {
        setLoadedModels(models);
        // Загружаем элементы для каждой модели
        models.forEach(model => {
          fetchElements(model.name).then(res => {
            const map: Record<string, ElementRow> = {};
            res.elements.forEach((el: any) => {
              map[el.global_id] = el;
            });
            setElementsMap(prev => ({ ...prev, [model.id]: map }));
          });
        });
      })
      .catch(console.error);
  }, []);

  // socket updates
  useEffect(() => {
    socket.on('elementUpdated', (data: any) => {
      const { modelId, globalId, newStatus, userName: u, last_modified_at } = data;
      setElementsMap(prev => {
        const modelMap = prev[modelId];
        if (!modelMap || !modelMap[globalId]) return prev;
        return {
          ...prev,
          [modelId]: {
            ...modelMap,
            [globalId]: { ...modelMap[globalId], current_status: newStatus, last_modified_by: u, last_modified_at }
          }
        };
      });
      if (selectedElement && selectedElement.modelId === modelId && selectedElement.globalId === globalId) {
        loadCommentsAndHistory(modelId, globalId);
      }
    });
    socket.on('commentAdded', (data: any) => {
      const { modelId, globalId } = data;
      if (selectedElement && selectedElement.modelId === modelId && selectedElement.globalId === globalId) {
        loadCommentsAndHistory(modelId, globalId);
      }
    });
    return () => {
      socket.off('elementUpdated');
      socket.off('commentAdded');
    };
  }, [selectedElement]);

  async function loadCommentsAndHistory(modelId: string, globalId: string) {
    const commentsRes = await fetchComments(modelId, globalId);
    setComments(commentsRes.comments || []);
    const historyRes = await fetchHistory(modelId, globalId);
    setHistory(historyRes.history || []);
  }

  const handleElementSelected = (modelId: string | null, globalId: string | null, expressId?: number) => {
    if (modelId && globalId) {
      setSelectedElement({ modelId, globalId });
      loadCommentsAndHistory(modelId, globalId);
    } else {
      setSelectedElement(null);
      setComments([]);
      setHistory([]);
    }
  };

  const handleModelLoaded = (modelId: string, modelName: string) => {
    setLoadedModels(prev => [...prev, { id: modelId, name: modelName }]);
    // Загружаем элементы для новой модели
    fetchElements(modelName).then(res => {
      const map: Record<string, ElementRow> = {};
      res.elements.forEach((el: any) => {
        map[el.global_id] = el;
      });
      setElementsMap(prev => ({ ...prev, [modelId]: map }));
    });
  };

  const loadModel = async (modelName: string) => {
    if (viewerRef.current) {
      await viewerRef.current.loadModel(modelName);
    }
  };

  const changeStatus = async (newStatus: string) => {
    if (!selectedElement) return alert('Сначала выберите элемент в 3D-вьювере');
    await postStatus(selectedElement.modelId, selectedElement.globalId, newStatus, userName);
    // сокет обновит map
  };

  const sendComment = async (withStatus?: string) => {
    if (!selectedElement) return alert('Выберите элемент');
    await postComment(selectedElement.modelId, selectedElement.globalId, commentText, userName, withStatus);
    setCommentText('');
    await loadCommentsAndHistory(selectedElement.modelId, selectedElement.globalId);
  };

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
        <div style={{ marginLeft: 20 }}>
          <span>Доступные модели:</span>
          {availableModels.map(name => (
            <button key={name} onClick={() => loadModel(name)} style={{ marginLeft: 8 }}>
              {name}
            </button>
          ))}
        </div>
        <div style={{ marginLeft: 20 }}>
          <span>Загруженные:</span>
          {loadedModels.map(m => (
            <span key={m.id} style={{ marginLeft: 8, background: '#eee', padding: '2px 6px', borderRadius: 4 }}>
              {m.name}
            </span>
          ))}
        </div>
      </div>

      <div className="main">
        <div className="viewer">
          <IfcViewer
            ref={viewerRef}
            onElementSelected={handleElementSelected}
            onModelLoaded={handleModelLoaded}
          />
        </div>

        <div className="panel">
          <h3>Элемент: {selectedElement ? `${selectedElement.modelId.slice(0,8)}/${selectedElement.globalId}` : '-'}</h3>
          <div>
            <strong>Текущий статус:</strong>{' '}
            {selectedElement ? (elementsMap[selectedElement.modelId]?.[selectedElement.globalId]?.current_status || 'NOT_CHECKED') : '-'}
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
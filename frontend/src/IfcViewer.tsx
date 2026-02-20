// Отключаем многопоточность ДО импорта библиотеки
if (typeof window !== 'undefined') {
  (window as any).__USE_WEB_IFC_MT__ = false;
}

import React, { useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { IfcViewerAPI } from 'web-ifc-viewer';
import { getModelFileUrl, initModelOnServer } from './api';

type Props = {
  onElementSelected: (modelId: string | null, globalId: string | null, expressId?: number) => void;
  onModelLoaded: (modelId: string, modelName: string) => void;
};

export type IfcViewerHandle = {
  loadModel: (modelName: string) => Promise<void>;
};

const IfcViewer = forwardRef<IfcViewerHandle, Props>(({ onElementSelected, onModelLoaded }, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<IfcViewerAPI | null>(null);
  // Связь между числовым modelID (из web-ifc) и UUID модели из БД
  const modelMapRef = useRef<Map<number, string>>(new Map());

  useImperativeHandle(ref, () => ({
    async loadModel(modelName: string) {
      if (!viewerRef.current) return;
      try {
        const fileUrl = await getModelFileUrl(modelName);
        await viewerRef.current.IFC.loadIfcUrl(fileUrl);
        const models = viewerRef.current.context.items.ifcModels;
        const model = models[models.length - 1];
        const modelID = model.modelID;

        // Получаем все элементы модели для инициализации на сервере
        const elementsData = await getAllElementsWithGlobalId(viewerRef.current, modelID);
        const result = await initModelOnServer(modelName, elementsData);
        const modelId = result.modelId; // UUID из БД

        modelMapRef.current.set(modelID, modelId);
        onModelLoaded(modelId, modelName);
      } catch (error) {
        console.error('Ошибка загрузки модели:', error);
      }
    }
  }));

  useEffect(() => {
    if (!containerRef.current) return;

    const viewer = new IfcViewerAPI({ container: containerRef.current, backgroundColor: 0xffffff });
    viewerRef.current = viewer;

    viewer.IFC.setWasmPath('/');
    viewer.axes.setAxes();
    viewer.grid.setGrid();

    // Настройка камеры
    if (viewer.camera) {
      viewer.camera.updateAspect();
      viewer.camera.setPosition({ x: 10, y: 10, z: 10 });
      viewer.camera.target.set(0, 0, 0);
    }

    const handleClick = async (event: MouseEvent) => {
      if (!viewerRef.current) return;
      try {
        const result = await viewerRef.current.IFC.selector.pickIfcItem();
        if (!result) {
          onElementSelected(null, null);
          return;
        }
        const { modelID, id: expressID } = result;
        const modelId = modelMapRef.current.get(modelID);
        if (!modelId) {
          console.warn('Модель не найдена в modelMap');
          return;
        }
        const props = await viewerRef.current.IFC.getProperties(modelID, expressID, true);
        let globalId: string | null = null;
        if (props && props.GlobalId) {
          if (typeof props.GlobalId === 'object' && props.GlobalId.value) {
            globalId = props.GlobalId.value;
          } else if (typeof props.GlobalId === 'string') {
            globalId = props.GlobalId;
          }
        }
        if (!globalId) {
          console.warn('GlobalId не найден, используется expressID');
          globalId = `express_${expressID}`;
        }
        onElementSelected(modelId, globalId, expressID);
      } catch (e) {
        console.error('Ошибка при выборе элемента:', e);
      }
    };

    window.addEventListener('click', handleClick);

    return () => {
      window.removeEventListener('click', handleClick);
      viewer.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={containerRef} style={{ width: '100%', height: '100vh' }} />;
});

export default IfcViewer;

// Вспомогательная функция для получения всех GlobalId из модели по modelID
async function getAllElementsWithGlobalId(viewer: IfcViewerAPI, modelID: number): Promise<Array<{ globalId: string; expressId: number }>> {
  const elements: Array<{ globalId: string; expressId: number }> = [];
  try {
    const allExpressIDs = await viewer.IFC.getAllItemsOfType(modelID, 'IFCELEMENT', false);
    for (const expressID of allExpressIDs) {
      try {
        const props = await viewer.IFC.getProperties(modelID, expressID, true);
        if (props && props.GlobalId) {
          let globalId: string | null = null;
          if (typeof props.GlobalId === 'object' && props.GlobalId.value) {
            globalId = props.GlobalId.value;
          } else if (typeof props.GlobalId === 'string') {
            globalId = props.GlobalId;
          }
          if (globalId) {
            elements.push({ globalId, expressId: expressID });
          }
        }
      } catch (err) {
        // Игнорируем элементы без свойств
      }
    }
  } catch (e) {
    console.error('Ошибка при обходе модели:', e);
  }
  return elements;
}
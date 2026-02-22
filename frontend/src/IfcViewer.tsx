import React, { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { IfcViewerAPI } from 'web-ifc-viewer';
import { getModelFileUrl, initModelOnServer } from './api';
import { IfcViewerHandle } from './types';

type Props = {
  onElementSelected: (globalId: string | null, expressId?: number) => void;
  elementsStatuses: Record<string, string>;
  onModelLoaded?: (fileName: string) => void;
  onModelUnloaded?: (fileName: string) => void;
};

const IfcViewer = forwardRef<IfcViewerHandle, Props>(({
  onElementSelected,
  elementsStatuses,
  onModelLoaded,
  onModelUnloaded
}, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<IfcViewerAPI | null>(null);
  const modelsMapRef = useRef<Map<string, any>>(new Map());

  useImperativeHandle(ref, () => ({
    loadModel: async (fileName: string) => {
      if (!viewerRef.current) return;
      if (modelsMapRef.current.has(fileName)) {
        console.log(`Model ${fileName} already loaded`);
        return;
      }
      try {
        const fileUrl = await getModelFileUrl(fileName);
        console.log(`Loading model ${fileName} from ${fileUrl}`);
        const response = await fetch(fileUrl);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        const arrayBuffer = await response.arrayBuffer();

        // Создаём Blob и временный URL
        const blob = new Blob([arrayBuffer], { type: 'application/octet-stream' });
        const blobUrl = URL.createObjectURL(blob);

        let model;
        try {
          model = await viewerRef.current.IFC.loadIfcUrl(blobUrl);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }

        modelsMapRef.current.set(fileName, model);
        console.log(`Model ${fileName} loaded, modelID: ${model.modelID}`);

        // Собираем элементы и отправляем на сервер
        const modelNameWithoutExt = fileName.replace(/\.ifc$/i, '');
        const elementsData = await getAllElementsWithGlobalIdForModel(viewerRef.current, model.modelID);
        if (elementsData.length > 0) {
          await initModelOnServer(modelNameWithoutExt, elementsData);
          console.log(`Sent ${elementsData.length} elements for ${fileName}`);
        } else {
          console.warn(`No elements with GlobalId found in ${fileName}`);
        }

        if (onModelLoaded) onModelLoaded(fileName);
      } catch (error) {
        console.error(`Ошибка загрузки модели ${fileName}:`, error);
      }
    },
    unloadModel: async (fileName: string) => {
      if (!viewerRef.current) return;
      const model = modelsMapRef.current.get(fileName);
      if (!model) {
        console.log(`Model ${fileName} not loaded`);
        return;
      }
      try {
        const modelID = model.modelID;
        let removed = false;

        // Пытаемся удалить через ifcManager (наиболее вероятный способ)
        if (viewerRef.current.IFC.loader?.ifcManager?.removeModel) {
          await viewerRef.current.IFC.loader.ifcManager.removeModel(modelID);
          removed = true;
          console.log(`Removed model via ifcManager.removeModel, ID: ${modelID}`);
        }
        // Альтернативный метод
        else if (viewerRef.current.IFC.removeModel) {
          await viewerRef.current.IFC.removeModel(modelID);
          removed = true;
          console.log(`Removed model via IFC.removeModel, ID: ${modelID}`);
        }
        else if (viewerRef.current.IFC.unloadIfcModel) {
          await viewerRef.current.IFC.unloadIfcModel(modelID);
          removed = true;
          console.log(`Removed model via IFC.unloadIfcModel, ID: ${modelID}`);
        }
        else {
          // Пробуем удалить через сцену, если доступна
          if (viewerRef.current.context?.scene) {
            viewerRef.current.context.scene.remove(model);
            removed = true;
            console.log('Removed model from context.scene');
          } else {
            console.warn('No method to unload model and no scene access');
          }
        }

        if (removed) {
          modelsMapRef.current.delete(fileName);
          console.log(`Model ${fileName} unloaded successfully`);
          if (onModelUnloaded) onModelUnloaded(fileName);
        } else {
          console.error(`Failed to unload model ${fileName}: no working method`);
        }
      } catch (error) {
        console.error(`Ошибка выгрузки модели ${fileName}:`, error);
      }
    }
  }));

  // Инициализация вьювера
  useEffect(() => {
    if (!containerRef.current) return;

    const viewer = new IfcViewerAPI({
      container: containerRef.current,
      backgroundColor: 0xffffff,
      useWebWorkers: false,
    });
    viewerRef.current = viewer;

    viewer.axes.setAxes();
    viewer.grid.setGrid();

    // Отладка: посмотрим, какие методы доступны
    console.log('Available IFC methods:', Object.keys(viewer.IFC));
    console.log('Available ifcManager:', viewer.IFC.loader?.ifcManager);

    const handleClick = async (event: MouseEvent) => {
      if (!viewerRef.current) return;
      try {
        const result = await viewerRef.current.IFC.selector.pickIfcItem();
        if (!result) {
          onElementSelected(null);
          return;
        }
        const { modelID, id: expressID } = result;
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
          console.warn('No GlobalId found, using expressID as fallback');
          globalId = `express_${expressID}`;
        }
        onElementSelected(globalId, expressID);
      } catch (e) {
        console.error('Pick error', e);
      }
    };

    window.addEventListener('click', handleClick);

    return () => {
      window.removeEventListener('click', handleClick);
      viewer.dispose();
    };
  }, []);

  // Заглушка для подсветки статусов
  useEffect(() => {
    if (!viewerRef.current || Object.keys(elementsStatuses).length === 0) return;
    // TODO: подсветка элементов
  }, [elementsStatuses]);

  return <div ref={containerRef} style={{ width: '100%', height: '100vh' }} />;
});

// Вспомогательная функция для сбора элементов (без изменений)
async function getAllElementsWithGlobalIdForModel(viewer: IfcViewerAPI, modelID: number): Promise<Array<{ globalId: string; expressId: number }>> {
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
        // игнорируем ошибки отдельных элементов
      }
    }
  } catch (e) {
    console.error('Failed to traverse model:', e);
  }
  return elements;
}

export default IfcViewer;
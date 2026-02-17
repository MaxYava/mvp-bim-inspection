import React, { useEffect, useRef } from 'react';
import { IfcViewerAPI } from 'web-ifc-viewer';
import { getModelFileUrl, initModelOnServer } from './api';

type Props = {
  modelName: string;
  onElementSelected: (globalId: string | null, expressId?: number) => void;
  elementsStatuses: Record<string, string>;
  onElementsInitialized: () => void; // уведомление о том, что элементы отправлены на сервер
};

export default function IfcViewer({ modelName, onElementSelected, elementsStatuses, onElementsInitialized }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<IfcViewerAPI | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const viewer = new IfcViewerAPI({ container: containerRef.current, backgroundColor: 0xffffff });
    viewerRef.current = viewer;

    viewer.axes.setAxes();
    viewer.grid.setGrid();

    (async () => {
      try {
        const fileUrl = await getModelFileUrl(modelName);
        // Загружаем модель
        await viewer.IFC.loadIfcUrl(fileUrl);
        console.log('Model loaded');

        // Настройка камеры (для версии 0.0.69)
        if (viewer.camera) {
          viewer.camera.updateAspect();
          viewer.camera.setPosition({ x: 10, y: 10, z: 10 });
          viewer.camera.target.set(0, 0, 0);
        }

        // --- Сбор всех элементов и отправка на сервер ---
        const elementsData = await getAllElementsWithGlobalId(viewer);
        if (elementsData.length > 0) {
          await initModelOnServer(modelName, elementsData);
          console.log(`Sent ${elementsData.length} elements to server`);
          onElementsInitialized(); // сообщаем App, что элементы созданы
        } else {
          console.warn('No elements with GlobalId found in IFC');
        }
      } catch (error) {
        console.error('Error during model initialization:', error);
      }
    })();

    // Обработчик клика для выбора элемента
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
        // Извлекаем GlobalId
        let globalId: string | null = null;
        if (props && props.GlobalId) {
          if (typeof props.GlobalId === 'object' && props.GlobalId.value) {
            globalId = props.GlobalId.value;
          } else if (typeof props.GlobalId === 'string') {
            globalId = props.GlobalId;
          }
        }
        if (!globalId) {
          console.warn('No GlobalId found for this element, using expressID as fallback');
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Пустой массив зависимостей – эффект срабатывает только один раз при монтировании

  // Здесь можно добавить подсветку статусов, когда у вас будет маппинг globalId → expressID
  // Пока заглушка
  useEffect(() => {
    if (!viewerRef.current || Object.keys(elementsStatuses).length === 0) return;
    // TODO: реализовать подсветку с помощью viewer.IFC.createSubset()
  }, [elementsStatuses]);

  return <div ref={containerRef} style={{ width: '100%', height: '100vh' }} />;
}

// Вспомогательная функция для обхода всех элементов IFC и получения GlobalId + expressID
async function getAllElementsWithGlobalId(viewer: IfcViewerAPI): Promise<Array<{ globalId: string; expressId: number }>> {
  const elements: Array<{ globalId: string; expressId: number }> = [];
  try {
    // Получаем все загруженные модели (обычно одна)
    const models = viewer.context.items.ifcModels;
    for (const model of models) {
      const modelID = model.modelID;
      // Получаем все expressID для типа IFCELEMENT (можно расширить до IFCPRODUCT)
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
          // Пропускаем элементы, у которых нет свойств
          console.warn(`Skipping element ${expressID}:`, err);
        }
      }
    }
  } catch (e) {
    console.error('Failed to traverse model:', e);
  }
  return elements;
}
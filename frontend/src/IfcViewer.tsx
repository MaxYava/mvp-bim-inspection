import React, { useEffect, useRef } from 'react';
import { IfcViewerAPI } from 'web-ifc-viewer';
import { getModelFileUrl, initModelOnServer } from './api';

type Props = {
  modelName: string;
  onElementSelected: (globalId: string | null, expressId?: number) => void;
  elementsStatuses: Record<string, string>;
  onElementsInitialized: () => void;
};

export default function IfcViewer({ modelName, onElementSelected, elementsStatuses, onElementsInitialized }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<IfcViewerAPI | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const viewer = new IfcViewerAPI({
      container: containerRef.current,
      backgroundColor: 0xffffff,
      useWebWorkers: false, // отключаем воркеры
    });
    viewerRef.current = viewer;

    viewer.axes.setAxes();
    viewer.grid.setGrid();

    (async () => {
      try {
        console.log('1. Начинаем загрузку модели...');
        const fileUrl = await getModelFileUrl(modelName);
        console.log('2. URL файла:', fileUrl);

        console.log('3. Вызываем viewer.IFC.loadIfcUrl...');
        // Загружаем напрямую через URL (не ждём, так как это не Promise)
        viewer.IFC.loadIfcUrl(fileUrl);

        // Ждём, пока модель появится в сцене
        console.log('4. Ожидаем появления модели...');
        const modelLoaded = await waitForModel(viewer, 15000);
        if (!modelLoaded) {
          throw new Error('Модель не загрузилась в течение 15 секунд');
        }
        console.log('5. ✅ Модель успешно загружена!');

        // Подгоняем камеру
        viewer.camera.fitToScene();

        // Собираем элементы и отправляем на сервер
        const elementsData = await getAllElementsWithGlobalId(viewer);
        if (elementsData.length > 0) {
          await initModelOnServer(modelName, elementsData);
          console.log(`Отправлено ${elementsData.length} элементов на сервер`);
          onElementsInitialized();
        } else {
          console.warn('Не найдено элементов с GlobalId в IFC');
        }
      } catch (error) {
        console.error('❌ Ошибка загрузки IFC:', error);
      }
    })();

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
          console.warn('GlobalId не найден, используем expressID как запасной');
          globalId = `express_${expressID}`;
        }
        onElementSelected(globalId, expressID);
      } catch (e) {
        console.error('Ошибка выбора элемента:', e);
      }
    };

    window.addEventListener('click', handleClick);

    return () => {
      window.removeEventListener('click', handleClick);
      viewer.dispose();
    };
  }, []);

  // Заглушка для подсветки статусов (пока не реализовано)
  useEffect(() => {
    if (!viewerRef.current || Object.keys(elementsStatuses).length === 0) return;
    // TODO: реализовать подсветку через viewer.IFC.createSubset()
  }, [elementsStatuses]);

  return <div ref={containerRef} style={{ width: '100%', height: '100vh' }} />;
}

// Функция ожидания появления модели в сцене
function waitForModel(viewer: IfcViewerAPI, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const interval = setInterval(() => {
      // Проверяем, есть ли загруженные модели
      if (viewer.context.items.ifcModels.length > 0) {
        clearInterval(interval);
        resolve(true);
      } else if (Date.now() - startTime > timeoutMs) {
        clearInterval(interval);
        resolve(false);
      }
    }, 200);
  });
}

async function getAllElementsWithGlobalId(viewer: IfcViewerAPI): Promise<Array<{ globalId: string; expressId: number }>> {
  const elements: Array<{ globalId: string; expressId: number }> = [];
  try {
    const models = viewer.context.items.ifcModels;
    for (const model of models) {
      const modelID = model.modelID;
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
    }
  } catch (e) {
    console.error('Ошибка обхода модели:', e);
  }
  return elements;
}
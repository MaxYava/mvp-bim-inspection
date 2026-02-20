// Отключаем многопоточность ДО импорта библиотеки
if (typeof window !== 'undefined') {
  (window as any).__USE_WEB_IFC_MT__ = false;
}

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

    const viewer = new IfcViewerAPI({ container: containerRef.current, backgroundColor: 0xffffff });
    viewerRef.current = viewer;

    // Указываем путь к wasm (корень сайта)
    viewer.IFC.setWasmPath('/');

    viewer.axes.setAxes();
    viewer.grid.setGrid();

    (async () => {
      try {
        console.log('1️⃣ Получение URL модели...');
        const fileUrl = await getModelFileUrl(modelName);
        console.log('   ✅ URL:', fileUrl);

        console.log('2️⃣ Проверка доступности файла (HEAD)...');
        const headResponse = await fetch(fileUrl, { method: 'HEAD' });
        if (!headResponse.ok) throw new Error(`Файл не найден (${headResponse.status})`);
        console.log('   ✅ Файл доступен');

        console.log('3️⃣ Загрузка модели через loadIfcUrl...');
        await viewer.IFC.loadIfcUrl(fileUrl);
        console.log('   ✅ Модель загружена');

        // Проверка, что модель в сцене
        if (viewer.context.items.ifcModels.length === 0) {
          throw new Error('Модель не добавлена в сцену');
        }

        console.log('4️⃣ Настройка камеры...');
        if (viewer.camera) {
          viewer.camera.updateAspect();
          viewer.camera.setPosition({ x: 10, y: 10, z: 10 });
          viewer.camera.target.set(0, 0, 0);
        }
        console.log('   ✅ Камера настроена');

        console.log('5️⃣ Сбор элементов с GlobalId...');
        const elementsData = await getAllElementsWithGlobalId(viewer);
        console.log(`   ✅ Найдено элементов с GlobalId: ${elementsData.length}`);

        if (elementsData.length > 0) {
          console.log('6️⃣ Отправка на сервер...');
          await initModelOnServer(modelName, elementsData);
          console.log('   ✅ Данные отправлены');
          onElementsInitialized();
        } else {
          console.warn('⚠️ В модели нет элементов с GlobalId');
        }

        console.log('🎉 Готово!');
      } catch (error) {
        console.error('❌ Ошибка загрузки модели:', error);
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
          console.warn('⚠️ GlobalId не найден, используется expressID');
          globalId = `express_${expressID}`;
        }
        onElementSelected(globalId, expressID);
      } catch (e) {
        console.error('❌ Ошибка при выборе элемента:', e);
      }
    };

    window.addEventListener('click', handleClick);

    return () => {
      window.removeEventListener('click', handleClick);
      viewer.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Подсветка статусов (пока заглушка)
  useEffect(() => {
    if (!viewerRef.current || Object.keys(elementsStatuses).length === 0) return;
    // TODO: реализовать подсветку через viewer.IFC.createSubset()
  }, [elementsStatuses]);

  return <div ref={containerRef} style={{ width: '100%', height: '100vh' }} />;
}

// Вспомогательная функция для получения всех GlobalId из модели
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
          // Игнорируем элементы без свойств
        }
      }
    }
  } catch (e) {
    console.error('Ошибка при обходе модели:', e);
  }
  return elements;
}

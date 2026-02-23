import React, { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { IfcViewerAPI } from 'web-ifc-viewer';
import { getModelFileUrl, initModelOnServer } from './api';
import { IfcViewerHandle } from './types';
import * as THREE from 'three';

type Props = {
  onElementSelected: (globalId: string | null, expressId?: number) => void;
  elementsStatuses: Record<string, string>;
  onModelLoaded?: (fileName: string) => void;
  onModelUnloaded?: (fileName: string) => void;
  flightMode?: boolean;
  onFlightExit?: () => void;
};

// OK и NOT_CHECKED не красятся — только проблемные статусы видны
const COLORED_STATUSES: Record<string, THREE.MeshLambertMaterial> = {
  NOT_OK:           new THREE.MeshLambertMaterial({ color: 0xff2222, transparent: true, opacity: 0.85 }),
  SENT_FOR_REVIEW:  new THREE.MeshLambertMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.85 }),
};

const SELECTION_MAT = new THREE.MeshLambertMaterial({
  color: 0x2266ff, transparent: true, opacity: 0.45, depthTest: false,
});

function getCamera(v: IfcViewerAPI): THREE.PerspectiveCamera | null {
  const c = (v as any).context;
  return c?.ifcCamera?.perspectiveCamera ?? c?.getCamera?.() ?? c?.camera ?? (v as any).camera ?? null;
}
function getRenderer(v: IfcViewerAPI): THREE.WebGLRenderer | null {
  const c = (v as any).context;
  return c?.renderer?.renderer ?? c?.renderer ?? null;
}
function getScene(v: IfcViewerAPI): THREE.Scene | null {
  const c = (v as any).context;
  return c?.scene?.scene ?? c?.scene ?? null;
}
function disableBuiltinControls(v: IfcViewerAPI) {
  for (const ctrl of [
    (v as any).controls, (v as any).cameraControls,
    (v as any).context?.controls, (v as any).context?.ifcCamera?.cameraControls,
    (v as any).IFC?.selector?.controls,
  ]) { if (!ctrl) continue; try { ctrl.enabled = false; } catch { /**/ } }
}
function toModelName(f: string) { return f.replace(/\.ifc$/i, '').replace(/\s+/g, '_'); }

const IfcViewer = forwardRef<IfcViewerHandle, Props>(
  ({ onElementSelected, elementsStatuses, onModelLoaded, onModelUnloaded, flightMode = false, onFlightExit }, ref) => {

    const containerRef   = useRef<HTMLDivElement>(null);
    const viewerRef      = useRef<IfcViewerAPI | null>(null);
    const modelsMapRef   = useRef<Map<string, any>>(new Map());
    const globalIdMapRef = useRef<Map<string, { modelID: number; expressID: number }>>(new Map());
    const onSelRef       = useRef(onElementSelected);
    const onExitRef      = useRef(onFlightExit);
    const prevStatuses   = useRef<Record<string, string>>({});
    const selectedRef    = useRef<{ modelID: number; expressID: number } | null>(null);

    const orbitTarget = useRef(new THREE.Vector3(0, 0, 0));
    const orbitRadius = useRef(20);
    const orbitTheta  = useRef(Math.PI / 4);
    const orbitPhi    = useRef(Math.PI / 4);
    const isOrbiting  = useRef(false);
    const isPanning   = useRef(false);
    const lastMouse   = useRef({ x: 0, y: 0 });
    const mdPos       = useRef({ x: 0, y: 0 });

    const keyState = useRef({ w:false,a:false,s:false,d:false,q:false,e:false,shift:false });
    const euler    = useRef(new THREE.Euler(0,0,0,'YXZ'));
    const isLocked = useRef(false);
    const animRef  = useRef<number>();

    useEffect(() => { onSelRef.current = onElementSelected; }, [onElementSelected]);
    useEffect(() => { onExitRef.current = onFlightExit; }, [onFlightExit]);

    const applyCameraFromOrbit = () => {
      const cam = viewerRef.current ? getCamera(viewerRef.current) : null;
      if (!cam) return;
      const phi = Math.max(0.01, Math.min(Math.PI-0.01, orbitPhi.current));
      const r   = Math.max(0.5, orbitRadius.current);
      cam.position.set(
        orbitTarget.current.x + r * Math.sin(phi) * Math.sin(orbitTheta.current),
        orbitTarget.current.y + r * Math.cos(phi),
        orbitTarget.current.z + r * Math.sin(phi) * Math.cos(orbitTheta.current),
      );
      cam.lookAt(orbitTarget.current);
      cam.updateProjectionMatrix?.();
    };

    const syncOrbitFromCamera = () => {
      const cam = viewerRef.current ? getCamera(viewerRef.current) : null;
      if (!cam) return;
      const dir = new THREE.Vector3();
      cam.getWorldDirection(dir);
      orbitTarget.current.copy(cam.position).addScaledVector(dir, orbitRadius.current);
      const delta = cam.position.clone().sub(orbitTarget.current);
      orbitRadius.current = Math.max(0.5, delta.length());
      orbitTheta.current  = Math.atan2(delta.x, delta.z);
      orbitPhi.current    = Math.acos(Math.max(-1, Math.min(1, delta.y / orbitRadius.current)));
    };

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      if (flightMode) {
        container.requestPointerLock();
        const cam = viewerRef.current ? getCamera(viewerRef.current) : null;
        if (cam) euler.current.setFromQuaternion(cam.quaternion, 'YXZ');
      } else {
        if (document.pointerLockElement === container) document.exitPointerLock();
        syncOrbitFromCamera();
      }
    }, [flightMode]);

    useImperativeHandle(ref, () => ({
      loadModel: async (fileName: string) => {
        if (!viewerRef.current || modelsMapRef.current.has(fileName)) return;
        try {
          const url  = await getModelFileUrl(fileName);
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blobUrl = URL.createObjectURL(new Blob([await resp.arrayBuffer()], { type: 'application/octet-stream' }));
          let model: any;
          try { model = await viewerRef.current.IFC.loadIfcUrl(blobUrl); }
          finally { URL.revokeObjectURL(blobUrl); }
          modelsMapRef.current.set(fileName, model);
          const name = toModelName(fileName);
          const els  = await getAllExpressIDs(viewerRef.current, model.modelID, name);
          if (els.length) {
            els.forEach(e => globalIdMapRef.current.set(e.globalId, { modelID: model.modelID, expressID: e.expressId }));
            await initModelOnServer(name, els);
          }
          onModelLoaded?.(fileName);
        } catch (e) { console.error('Load error:', e); }
      },
      unloadModel: async (fileName: string) => {
        if (!viewerRef.current) return;
        const model = modelsMapRef.current.get(fileName);
        if (!model) return;
        try {
          const { modelID } = model;
          for (const [g, i] of globalIdMapRef.current) if (i.modelID === modelID) globalIdMapRef.current.delete(g);
          const mgr = viewerRef.current.IFC.loader?.ifcManager;
          if (mgr?.removeModel) await mgr.removeModel(modelID);
          else if ((viewerRef.current.IFC as any).removeModel) await (viewerRef.current.IFC as any).removeModel(modelID);
          else (viewerRef.current as any).context?.scene?.remove(model);
          modelsMapRef.current.delete(fileName);
          onModelUnloaded?.(fileName);
        } catch (e) { console.error('Unload error:', e); }
      },
    }));

    // ── Подсветка статусов ────────────────────────────────────────────────────
    // Красим только проблемные: NOT_OK (красный), SENT_FOR_REVIEW (жёлтый)
    // OK и NOT_CHECKED — убираем подсветку
    const applyHighlight = (globalId: string, status: string) => {
      const v = viewerRef.current;
      if (!v) return;
      const info = globalIdMapRef.current.get(globalId);
      if (!info) return;
      const mgr   = v.IFC.loader?.ifcManager;
      const scene = getScene(v);
      if (!mgr || !scene) return;
      const cid = `status_${globalId}`;

      // Всегда сначала убираем все предыдущие подсветки для этого элемента
      for (const mat of Object.values(COLORED_STATUSES)) {
        try { mgr.removeSubset(info.modelID, mat, cid); } catch { /**/ }
      }

      const mat = COLORED_STATUSES[status];
      if (mat) {
        try {
          mgr.createSubset({ modelID: info.modelID, ids: [info.expressID], material: mat, scene, removePrevious: true, customID: cid });
        } catch (e) { console.warn('subset err:', e); }
      }
    };

    useEffect(() => {
      const prev = prevStatuses.current;
      const curr = elementsStatuses;
      for (const id of Object.keys(curr)) {
        if (prev[id] !== curr[id]) applyHighlight(id, curr[id]);
      }
      for (const id of Object.keys(prev)) {
        if (!Object.prototype.hasOwnProperty.call(curr, id)) applyHighlight(id, 'NOT_CHECKED');
      }
      prevStatuses.current = curr;
    }, [elementsStatuses]);

    const clearSelection = () => {
      const v = viewerRef.current;
      if (!v || !selectedRef.current) return;
      try { v.IFC.loader?.ifcManager?.removeSubset(selectedRef.current.modelID, SELECTION_MAT, '_sel'); } catch { /**/ }
      selectedRef.current = null;
    };
    const setSelection = (modelID: number, expressID: number) => {
      const v = viewerRef.current;
      if (!v) return;
      clearSelection();
      const mgr = v.IFC.loader?.ifcManager;
      const sc  = getScene(v);
      if (!mgr || !sc) return;
      try {
        mgr.createSubset({ modelID, ids: [expressID], material: SELECTION_MAT, scene: sc, removePrevious: true, customID: '_sel' });
        selectedRef.current = { modelID, expressID };
      } catch { /**/ }
    };

    useEffect(() => {
      if (!containerRef.current) return;
      const viewer = new IfcViewerAPI({ container: containerRef.current, backgroundColor: 0xf0f0f0, useWebWorkers: false });
      viewerRef.current = viewer;
      viewer.axes.setAxes();
      viewer.grid.setGrid();
      disableBuiltinControls(viewer);

      const cam = getCamera(viewer);
      if (cam) {
        const { x:tx, y:ty, z:tz } = orbitTarget.current;
        const r = orbitRadius.current, phi = orbitPhi.current, theta = orbitTheta.current;
        cam.position.set(tx + r*Math.sin(phi)*Math.sin(theta), ty + r*Math.cos(phi), tz + r*Math.sin(phi)*Math.cos(theta));
        cam.lookAt(orbitTarget.current);
        euler.current.setFromQuaternion(cam.quaternion, 'YXZ');
      }

      const container = containerRef.current!;

      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (document.activeElement as HTMLElement)?.tagName;
        if (tag==='INPUT'||tag==='TEXTAREA') return;
        switch(e.code){case'KeyW':keyState.current.w=true;break;case'KeyA':keyState.current.a=true;break;case'KeyS':keyState.current.s=true;break;case'KeyD':keyState.current.d=true;break;case'KeyQ':keyState.current.q=true;break;case'KeyE':keyState.current.e=true;break;case'ShiftLeft':case'ShiftRight':keyState.current.shift=true;break;}
      };
      const onKeyUp = (e: KeyboardEvent) => {
        switch(e.code){case'KeyW':keyState.current.w=false;break;case'KeyA':keyState.current.a=false;break;case'KeyS':keyState.current.s=false;break;case'KeyD':keyState.current.d=false;break;case'KeyQ':keyState.current.q=false;break;case'KeyE':keyState.current.e=false;break;case'ShiftLeft':case'ShiftRight':keyState.current.shift=false;break;}
      };

      const onLockChange = () => {
        isLocked.current = document.pointerLockElement === container;
        if (!isLocked.current) { syncOrbitFromCamera(); onExitRef.current?.(); }
      };
      const onMoveFlight = (e: MouseEvent) => {
        if (!isLocked.current) return;
        euler.current.y -= e.movementX*0.002;
        euler.current.x  = Math.max(-Math.PI/2, Math.min(Math.PI/2, euler.current.x - e.movementY*0.002));
      };

      const onMouseDown = (e: MouseEvent) => {
        if (isLocked.current) return;
        mdPos.current = { x: e.clientX, y: e.clientY };
        lastMouse.current = { x: e.clientX, y: e.clientY };
        if (e.button===0) isOrbiting.current = true;
        if (e.button===2) { isPanning.current = true; e.preventDefault(); }
      };
      const onMouseUp = () => { isOrbiting.current=false; isPanning.current=false; };
      const onMoveOrbit = (e: MouseEvent) => {
        if (isLocked.current) return;
        const dx = e.clientX-lastMouse.current.x, dy = e.clientY-lastMouse.current.y;
        lastMouse.current = { x: e.clientX, y: e.clientY };
        if (isOrbiting.current) {
          orbitTheta.current -= dx*0.005;
          orbitPhi.current = Math.max(0.01, Math.min(Math.PI-0.01, orbitPhi.current - dy*0.005));
          applyCameraFromOrbit();
        }
        if (isPanning.current) {
          const c = getCamera(viewer); if (!c) return;
          const right = new THREE.Vector3().setFromMatrixColumn(c.matrix,0);
          const up    = new THREE.Vector3().setFromMatrixColumn(c.matrix,1);
          const s = orbitRadius.current*0.001;
          orbitTarget.current.addScaledVector(right,-dx*s).add(up.multiplyScalar(dy*s));
          applyCameraFromOrbit();
        }
      };
      const onWheel = (e: WheelEvent) => {
        if (isLocked.current) return;
        e.preventDefault();
        orbitRadius.current = Math.max(0.5, Math.min(1000, orbitRadius.current*(e.deltaY>0?1.1:0.9)));
        applyCameraFromOrbit();
      };
      const onContextMenu = (e: MouseEvent) => e.preventDefault();

      const onClickPick = async (e: MouseEvent) => {
        if (isLocked.current) return;
        if (Math.abs(e.clientX-mdPos.current.x)+Math.abs(e.clientY-mdPos.current.y)>5) return;
        try {
          const result = await viewer.IFC.selector.pickIfcItem();
          if (!result) { clearSelection(); onSelRef.current(null); return; }
          const { modelID, id: expressID } = result;
          const entry     = [...modelsMapRef.current.entries()].find(([,m])=>m.modelID===modelID);
          const modelName = toModelName(entry?.[0]??'');
          let props: any;
          try { props = await viewer.IFC.getProperties(modelID, expressID, false); } catch { /**/ }
          let globalId: string | null = null;
          if (props?.GlobalId) globalId = typeof props.GlobalId==='object'?props.GlobalId.value:props.GlobalId;
          globalId ??= `${modelName}_express_${expressID}`;
          if (!globalIdMapRef.current.has(globalId)) globalIdMapRef.current.set(globalId, { modelID, expressID });
          // Обновляем orbit target
          try {
            const ctx = (viewer as any).context;
            const sc2 = getScene(viewer); const c2 = getCamera(viewer); const mouse = ctx?.mouse;
            if (mouse&&sc2&&c2) {
              const ray = new THREE.Raycaster(); ray.setFromCamera(mouse,c2);
              const meshes:THREE.Mesh[]=[]; sc2.traverse((o:any)=>{if(o.isMesh)meshes.push(o);});
              const hits = ray.intersectObjects(meshes,false);
              if (hits.length) {
                const pt = hits[0].point;
                orbitRadius.current = c2.position.distanceTo(pt);
                orbitTarget.current.copy(pt);
                const d = c2.position.clone().sub(pt);
                orbitTheta.current = Math.atan2(d.x,d.z);
                orbitPhi.current   = Math.acos(Math.max(-1,Math.min(1,d.y/orbitRadius.current)));
              }
            }
          } catch { /**/ }
          setSelection(modelID, expressID);
          onSelRef.current(globalId, expressID);
        } catch (err) { console.error('Pick error:',err); onSelRef.current(null); }
      };

      const animate = () => {
        animRef.current = requestAnimationFrame(animate);
        const cam=getCamera(viewer), renderer=getRenderer(viewer), scene=getScene(viewer);
        if (isLocked.current&&cam) {
          cam.quaternion.setFromEuler(euler.current);
          const speed=keyState.current.shift?0.5:0.12;
          const dir=new THREE.Vector3();
          if(keyState.current.w)dir.z-=1; if(keyState.current.s)dir.z+=1;
          if(keyState.current.a)dir.x-=1; if(keyState.current.d)dir.x+=1;
          if(keyState.current.e)dir.y+=1; if(keyState.current.q)dir.y-=1;
          if(dir.lengthSq()>0){dir.normalize().applyQuaternion(cam.quaternion);cam.position.addScaledVector(dir,speed);}
        }
        if(renderer&&scene&&cam)renderer.render(scene,cam);
        else try{(viewer as any).context?.render?.();}catch{/**/}
      };
      animate();

      window.addEventListener('keydown',onKeyDown);
      window.addEventListener('keyup',onKeyUp);
      window.addEventListener('mousemove',onMoveFlight);
      window.addEventListener('mousemove',onMoveOrbit);
      window.addEventListener('mouseup',onMouseUp);
      container.addEventListener('mousedown',onMouseDown);
      container.addEventListener('click',onClickPick);
      container.addEventListener('wheel',onWheel,{passive:false});
      container.addEventListener('contextmenu',onContextMenu);
      document.addEventListener('pointerlockchange',onLockChange);

      return () => {
        window.removeEventListener('keydown',onKeyDown);
        window.removeEventListener('keyup',onKeyUp);
        window.removeEventListener('mousemove',onMoveFlight);
        window.removeEventListener('mousemove',onMoveOrbit);
        window.removeEventListener('mouseup',onMouseUp);
        container.removeEventListener('mousedown',onMouseDown);
        container.removeEventListener('click',onClickPick);
        container.removeEventListener('wheel',onWheel);
        container.removeEventListener('contextmenu',onContextMenu);
        document.removeEventListener('pointerlockchange',onLockChange);
        if(animRef.current)cancelAnimationFrame(animRef.current);
        viewer.dispose();
      };
    }, []);

    return (
      <div style={{ position:'relative', width:'100%', height:'100%' }}>
        <div ref={containerRef} style={{ width:'100%', height:'100%' }} />

        {/* Легенда статусов */}
        <div style={{
          position:'absolute', top:10, left:10,
          background:'rgba(0,0,0,0.55)', color:'#fff', padding:'7px 11px',
          borderRadius:7, fontSize:11, pointerEvents:'none', lineHeight:1.8,
        }}>
          <div style={{ display:'flex', alignItems:'center', gap:6 }}>
            <div style={{ width:12, height:12, borderRadius:2, background:'#ff2222' }} />
            НЕ ОК
          </div>
          <div style={{ display:'flex', alignItems:'center', gap:6 }}>
            <div style={{ width:12, height:12, borderRadius:2, background:'#f59e0b' }} />
            Отправлено на проверку
          </div>
          <div style={{ display:'flex', alignItems:'center', gap:6 }}>
            <div style={{ width:12, height:12, borderRadius:2, background:'#2266ff' }} />
            Выбран
          </div>
        </div>

        {/* Подсказка управления */}
        <div style={{
          position:'absolute', bottom:10, left:'50%', transform:'translateX(-50%)',
          background:'rgba(0,0,0,0.5)', color:'#fff', padding:'4px 12px',
          borderRadius:6, fontSize:11, pointerEvents:'none', userSelect:'none', whiteSpace:'nowrap',
        }}>
          {flightMode
            ? '✈ WASD — движение · Q/E — вниз/вверх · Shift — ускорение · ESC — выйти'
            : '🖱 ЛКМ — орбита · ПКМ — пан · Колёсико — зум · Клик — выбор элемента'}
        </div>
      </div>
    );
  }
);

async function getAllExpressIDs(viewer: IfcViewerAPI, modelID: number, modelName: string) {
  const elements: Array<{ globalId: string; expressId: number }> = [];
  try {
    let ids: number[] = (await viewer.IFC.getAllItemsOfType(modelID,'IFCPRODUCT',false))??[];
    if(!ids.length) ids=(await viewer.IFC.getAllItemsOfType(modelID,'IFCELEMENT',false))??[];
    if(!ids.length&&(viewer.IFC as any).api) ids=(viewer.IFC as any).api.GetAllLines(modelID)??[];
    if(!ids.length){console.warn('No expressIDs for',modelID);return elements;}
    for(const expressId of ids){
      let globalId=`${modelName}_express_${expressId}`;
      try{
        const p=await viewer.IFC.getProperties(modelID,expressId,false);
        if(p?.GlobalId)globalId=typeof p.GlobalId==='object'?(p.GlobalId.value??globalId):p.GlobalId;
      }catch{/**/}
      elements.push({globalId,expressId});
    }
  }catch(e){console.error('getAllExpressIDs:',e);}
  return elements;
}

export default IfcViewer;

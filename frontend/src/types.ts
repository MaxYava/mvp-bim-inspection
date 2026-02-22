export interface IfcViewerHandle {
    loadModel: (fileName: string) => Promise<void>;
    unloadModel: (fileName: string) => Promise<void>;
  }
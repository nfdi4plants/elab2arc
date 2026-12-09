// Native ES Module facade for 0-build browser & tooling consumers (Phase 3).
// Provides typed ES module imports over elab2ARC's cleanly decoupled services & store.

const g = typeof globalThis !== 'undefined' ? globalThis : window;

export const getStore = () => g.Elab2ArcStore;
export const getStoreFactory = () => g.Elab2ArcStoreFactory;
export const getWorkspaceManager = () => g.Elab2ArcWorkspace && g.Elab2ArcWorkspace.defaultManager;
export const getGitService = () => g.Elab2ArcGitService;
export const getGitCommitPush = () => g.Elab2ArcGitCommitPush;
export const getSyncRunner = () => g.Elab2ArcSyncRunner;
export const getConversionRunner = () => g.Elab2ArcConversionRunner;
export const getFsService = () => g.Elab2ArcFsService;
export const getEntryExtraction = () => g.Elab2ArcEntryExtraction;
export const getHttpProxy = () => g.Elab2ArcHttpProxy;
export const getSyncEngine = () => g.Elab2ArcSync;
export const getTablesPresenter = () => g.Elab2ArcTables;

export default {
  getStore,
  getStoreFactory,
  getWorkspaceManager,
  getGitService,
  getGitCommitPush,
  getSyncRunner,
  getConversionRunner,
  getFsService,
  getEntryExtraction,
  getHttpProxy,
  getSyncEngine,
  getTablesPresenter
};

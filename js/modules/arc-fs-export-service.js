// @ts-check
/**
 * Pure DOM-free ARC Filesystem, Path, Contract & ISA-JSON Service (Phase 2b).
 *
 * Centralizes memfs path normalization, ARCtrl read/write contract execution,
 * direct ISA-JSON serialization, and deterministic assay/protocol/upload naming.
 *
 * Strict invariants:
 * - Zero `document.*` / `localStorage` access
 * - Zero credential storage
 * - 100% Node-testable without a browser
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    // @ts-ignore - attaches global namespace in browser 0-build mode
    root.Elab2ArcFsService = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  /**
   * Normalize Windows backslashes and collapse duplicate slashes.
   * @param {string} str
   * @returns {string}
   */
  function normalizePathSeparators(str) {
    let normalizedPath = String(str || '').replace(/\\/g, '/');
    normalizedPath = normalizedPath.replace(/([^/])\/+/g, '$1/');
    return normalizedPath;
  }

  /**
   * POSIX-like dirname safe for memfs paths.
   * @param {string} filePath
   * @returns {string}
   */
  function memfsPathDirname(filePath) {
    const raw = typeof filePath === 'string' ? filePath : String(filePath || '');
    if (raw === '') return '.';

    let len = raw.length;
    while (len > 0 && raw[len - 1] === '/') len--;
    if (len === 0) return '/';

    const normalized = raw.slice(0, len);
    const lastSlashIndex = normalized.lastIndexOf('/');
    if (lastSlashIndex === -1) {
      return (normalized === '.' || normalized === '..') ? normalized : '.';
    }

    let result = normalized.slice(0, lastSlashIndex);
    len = result.length;
    while (len > 0 && result[len - 1] === '/') len--;
    return len === 0 ? '/' : result.slice(0, len);
  }

  /**
   * Join relative memfs path segments cleanly (never emitting a leading `/`).
   * @param {...(string | null | undefined)} segments
   * @returns {string}
   */
  function memfsPathJoin(...segments) {
    const joined = segments
      .filter((s) => s != null && s !== '')
      .map((s) => {
        const str = String(s);
        return str.startsWith('/') ? str.substring(1) : str;
      })
      .join('/');

    /** @type {string[]} */
    const stack = [];
    joined.split('/').forEach((segment) => {
      if (segment === '.' || segment === '') return;
      if (segment === '..') {
        if (stack.length > 0 && stack[stack.length - 1] !== '') stack.pop();
      } else {
        stack.push(segment);
      }
    });

    let normalized = stack.join('/');
    if (normalized.endsWith('/') && normalized !== '') {
      normalized = normalized.slice(0, -1);
    }
    return normalized || '.';
  }

  /**
   * @param {string} title
   * @returns {string}
   */
  function formatAssayId(title) {
    return String(title || '').replace(/[^a-zA-Z0-9_\-]/g, '_');
  }

  /**
   * @param {string | number} elabid
   * @param {string} title
   * @returns {string}
   */
  function generateProtocolFilename(elabid, title) {
    const sanitizedTitle = String(title || '')
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, 30);
    return `eLabFTW_protocol_${elabid}_${sanitizedTitle}.elab2arc.md`;
  }

  /**
   * @param {string | number} elabid
   * @param {string} title
   * @returns {string}
   */
  function generateExperimentFolderName(elabid, title) {
    const sanitizedTitle = String(title || '')
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, 20);
    return `${elabid}-${sanitizedTitle}`;
  }

  /**
   * @param {string} realname
   * @param {string | number} uploadId
   * @returns {string}
   */
  function generateUploadFileName(realname, uploadId) {
    const raw = String(realname || '');
    const lastDotIndex = raw.lastIndexOf('.');
    if (lastDotIndex === -1 || lastDotIndex === 0) {
      return `${raw}_${uploadId}.elab2arc`;
    }
    const basename = raw.substring(0, lastDotIndex);
    const extension = raw.substring(lastDotIndex);
    return `${basename}_${uploadId}.elab2arc${extension}`;
  }

  /**
   * Resolve base folder where an entry is written inside an ARC.
   * @param {string} targetPath
   * @param {string} arcDir
   * @param {string} assayId
   * @returns {{ baseAssayPath: string, useExistingStructure: boolean }}
   */
  function resolveEntryBasePath(targetPath, arcDir, assayId) {
    if (!targetPath) {
      return { baseAssayPath: memfsPathJoin(arcDir, 'assays', assayId), useExistingStructure: false };
    }
    const pathParts = String(targetPath).split('/').filter(Boolean);
    if (pathParts.length < 2) {
      return { baseAssayPath: memfsPathJoin(targetPath, 'assays', assayId), useExistingStructure: false };
    }
    const lastPart = pathParts[pathParts.length - 1].toLowerCase();
    if (lastPart === 'assays' || lastPart === 'studies') {
      return { baseAssayPath: memfsPathJoin(targetPath, assayId), useExistingStructure: false };
    }
    return { baseAssayPath: targetPath, useExistingStructure: true };
  }

  /**
   * @param {string} targetPath
   * @param {string} arcDir
   * @returns {string}
   */
  function gitRootForTarget(targetPath, arcDir) {
    const targetPathParts = String(targetPath || '').split('/').filter(Boolean);
    return (targetPathParts.length > 0 ? targetPathParts[0] : String(arcDir || '').split('/')[0]) + '/';
  }

  /**
   * Compute ARC-relative target folder stored in `sync.json`.
   * @param {string} targetPath
   * @param {string} arcDir
   * @param {string} title
   * @returns {string}
   */
  function entryTargetInArc(targetPath, arcDir, title) {
    const { baseAssayPath } = resolveEntryBasePath(targetPath, arcDir, formatAssayId(title));
    return baseAssayPath.replace(gitRootForTarget(targetPath, arcDir), '');
  }

  /**
   * Recursively count non-.git files inside `dir`.
   * @param {any} fsImpl
   * @param {string} dir
   * @param {number} [maxDepth=20]
   * @param {number} [currentDepth=0]
   * @returns {number}
   */
  function countFilesInDir(fsImpl, dir, maxDepth = 20, currentDepth = 0) {
    if (!fsImpl || currentDepth > maxDepth) return 0;
    let count = 0;
    try {
      const entries = fsImpl.readdirSync(dir);
      for (const entry of entries) {
        if (entry === '.git') continue;
        const fullPath = `${dir}/${entry}`;
        try {
          const stat = fsImpl.statSync(fullPath);
          if (stat.isDirectory()) {
            count += countFilesInDir(fsImpl, fullPath, maxDepth, currentDepth + 1);
          } else {
            count++;
          }
        } catch (_) {}
      }
    } catch (_) {}
    return count;
  }

  /**
   * List all relative non-.git file paths beneath `basePath`.
   * @param {any} fsImpl
   * @param {string} basePath
   * @returns {string[]}
   */
  function getAllFilePaths(fsImpl, basePath) {
    /** @type {string[]} */
    const filesList = [];
    /** @type {Set<string>} */
    const visitedDirs = new Set();

    /**
     * @param {string} from
     * @param {string} to
     */
    function getRelativePath(from, to) {
      const fromParts = from.replace(/\\/g, '/').split('/').filter(Boolean);
      const toParts = to.replace(/\\/g, '/').split('/').filter(Boolean);
      let i = 0;
      while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
        i++;
      }
      const upLevels = fromParts.length - i;
      const remaining = toParts.slice(i);
      const relativeParts = [];
      for (let j = 0; j < upLevels; j++) relativeParts.push('..');
      relativeParts.push(...remaining);
      return relativeParts.join('/') || '.';
    }

    /** @param {string} dir */
    function loop(dir) {
      const normalizedDir = dir.replace(/\\/g, '/').replace(/\/+/g, '/');
      if (visitedDirs.has(normalizedDir)) return;
      visitedDirs.add(normalizedDir);
      if (normalizedDir.endsWith('/.git') || normalizedDir === '.git' || /\/\.git(\/|$)/.test(normalizedDir)) {
        return;
      }
      let files;
      try {
        files = fsImpl.readdirSync(dir);
      } catch (_) {
        return;
      }
      for (const file of files) {
        if (file === '.git') continue;
        const prefix = dir.startsWith('/') ? '/' : '';
        const filePath = prefix + memfsPathJoin(dir, file);
        let stat;
        try {
          stat = fsImpl.statSync(filePath);
        } catch (_) {
          continue;
        }
        if (stat.isDirectory()) {
          loop(filePath);
        } else {
          filesList.push(normalizePathSeparators(getRelativePath(basePath, filePath)));
        }
      }
    }

    if (fsImpl && basePath) loop(basePath);
    return filesList;
  }

  /**
   * Fulfill a single ARCtrl WRITE contract against `fsImpl` and `Xlsx`.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.Xlsx
   * @param {string} opts.basePath
   * @param {any} opts.contract
   */
  async function fulfillWriteContract({ fs, Xlsx, basePath, contract }) {
    /** @param {string} filePath */
    const ensureDirectory = (filePath) => {
      const dirPath = memfsPathDirname(filePath);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    };

    const p = memfsPathJoin(basePath, contract.Path);
    if (contract.Operation === 'CREATE') {
      if (contract.DTO == undefined) {
        ensureDirectory(p);
        fs.writeFileSync(p, '');
      } else if (contract.DTOType === 'ISA_Assay' || contract.DTOType === 'ISA_Study' || contract.DTOType === 'ISA_Investigation') {
        ensureDirectory(p);
        await Xlsx.toFile(p, contract.DTO);
      } else if (contract.DTOType === 'PlainText') {
        ensureDirectory(p);
        fs.writeFileSync(p, contract.DTO);
      }
    }
  }

  /**
   * Write all ARCtrl contracts for `arc` into `arcPath`.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.Xlsx
   * @param {string} opts.arcPath
   * @param {any} opts.arc
   */
  async function arcWrite({ fs, Xlsx, arcPath, arc }) {
    const contracts = arc.GetWriteContracts();
    for (const contract of contracts) {
      await fulfillWriteContract({ fs, Xlsx, basePath: arcPath, contract });
    }
  }

  /**
   * Fulfill a single ARCtrl READ contract against `fsImpl` and `Xlsx`.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.Xlsx
   * @param {string} opts.basePath
   * @param {any} opts.contract
   */
  async function fulfillReadContract({ fs, Xlsx, basePath, contract }) {
    if (contract.Operation !== 'READ') return undefined;
    const normalizedPath = normalizePathSeparators(memfsPathJoin(basePath, contract.Path));
    switch (contract.DTOType) {
      case 'ISA_Assay':
      case 'ISA_Study':
      case 'ISA_Investigation':
        return Xlsx.fromXlsxFile(normalizedPath);
      case 'PlainText':
        return typeof fs.load === 'function' ? fs.load(normalizedPath) : fs.readFileSync(normalizedPath, 'utf8');
      default:
        return undefined;
    }
  }

  /**
   * Read an ARC from `fs` via ARCtrl contracts (skipping missing optional ISA workbooks cleanly).
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.Xlsx
   * @param {any} opts.arctrl
   * @param {string} opts.basePath
   */
  async function readArc({ fs, Xlsx, arctrl, basePath }) {
    const allFilePaths = getAllFilePaths(fs, basePath);
    const arc = arctrl.ARC.fromFilePaths(allFilePaths);
    const readContracts = arc.GetReadContracts();
    const validContracts = readContracts.filter((/** @type {any} */ contract) => {
      const normalizedPath = normalizePathSeparators(memfsPathJoin(basePath, contract.Path));
      return fs.existsSync(normalizedPath);
    });
    const fcontracts = await Promise.all(
      validContracts.map(async (/** @type {any} */ contract) => {
        const content = await fulfillReadContract({ fs, Xlsx, basePath, contract });
        contract.DTO = content;
        return contract;
      })
    );
    arc.SetISAFromContracts(fcontracts);
    return arc;
  }

  /**
   * Direct ISA-JSON serializer bypassing `SetISAFromContracts` so standalone assays under
   * `assays/` are cleanly registered under a top-level study matching `arcName`.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.Xlsx
   * @param {any} opts.arctrl
   * @param {string} opts.arcName
   * @returns {Promise<string>}
   */
  async function buildIsaJsonDirectly({ fs, Xlsx, arctrl, arcName }) {
    const invWb = await Xlsx.fromXlsxFile(`${arcName}/isa.investigation.xlsx`);
    const isa = await arctrl.XlsxController.Investigation.fromFsWorkbook(invWb);
    const overallStudy = arctrl.ArcStudy.init(arcName);
    const assaysBase = `./${arcName}/assays`;
    /** @type {string[]} */
    const registeredAssayNames = [];

    if (fs.existsSync(assaysBase)) {
      const assayDirs = fs.readdirSync(assaysBase);
      for (const assayName of assayDirs) {
        const assayIsaPath = `${arcName}/assays/${assayName}/isa.assay.xlsx`;
        if (fs.existsSync(`./${assayIsaPath}`)) {
          try {
            const wb = await Xlsx.fromXlsxFile(assayIsaPath);
            const assay = arctrl.XlsxController.Assay.fromFsWorkbook(wb);
            isa.AddAssay(assay);
            registeredAssayNames.push(assayName);
          } catch (_) {}
        }
      }
    }

    const existingStudyIds = new Set(
      Array.from(isa.Studies || []).map((/** @type {any} */ s) => s && s.Identifier).filter(Boolean)
    );
    if (!existingStudyIds.has(arcName)) {
      isa.AddStudy(overallStudy);
    }
    for (const assayName of registeredAssayNames) {
      try {
        isa.RegisterAssay(arcName, assayName);
      } catch (_) {}
    }

    return arctrl.JsonController.Investigation.toISAJsonString(isa, void 0, true);
  }

  /**
   * Remove only elab2arc-generated files (`.elab2arc`) from `dirPath`, preserving user files.
   * @param {any} fsImpl
   * @param {string} dirPath
   * @returns {{ deleted: number, preserved: number }}
   */
  function cleanElab2ArcFiles(fsImpl, dirPath) {
    let deleted = 0;
    let preserved = 0;
    if (!fsImpl || !dirPath || !fsImpl.existsSync(dirPath)) {
      return { deleted, preserved };
    }
    try {
      const allFiles = fsImpl.readdirSync(dirPath);
      const prefix = dirPath.startsWith('/') ? '/' : '';
      for (const file of allFiles) {
        const filePath = prefix + memfsPathJoin(dirPath, file);
        if (fsImpl.statSync(filePath).isDirectory()) continue;
        if (file.includes('.elab2arc')) {
          try {
            fsImpl.unlinkSync(filePath);
            deleted++;
          } catch (_) {}
        } else {
          preserved++;
        }
      }
    } catch (_) {}
    return { deleted, preserved };
  }

  /**
   * Migrate legacy `{index}_{realname}` upload filenames to `{basename}_{id}.elab2arc.{ext}`.
   * @param {any} fsImpl
   * @param {string} datasetPath
   * @param {Array<{ id: string | number, real_name: string }>} uploads
   * @returns {string[]}
   */
  function migrateOldFilenames(fsImpl, datasetPath, uploads) {
    /** @type {string[]} */
    const migrated = [];
    if (!fsImpl || !datasetPath || !fsImpl.existsSync(datasetPath)) return migrated;
    const prefix = datasetPath.startsWith('/') ? '/' : '';
    for (const [index, upload] of Object.entries(uploads || [])) {
      const realname = String(upload.real_name || '').replace(/[^a-zA-Z0-9_,.\-+%$|(){}\[\]*=#?&$!^°<>;]/g, '_');
      const oldFileName = `${index}_${realname}`;
      const newFileName = generateUploadFileName(realname, upload.id);
      const oldPath = prefix + memfsPathJoin(datasetPath, oldFileName);
      const newPath = prefix + memfsPathJoin(datasetPath, newFileName);
      if (fsImpl.existsSync(oldPath) && !fsImpl.existsSync(newPath)) {
        fsImpl.renameSync(oldPath, newPath);
        migrated.push(`${oldFileName} → ${newFileName}`);
      }
    }
    return migrated;
  }

  /**
   * Convert an absolute or `gitRoot`-prefixed path into a clean repo-relative POSIX path.
   * Never returns a leading `/` or `./`.
   * @param {string} gitRoot
   * @param {string} filePath
   * @returns {string}
   */
  function toRepoRelPath(gitRoot, filePath) {
    const rootPrefix = normalizePathSeparators(String(gitRoot || '')).replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    let rel = normalizePathSeparators(String(filePath || '')).replace(/^\.\//, '').replace(/^\/+/, '');
    if (rootPrefix && (rel === rootPrefix || rel.startsWith(`${rootPrefix}/`))) {
      rel = rel.slice(rootPrefix.length);
    }
    return rel.replace(/^\/+/, '').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
  }

  /**
   * Read raw blob bytes for `relativePath` at Git `HEAD`, or `null` if absent / empty repo.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {string} opts.gitRoot
   * @param {string} opts.relativePath
   * @returns {Promise<Uint8Array | null>}
   */
  async function readHeadFileBytes({ fs, git, gitRoot, relativePath }) {
    try {
      const cleanRel = toRepoRelPath(gitRoot, relativePath);
      if (!cleanRel || !fs || !git) return null;
      const oid = await git.resolveRef({ fs, dir: gitRoot, ref: 'HEAD' });
      const { blob } = await git.readBlob({ fs, dir: gitRoot, oid, filepath: cleanRel });
      return blob || null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Unified HEAD baseline resolver for `.md`, `.elab2arc.json`, and `isa.*.xlsx`.
   * Checks `targetRelPath` at HEAD first; on miss (e.g. title rename or folder retarget),
   * falls back cleanly to `prevSyncRecord.target` via `fallbackRelPath` or `fallbackSubdir` + `fallbackPattern`.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {any} opts.git
   * @param {string} opts.gitRoot
   * @param {string} opts.targetRelPath
   * @param {{ target?: string } | null} [opts.prevSyncRecord]
   * @param {string} [opts.fallbackRelPath]
   * @param {string} [opts.fallbackSubdir]
   * @param {RegExp} [opts.fallbackPattern]
   * @returns {Promise<{ bytes: Uint8Array | null, baselinePath: string, renamed: boolean }>}
   */
  async function resolveHeadBaseline(opts) {
    const {
      fs,
      git,
      gitRoot,
      targetRelPath,
      prevSyncRecord = null,
      fallbackRelPath = '',
      fallbackSubdir = '',
      fallbackPattern = null
    } = opts || {};

    const cleanTarget = toRepoRelPath(gitRoot, targetRelPath);
    if (!cleanTarget) return { bytes: null, baselinePath: '', renamed: false };

    const directBytes = await readHeadFileBytes({ fs, git, gitRoot, relativePath: cleanTarget });
    if (directBytes) {
      return { bytes: directBytes, baselinePath: cleanTarget, renamed: false };
    }

    const prevTarget = prevSyncRecord && prevSyncRecord.target
      ? normalizePathSeparators(String(prevSyncRecord.target)).replace(/^\/+|\/+$/g, '')
      : '';
    if (!prevTarget) {
      return { bytes: null, baselinePath: cleanTarget, renamed: false };
    }

    // 1. Exact known path under previous target (e.g. isa.assay.xlsx / isa.study.xlsx / exact filename)
    if (fallbackRelPath) {
      const cleanFallback = toRepoRelPath(gitRoot, fallbackRelPath);
      if (cleanFallback && cleanFallback !== cleanTarget) {
        const prevBytes = await readHeadFileBytes({ fs, git, gitRoot, relativePath: cleanFallback });
        if (prevBytes) {
          return { bytes: prevBytes, baselinePath: cleanFallback, renamed: true };
        }
      }
    }

    // 2. Pattern scan under `prevTarget/<fallbackSubdir>/` (handles title-renamed .md / .elab2arc.json)
    if (fallbackPattern && git && typeof git.listFiles === 'function') {
      try {
        const headFiles = await git.listFiles({ fs, dir: gitRoot, ref: 'HEAD' });
        const subdir = normalizePathSeparators(String(fallbackSubdir || '')).replace(/^\/+|\/+$/g, '');
        const prevPrefix = subdir ? `${prevTarget}/${subdir}/` : `${prevTarget}/`;
        const matchedRel = headFiles.find((/** @type {string} */ f) => f.startsWith(prevPrefix) && fallbackPattern.test(f));
        if (matchedRel && matchedRel !== cleanTarget) {
          const prevBytes = await readHeadFileBytes({ fs, git, gitRoot, relativePath: matchedRel });
          if (prevBytes) {
            return { bytes: prevBytes, baselinePath: matchedRel, renamed: true };
          }
        }
      } catch (_) {}
    }

    return { bytes: null, baselinePath: cleanTarget, renamed: false };
  }

  /**
   * Classify a UTF-8 text artifact (e.g., protocol `.md`) against its HEAD baseline.
   * @param {Object} opts
   * @param {{ bytes: Uint8Array | null, baselinePath: string, renamed: boolean }} opts.baseline
   * @param {string} opts.nextText
   * @returns {{ status: 'new' | 'unchanged' | 'modified', baselinePath: string }}
   */
  function classifyTextAgainstHead({ baseline, nextText }) {
    if (!baseline || !baseline.bytes) {
      return { status: 'new', baselinePath: (baseline && baseline.baselinePath) || '' };
    }
    const prevText = new TextDecoder('utf-8').decode(baseline.bytes);
    return {
      status: prevText === String(nextText == null ? '' : nextText) ? 'unchanged' : 'modified',
      baselinePath: baseline.baselinePath
    };
  }

  /**
   * Classify a JSON artifact (e.g., `.elab2arc.json`) against its HEAD baseline using `diffJson`.
   * @param {Object} opts
   * @param {{ bytes: Uint8Array | null, baselinePath: string, renamed: boolean }} opts.baseline
   * @param {any} opts.nextJson
   * @param {((prevObj: any, nextObj: any) => any[]) | null} [opts.diffJson]
   * @returns {{ status: 'new' | 'unchanged' | 'modified', diff: any[] | null, baselinePath: string }}
   */
  function classifyJsonAgainstHead({ baseline, nextJson, diffJson }) {
    if (!baseline || !baseline.bytes || typeof diffJson !== 'function') {
      return { status: 'new', diff: null, baselinePath: (baseline && baseline.baselinePath) || '' };
    }
    try {
      const prevObj = JSON.parse(new TextDecoder('utf-8').decode(baseline.bytes));
      const diff = diffJson(prevObj, nextJson);
      return {
        status: Array.isArray(diff) && diff.length > 0 ? 'modified' : 'unchanged',
        diff: Array.isArray(diff) ? diff : [],
        baselinePath: baseline.baselinePath
      };
    } catch (_) {
      return { status: 'new', diff: null, baselinePath: baseline.baselinePath };
    }
  }

  /**
   * Classify a freshly generated ISA workbook against its HEAD baseline and, when
   * semantically unchanged at the exact same path, restore the original HEAD bytes
   * to prevent noisy binary re-zip commits.
   * @param {Object} opts
   * @param {any} opts.fs
   * @param {string} opts.isaFilePath
   * @param {string} opts.targetRelPath
   * @param {{ bytes: Uint8Array | null, baselinePath: string, renamed: boolean }} opts.baseline
   * @param {any} opts.currSnapshot
   * @param {(bytes: Uint8Array) => Promise<any>} opts.extractPrevSnapshot
   * @param {(prevSnap: any, currSnap: any) => { changed: boolean, summary?: string }} opts.diffIsa
   * @returns {Promise<{ status: 'none' | 'new' | 'unchanged' | 'modified', diff: any, baselinePath: string, restoredHeadBytes: boolean }>}
   */
  async function classifyAndReconcileIsaAgainstHead(opts) {
    const {
      fs,
      isaFilePath,
      targetRelPath,
      baseline,
      currSnapshot,
      extractPrevSnapshot,
      diffIsa
    } = opts || {};

    const baselinePath = (baseline && baseline.baselinePath) || targetRelPath || '';
    if (!currSnapshot) {
      return { status: 'none', diff: null, baselinePath, restoredHeadBytes: false };
    }
    if (!baseline || !baseline.bytes || typeof extractPrevSnapshot !== 'function' || typeof diffIsa !== 'function') {
      return { status: 'new', diff: null, baselinePath, restoredHeadBytes: false };
    }

    const prevSnap = await extractPrevSnapshot(baseline.bytes);
    if (!prevSnap) {
      return { status: 'new', diff: null, baselinePath, restoredHeadBytes: false };
    }

    const diff = diffIsa(prevSnap, currSnapshot);
    if (!diff.changed) {
      let restoredHeadBytes = false;
      if (!baseline.renamed && baselinePath === targetRelPath && fs && isaFilePath) {
        fs.writeFileSync(isaFilePath, baseline.bytes);
        restoredHeadBytes = true;
      }
      return { status: 'unchanged', diff, baselinePath, restoredHeadBytes };
    }

    return { status: 'modified', diff, baselinePath, restoredHeadBytes: false };
  }

  return {
    normalizePathSeparators,
    memfsPathDirname,
    memfsPathJoin,
    toRepoRelPath,
    readHeadFileBytes,
    resolveHeadBaseline,
    classifyTextAgainstHead,
    classifyJsonAgainstHead,
    classifyAndReconcileIsaAgainstHead,
    formatAssayId,
    generateProtocolFilename,
    generateExperimentFolderName,
    generateUploadFileName,
    resolveEntryBasePath,
    gitRootForTarget,
    entryTargetInArc,
    countFilesInDir,
    getAllFilePaths,
    fulfillWriteContract,
    arcWrite,
    fulfillReadContract,
    readArc,
    buildIsaJsonDirectly,
    cleanElab2ArcFiles,
    migrateOldFilenames
  };
});

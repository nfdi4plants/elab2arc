// =============================================================================
// SAFE PUSH MODULE — push to the DataHUB without overwriting anybody else's work
// =============================================================================
//
// An ARC is a shared repository: while one person converts an entry, somebody else
// can commit to the same branch. A force push would silently drop their commits, so
// every push through this module is a normal (fast-forward) push.
//
// When the remote moved on, the push is rejected ("not a simple fast-forward").
// The remote changes are then fetched, merged into the local branch, and the push
// is repeated. A conversion only touches its own entry folder and its sync record,
// so that merge normally has no conflict at all. If it has one, nothing is pushed
// and the user is asked to convert again - never a force push as a way out.
//
// The merge moves HEAD (it is a real merge commit), so the worktree and the index
// are brought back in sync with it afterwards. Without that, the files the other
// person added would be missing from the index and a later commit would quietly
// delete them again.
//
// Exposed as window.Elab2ArcGitPush in the browser and module.exports in Node.

(function (root) {
  'use strict';

  const CONFLICT_MESSAGE = 'The ARC changed on the server while converting and the changes overlap; nothing was overwritten. Please convert again.';
  const CONFLICT_CODE = 'Elab2ArcPushConflict';
  const MERGE_MESSAGE = 'Merge remote changes before elab2ARC push';
  // How far to deepen the (shallow) clone when looking for the merge base.
  const FETCH_DEPTH = 50;

  function errorKind(error) {
    if (!error) return '';
    return error.code || error.name || '';
  }

  // The remote branch is not an ancestor of what we push: the push would drop commits.
  function isNotFastForward(error) {
    if (!error) return false;
    const kind = errorKind(error);
    if (kind === 'PushRejectedError') {
      const reason = error.data && error.data.reason;
      if (reason) return reason === 'not-fast-forward';
      return /not a simple fast-forward/i.test(error.message || '');
    }
    // isomorphic-git checks the history itself before it sends anything, but the
    // server can still refuse the update when it moved on in the meantime: git
    // then answers "non-fast-forward" instead of "rejected".
    if (kind === 'GitPushError') return /non-fast-forward|not a simple fast-forward/i.test(error.message || '');
    return false;
  }

  // The two histories touch the same lines (the bundled isomorphic-git reports this
  // as MergeNotSupportedError, newer versions as MergeConflictError).
  function isMergeConflict(error) {
    const kind = errorKind(error);
    return kind === 'MergeNotSupportedError' || kind === 'MergeConflictError';
  }

  function conflictError(cause) {
    const error = new Error(CONFLICT_MESSAGE);
    error.code = CONFLICT_CODE;
    error.cause = cause;
    return error;
  }

  // Bring the remote changes into the local branch and make the worktree match the
  // merge commit again.
  async function mergeRemoteChanges({ git, fs, http, dir, ref, remote, corsProxy, onAuth, author }) {
    try {
      await git.fetch({
        fs, http, dir, remote, ref,
        singleBranch: true,
        depth: FETCH_DEPTH,
        relative: true,
        corsProxy,
        onAuth
      });
    } catch (error) {
      // Say "fetch" in the message: the caller recognises a network problem by it
      // and can retry the whole push through the CORS proxy.
      const wrapped = new Error(`Could not fetch the changes on the server: ${error.message || error}`);
      wrapped.code = error.code || error.name;
      wrapped.cause = error;
      throw wrapped;
    }

    try {
      await git.merge({
        fs,
        dir,
        ours: ref,
        theirs: `remotes/${remote}/${ref}`,
        author,
        message: MERGE_MESSAGE
      });
    } catch (error) {
      // The bundled isomorphic-git cannot merge conflicting histories (it reports
      // MergeNotSupportedError), newer versions report MergeConflictError. Both mean
      // the same lines changed on both sides, so nothing is pushed.
      if (isMergeConflict(error)) throw conflictError(error);
      throw error;
    }

    // The merge commit is the new HEAD: check the branch out again so that the
    // index and the worktree contain the files of the merge (and not the ones the
    // merge added on the server).
    await git.checkout({ fs, dir, ref, force: true });
  }

  /**
   * Push to the remote without ever forcing.
   *
   * @param {object} options
   * @param {object} options.git - the isomorphic-git instance to use
   * @param {object} options.fs - the file system implementation (memfs in the browser)
   * @param {object} options.http - the http client
   * @param {string} options.dir - the worktree root of the clone
   * @param {string} options.ref - the branch to push (e.g. 'main')
   * @param {string} [options.corsProxy] - the CORS proxy to route the requests through
   * @param {function} options.onAuth - the authentication callback
   * @param {object} options.author - the author of the merge commit
   * @param {number} [options.maxAttempts=3] - how often a rejected push is merged and retried
   * @param {string} [options.remote='origin'] - the remote to push to
   * @returns {Promise<object>} the result of the successful push
   */
  async function pushWithoutForce({ git, fs, http, dir, ref, corsProxy, onAuth, author, maxAttempts = 3, remote = 'origin' }) {
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        // No force: the server refuses to replace commits that are not ours.
        return await git.push({ fs, http, dir, remote, ref, corsProxy, onAuth });
      } catch (error) {
        if (!isNotFastForward(error)) throw error;
        if (attempt >= maxAttempts) throw conflictError(error);
        console.warn(`[SafePush] The server moved on (attempt ${attempt}), merging the remote changes...`);
        await mergeRemoteChanges({ git, fs, http, dir, ref, remote, corsProxy, onAuth, author });
      }
    }
  }

  const api = {
    CONFLICT_MESSAGE,
    CONFLICT_CODE,
    MERGE_MESSAGE,
    FETCH_DEPTH,
    isNotFastForward,
    isMergeConflict,
    pushWithoutForce
  };

  root.Elab2ArcGitPush = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

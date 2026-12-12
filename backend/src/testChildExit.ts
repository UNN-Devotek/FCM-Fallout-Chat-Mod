// Preloaded into every node:test child by src/testRunner.ts (never matched as a suite).
//
// Unit fixtures can open Redis/Prisma handles through default dependencies, so a
// child whose tests all finished may never exit on its own. The runner used to
// pass forceExit, but on Node 22 that can end a child between suites, so a file
// reports only some of its tests. Instead, once the root test has run every test
// in the file, wait briefly, run node:test's own exit handler so it reports the
// file summary, then exit with the status node:test set. The timers are unref'd,
// so a child with no open handles still exits naturally and immediately.
import { after } from 'node:test';

const SUMMARY_GRACE_MS = 1000;

after(() => {
  setTimeout(() => {
    // node:test reports the file summary from its 'beforeExit' handler, which an
    // open handle would otherwise postpone forever. Run it, then leave.
    process.emit('beforeExit', typeof process.exitCode === 'number' ? process.exitCode : 0);
    setTimeout(() => process.exit(), SUMMARY_GRACE_MS).unref();
  }, SUMMARY_GRACE_MS).unref();
});

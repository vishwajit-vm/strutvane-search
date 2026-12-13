/**
 * Model writes in tests: run them with search's model-event dispatcher in scope (what
 * `runWithSearch()` and an app with SearchServiceProvider do), so they reach the index after
 * their commit. The manager is the one `useSearch()` set.
 */
import { runWithModelEvents } from '@strutvane/framework/database'
import { searchModelEvents } from '../../src/index.ts'

/** Run `work` so its model writes sync to the current search manager. */
export function synced<TResult>(work: () => Promise<TResult>): Promise<TResult> {
  return runWithModelEvents(searchModelEvents(), work)
}

/**
 * The AI search service plugin (RFC 0136) — find records by meaning, within each person's access.
 * See README.md.
 *
 *   defineCollection({ name, load })                       what is searchable (src/search.ts)
 *   search.index(collection, id) / search.remove(...)      after a save / a delete
 *   search.query(text, { allowed, collections?, ... })     hits, best first
 *
 * Never add a vector database, an embeddings SDK or a model key.
 */
import '../jobs'
import { registerInternalJob } from '../jobs/registry'
import { indexJob, maintainJob, rebuildJob } from './index-job'

registerInternalJob(indexJob)
registerInternalJob(rebuildJob)
registerInternalJob(maintainJob)

export { defineCollection, setCollectionsForTests, type Collection, type SearchDoc } from './collections'
export { search } from './search'
export type { Allowed, Hit, QueryOptions, SearchResult } from './query'
export { SearchError } from './errors'
export { setEmbedderForTests } from './embed'
export { searchChunks, searchDocuments } from './schema'

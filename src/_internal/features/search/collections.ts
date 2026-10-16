import { SearchError } from './errors'

// RFC 0136 §5 — what the app can search, from `src/search.ts`. A collection says how to load its
// documents, so the platform can (re)build the index on any server without the agent.

export type SearchDoc = {
  id: string
  title?: string
  text: string
  url?: string
  /** Exact-match filters for `query({ metadata })`. */
  metadata?: Record<string, string | number | boolean>
}

export type Collection = {
  /** `^[a-z][a-z0-9-]{1,40}$` */
  name: string
  /** `ids`: just these; else everything after `after`, ordered by id. At most 100 a page. */
  load: (q: { ids?: string[]; after?: string }) => Promise<SearchDoc[]>
}

const NAME = /^[a-z][a-z0-9-]{1,40}$/

export function defineCollection(collection: Collection): Collection {
  if (!NAME.test(collection.name))
    throw new SearchError(`"${collection.name}" can't be a collection name: use lowercase letters, digits and dashes.`)
  return collection
}

let override: Collection[] | null = null
let loaded: Promise<Map<string, Collection>> | null = null

async function appCollections(): Promise<Collection[]> {
  if (override) return override
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module is the app's, and optional
    // @ts-ignore -- resolves in projects that have src/search.ts; the build stubs it elsewhere
    const mod = (await import('@/search')) as { collections?: unknown }
    return Array.isArray(mod.collections) ? (mod.collections as Collection[]) : []
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Cannot find module/.test(String(error)))
      return []
    throw error
  }
}

export function loadCollections(): Promise<Map<string, Collection>> {
  loaded ??= appCollections()
    .then((list) => {
      const byName = new Map<string, Collection>()
      for (const c of list) {
        if (!c || typeof c.name !== 'string' || typeof c.load !== 'function')
          throw new SearchError('src/search.ts lists something that is not a collection.')
        if (byName.has(c.name)) throw new SearchError(`src/search.ts lists the collection "${c.name}" twice.`)
        byName.set(c.name, c)
      }
      return byName
    })
    .catch((error) => {
      loaded = null
      throw error
    })
  return loaded
}

export function setCollectionsForTests(collections: Collection[] | null): void {
  override = collections
  loaded = null
}
